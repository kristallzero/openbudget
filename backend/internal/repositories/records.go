package repositories

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

type recordCursor struct {
	OccurredOn string `json:"occurred_on"`
	ID         int64  `json:"id"`
}

func (r *Repository) CreateRecord(ctx context.Context, userID int64, request models.RecordRequest) (models.Record, error) {
	var recordType models.RecordType
	var category models.CategorySummary
	err := r.pool.QueryRow(ctx, `SELECT id,name,record_type FROM categories WHERE id=$1 AND user_id=$2`, request.CategoryID, userID).Scan(&category.ID, &category.Name, &recordType)
	if err != nil {
		return models.Record{}, err
	}
	occurredOn, err := time.Parse("2006-01-02", request.OccurredOn)
	if err != nil {
		return models.Record{}, fmt.Errorf("occurred_on must be YYYY-MM-DD")
	}
	var record models.Record
	err = r.pool.QueryRow(ctx, `INSERT INTO records(user_id,category_id,record_type,occurred_on,amount_minor,description) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,occurred_on,amount_minor,description,created_at,updated_at`, userID, request.CategoryID, recordType, occurredOn, request.Amount, request.Description).Scan(&record.ID, &occurredOn, &record.Amount, &record.Description, &record.CreatedAt, &record.UpdatedAt)
	record.OccurredOn = occurredOn.Format("2006-01-02")
	record.Category = category
	record.Type = recordType
	return record, err
}

func (r *Repository) RecordByID(ctx context.Context, userID, id int64) (models.Record, error) {
	var record models.Record
	var occurredOn time.Time
	err := r.pool.QueryRow(ctx, `SELECT r.id,c.id,c.name,r.record_type,r.occurred_on,r.amount_minor,r.description,r.created_at,r.updated_at FROM records r JOIN categories c ON c.id=r.category_id WHERE r.id=$1 AND r.user_id=$2`, id, userID).Scan(&record.ID, &record.Category.ID, &record.Category.Name, &record.Type, &occurredOn, &record.Amount, &record.Description, &record.CreatedAt, &record.UpdatedAt)
	record.OccurredOn = occurredOn.Format("2006-01-02")
	return record, err
}

func (r *Repository) ListRecords(ctx context.Context, userID int64, recordType models.RecordType, limit int, filters models.RecordFilters) (models.RecordsPage, error) {
	args := []any{userID, recordType}
	clauses := []string{"r.user_id=$1", "r.record_type=$2"}
	add := func(clause string, value any) {
		args = append(args, value)
		clauses = append(clauses, fmt.Sprintf(clause, len(args)))
	}
	if filters.DateFrom != "" {
		add("r.occurred_on >= $%d::date", filters.DateFrom)
	}
	if filters.DateTo != "" {
		add("r.occurred_on <= $%d::date", filters.DateTo)
	}
	if filters.CreatedFrom != "" {
		add("r.created_at >= $%d::timestamptz", filters.CreatedFrom)
	}
	if filters.CreatedTo != "" {
		add("r.created_at <= $%d::timestamptz", filters.CreatedTo)
	}
	if filters.AmountMin != nil {
		add("r.amount_minor >= $%d", *filters.AmountMin)
	}
	if filters.AmountMax != nil {
		add("r.amount_minor <= $%d", *filters.AmountMax)
	}
	if filters.CategoryID != nil {
		add("r.category_id = $%d", *filters.CategoryID)
	}
	if filters.Description != "" {
		add("r.description ILIKE '%%' || $%d || '%%'", filters.Description)
	}
	if filters.Cursor != "" {
		raw, err := base64.RawURLEncoding.DecodeString(filters.Cursor)
		if err != nil {
			return models.RecordsPage{}, fmt.Errorf("invalid cursor")
		}
		var cursor recordCursor
		if err := json.Unmarshal(raw, &cursor); err != nil || cursor.ID < 1 {
			return models.RecordsPage{}, fmt.Errorf("invalid cursor")
		}
		if _, err := time.Parse("2006-01-02", cursor.OccurredOn); err != nil {
			return models.RecordsPage{}, fmt.Errorf("invalid cursor")
		}
		args = append(args, cursor.OccurredOn, cursor.ID)
		clauses = append(clauses, fmt.Sprintf("(r.occurred_on,r.id) < ($%d::date,$%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	query := `SELECT r.id,c.id,c.name,r.record_type,r.occurred_on,r.amount_minor,r.description,r.created_at,r.updated_at FROM records r JOIN categories c ON c.id=r.category_id WHERE ` + strings.Join(clauses, " AND ") + fmt.Sprintf(" ORDER BY r.occurred_on DESC,r.id DESC LIMIT $%d", len(args))
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return models.RecordsPage{}, err
	}
	defer rows.Close()

	page := models.RecordsPage{Items: make([]models.Record, 0)}
	for rows.Next() {
		var record models.Record
		var occurredOn time.Time
		if err := rows.Scan(&record.ID, &record.Category.ID, &record.Category.Name, &record.Type, &occurredOn, &record.Amount, &record.Description, &record.CreatedAt, &record.UpdatedAt); err != nil {
			return page, err
		}
		record.OccurredOn = occurredOn.Format("2006-01-02")
		page.Items = append(page.Items, record)
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		last := page.Items[len(page.Items)-1]
		raw, _ := json.Marshal(recordCursor{OccurredOn: last.OccurredOn, ID: last.ID})
		cursor := base64.RawURLEncoding.EncodeToString(raw)
		page.NextCursor = &cursor
	}
	return page, rows.Err()
}

func (r *Repository) UpdateRecord(ctx context.Context, userID, id int64, patch models.RecordPatch) (models.Record, error) {
	const query = `
		UPDATE records AS r
		SET category_id = c.id,
			record_type = c.record_type,
			occurred_on = COALESCE($4::date, r.occurred_on),
			amount_minor = COALESCE($5::bigint, r.amount_minor),
			description = CASE WHEN $6::boolean THEN NULL WHEN $7::text IS NOT NULL THEN $7::text ELSE r.description END,
			updated_at = now()
		FROM categories AS c
		WHERE r.id = $1 AND r.user_id = $2
			AND c.id = COALESCE($3::bigint, r.category_id) AND c.user_id = $2
		RETURNING r.id,c.id,c.name,r.record_type,r.occurred_on,r.amount_minor,r.description,r.created_at,r.updated_at`
	var record models.Record
	var occurredOn time.Time
	err := r.pool.QueryRow(ctx, query, id, userID, patch.CategoryID, patch.OccurredOn, patch.Amount, patch.ClearDescription, patch.Description).Scan(
		&record.ID, &record.Category.ID, &record.Category.Name, &record.Type, &occurredOn,
		&record.Amount, &record.Description, &record.CreatedAt, &record.UpdatedAt,
	)
	record.OccurredOn = occurredOn.Format("2006-01-02")
	return record, err
}

func (r *Repository) DeleteRecord(ctx context.Context, userID, id int64) error {
	tag, err := r.pool.Exec(ctx, `DELETE FROM records WHERE id=$1 AND user_id=$2`, id, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}
