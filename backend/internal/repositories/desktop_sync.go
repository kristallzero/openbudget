package repositories

import (
	"context"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (r *Repository) DesktopSyncChanges(ctx context.Context, userID int64, after *int64, limit int) (models.DesktopSyncPage, error) {
	page := models.DesktopSyncPage{Changes: []models.DesktopSyncChange{}}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return page, err
	}
	defer tx.Rollback(ctx)
	var head, recordOrder, categoryOrder int64
	if err := tx.QueryRow(ctx, `
		SELECT h.revision,u.record_order_revision,u.category_order_revision
		FROM desktop_sync_head h JOIN users u ON u.id=h.user_id
		WHERE h.user_id=$1`, userID).Scan(&head, &recordOrder, &categoryOrder); err != nil {
		return page, err
	}
	page.Cursor = strconv.FormatInt(head, 10)
	page.RecordOrderRevision = fmt.Sprintf("\"record-order-%d\"", recordOrder)
	page.CategoryOrderRevision = categoryOrderTag(categoryOrder)
	if after != nil {
		if *after > head {
			return page, apperrors.New(apperrors.Conflict, "The sync cursor is newer than this account. Reload a full snapshot.")
		}
		if *after != head {
			if err := readDesktopSyncChanges(ctx, tx, userID, *after, limit, &page); err != nil {
				return page, err
			}
		}
	}
	return page, tx.Commit(ctx)
}

func readDesktopSyncChanges(ctx context.Context, tx pgx.Tx, userID, after int64, limit int, page *models.DesktopSyncPage) error {
	rows, err := tx.Query(ctx, `
		SELECT kind,resource_id,revision FROM desktop_sync_change
		WHERE user_id=$1 AND revision>$2 ORDER BY revision LIMIT $3`, userID, after, limit+1)
	if err != nil {
		return err
	}
	defer rows.Close()
	positions := make(map[string]map[int64]int, 2)
	ids := make(map[string][]int64, 2)
	var previousRevision int64
	for rows.Next() {
		var change models.DesktopSyncChange
		var revision int64
		if err := rows.Scan(&change.Kind, &change.ID, &revision); err != nil {
			return err
		}
		if len(page.Changes) == limit {
			page.Cursor = strconv.FormatInt(previousRevision, 10)
			page.HasMore = true
			break
		}
		if positions[change.Kind] == nil {
			positions[change.Kind] = make(map[int64]int)
		}
		positions[change.Kind][change.ID] = len(page.Changes)
		ids[change.Kind] = append(ids[change.Kind], change.ID)
		previousRevision = revision
		page.Changes = append(page.Changes, change)
	}
	rows.Close()
	if rows.Err() != nil {
		return rows.Err()
	}
	return resolveSyncItems(ctx, tx, userID, page, ids, positions)
}

func resolveSyncItems(ctx context.Context, tx pgx.Tx, userID int64, page *models.DesktopSyncPage, ids map[string][]int64, positions map[string]map[int64]int) error {
	for _, kind := range []string{"categories", "records"} {
		if len(ids[kind]) == 0 {
			continue
		}
		query := `SELECT ` + categoryColumns + ` FROM categories WHERE user_id=$1 AND id=ANY($2)`
		if kind == "records" {
			query = journalSelect + ` WHERE r.user_id=$1 AND r.id=ANY($2)`
		}
		rows, err := tx.Query(ctx, query, userID, ids[kind])
		if err != nil {
			return err
		}
		for rows.Next() {
			var id, position int64
			var item any
			if kind == "categories" {
				category, err := scanCategory(rows)
				if err != nil {
					rows.Close()
					return err
				}
				id, position, item = category.ID, category.Position, category
			} else {
				record, err := scanJournal(rows)
				if err != nil {
					rows.Close()
					return err
				}
				id, position, item = record.ID, record.Position, record
			}
			index := positions[kind][id]
			positionString := strconv.FormatInt(position, 10)
			page.Changes[index].Position = &positionString
			page.Changes[index].Item = item
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
	}
	return nil
}
