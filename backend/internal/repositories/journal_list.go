package repositories

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"strings"
	"time"
)

type journalCursor struct {
	Context           string `json:"context"`
	Revision          int64  `json:"revision"`
	History           int64  `json:"history"`
	CategoryRevision  int64  `json:"category_revision"`
	ReportingRevision int64  `json:"reporting_revision"`
	Key               string `json:"key"`
	Position          int64  `json:"position"`
	ID                int64  `json:"id"`
}

func (r *Repository) JournalList(ctx context.Context, userID int64, filter models.JournalFilters, limit int, cursor string) (models.JournalPage, error) {
	page := models.JournalPage{Items: []models.JournalRecord{}}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return page, err
	}
	defer tx.Rollback(ctx)
	var rev, history, categoryRevision, reportingRevision int64
	if err = tx.QueryRow(ctx, `SELECT record_order_revision,history_revision,category_order_revision,reporting_revision FROM users WHERE id=$1`, userID).Scan(&rev, &history, &categoryRevision, &reportingRevision); err != nil {
		return page, err
	}
	page.OrderRevision = fmt.Sprintf("\"record-order-%d\"", rev)
	page.SnapshotRevision = fmt.Sprintf("%d:%d:%d:%d", rev, history, categoryRevision, reportingRevision)
	filterBytes, _ := json.Marshal(filter)
	sum := sha256.Sum256(append([]byte(fmt.Sprintf("%d:", userID)), filterBytes...))
	contextHash := hex.EncodeToString(sum[:])
	var cur journalCursor
	if cursor != "" {
		raw, e := base64.RawURLEncoding.DecodeString(cursor)
		if e != nil || json.Unmarshal(raw, &cur) != nil || cur.Context != contextHash || cur.Revision != rev || cur.History != history || cur.CategoryRevision != categoryRevision || cur.ReportingRevision != reportingRevision || cur.ID < 1 {
			return page, apperrors.New(apperrors.Validation, "Cursor is invalid or the journal changed. Reload the first page.")
		}
	}
	if cursor != "" {
		layout := "2006-01-02T15:04:05.999999999Z07:00"
		if filter.Sort == "occurred_on" {
			layout = "2006-01-02"
		}
		if _, e := time.Parse(layout, cur.Key); e != nil || cur.Position < 0 {
			return page, apperrors.New(apperrors.Validation, "Invalid cursor.")
		}
	}
	args := []any{userID}
	where := []string{"r.user_id=$1"}
	add := func(expr string, v any) { args = append(args, v); where = append(where, fmt.Sprintf(expr, len(args))) }
	if filter.Type != "all" {
		add("r.record_type=$%d", filter.Type)
	}
	if filter.DateFrom != "" {
		add("r.occurred_on >= $%d::date", filter.DateFrom)
	}
	if filter.DateTo != "" {
		add("r.occurred_on <= $%d::date", filter.DateTo)
	}
	if filter.CreatedFrom != "" {
		add("r.created_at >= $%d::timestamptz", filter.CreatedFrom)
	}
	if filter.CreatedTo != "" {
		add("r.created_at <= $%d::timestamptz", filter.CreatedTo)
	}
	if filter.Currency != "" {
		add("r.currency=$%d", filter.Currency)
	}
	if filter.Description != "" {
		add("r.description ILIKE '%%' || $%d || '%%'", filter.Description)
	}
	if filter.CategoryID != nil {
		if filter.Subtree {
			add(`r.category_id IN (WITH RECURSIVE subtree AS (SELECT id FROM categories WHERE id=$%d AND user_id=r.user_id UNION ALL SELECT c.id FROM categories c JOIN subtree s ON c.parent_id=s.id WHERE c.user_id=r.user_id) SELECT id FROM subtree)`, *filter.CategoryID)
		} else {
			add("r.category_id=$%d", *filter.CategoryID)
		}
	}
	amountExpr := `s.converted_minor / power(10::numeric, CASE WHEN u.main_currency IN ('BHD','IQD','JOD','KWD','LYD','OMR','TND') THEN 3 WHEN u.main_currency IN ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','UYI','VND','VUV','XAF','XOF','XPF') THEN 0 ELSE 2 END)`
	if filter.AmountMin != "" {
		add(amountExpr+" >= $%d::numeric", filter.AmountMin)
	}
	if filter.AmountMax != "" {
		add(amountExpr+" <= $%d::numeric", filter.AmountMax)
	}
	if filter.AmountMin != "" || filter.AmountMax != "" {
		where = append(where, "s.status <> 'missing'")
	}
	field := "r.occurred_on"
	if filter.Sort == "created_at" {
		field = "r.created_at"
	} else if filter.Sort == "updated_at" {
		field = "r.updated_at"
	}
	dir := "ASC"
	op := ">"
	if filter.Direction == "desc" {
		dir = "DESC"
		op = "<"
	}
	if cursor != "" {
		args = append(args, cur.Key, cur.ID)
		keyArg, idArg := len(args)-1, len(args)
		cast := "timestamptz"
		if filter.Sort == "occurred_on" {
			cast = "date"
			args = append(args, cur.Position)
			posArg := len(args)
			where = append(where, fmt.Sprintf("(%s %s $%d::%s OR (%s=$%d::%s AND (r.position,r.id)>($%d,$%d)))", field, op, keyArg, cast, field, keyArg, cast, posArg, idArg))
		} else {
			where = append(where, fmt.Sprintf("(%s %s $%d::%s OR (%s=$%d::%s AND r.id>$%d))", field, op, keyArg, cast, field, keyArg, cast, idArg))
		}
	}
	args = append(args, limit+1)
	order := field + " " + dir + ",r.id ASC"
	if filter.Sort == "occurred_on" {
		order = field + " " + dir + ",r.position ASC,r.id ASC"
	}
	rows, err := tx.Query(ctx, journalSelect+" WHERE "+strings.Join(where, " AND ")+fmt.Sprintf(" ORDER BY %s LIMIT $%d", order, len(args)), args...)
	if err != nil {
		return page, err
	}
	for rows.Next() {
		v, e := scanJournal(rows)
		if e != nil {
			rows.Close()
			return page, e
		}
		page.Items = append(page.Items, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return page, err
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		last := page.Items[len(page.Items)-1]
		key := last.OccurredOn
		if filter.Sort == "created_at" {
			key = last.CreatedAt.Format("2006-01-02T15:04:05.999999999Z07:00")
		} else if filter.Sort == "updated_at" {
			key = last.UpdatedAt.Format("2006-01-02T15:04:05.999999999Z07:00")
		}
		raw, _ := json.Marshal(journalCursor{Context: contextHash, Revision: rev, History: history, CategoryRevision: categoryRevision, ReportingRevision: reportingRevision, Key: key, Position: last.Position, ID: last.ID})
		value := base64.RawURLEncoding.EncodeToString(raw)
		page.NextCursor = &value
	}
	err = tx.Commit(ctx)
	return page, err
}
