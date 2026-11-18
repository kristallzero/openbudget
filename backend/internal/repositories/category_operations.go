package repositories

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

const categoryColumns = `id,parent_id,name,record_type,created_at,updated_at,version,position`

func scanCategory(row pgx.Row) (models.Category, error) {
	c := models.Category{Children: []*models.Category{}}
	err := row.Scan(&c.ID, &c.ParentID, &c.Name, &c.Type, &c.CreatedAt, &c.UpdatedAt, &c.Version, &c.Position)
	c.ETag = fmt.Sprintf("\"category-%d-%d\"", c.ID, c.Version)
	return c, err
}

func categoryOrderTag(n int64) string { return fmt.Sprintf("\"category-order-%d\"", n) }
func (r *Repository) CategoryList(ctx context.Context, userID int64, typ models.RecordType, sortKey, direction string) (models.CategoryList, error) {
	out := models.CategoryList{Items: []*models.Category{}}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	var revision int64
	if err = tx.QueryRow(ctx, `SELECT category_order_revision FROM users WHERE id=$1`, userID).Scan(&revision); err != nil {
		return out, err
	}
	out.OrderRevision = categoryOrderTag(revision)
	rows, err := tx.Query(ctx, `SELECT `+categoryColumns+` FROM categories WHERE user_id=$1 AND record_type=$2`, userID, typ)
	if err != nil {
		return out, err
	}
	all := []*models.Category{}
	byID := map[int64]*models.Category{}
	for rows.Next() {
		c, e := scanCategory(rows)
		if e != nil {
			rows.Close()
			return out, e
		}
		all = append(all, &c)
		byID[c.ID] = &c
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return out, err
	}
	less := func(a, b *models.Category) bool {
		cmp := 0
		switch sortKey {
		case "name":
			cmp = strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
		case "created_at":
			cmp = a.CreatedAt.Compare(b.CreatedAt)
		case "updated_at":
			cmp = a.UpdatedAt.Compare(b.UpdatedAt)
		default:
			if a.Position < b.Position {
				cmp = -1
			} else if a.Position > b.Position {
				cmp = 1
			}
		}
		if cmp == 0 {
			return a.ID < b.ID
		}
		if direction == "desc" {
			return cmp > 0
		}
		return cmp < 0
	}
	sort.Slice(all, func(i, j int) bool { return less(all[i], all[j]) })
	for _, c := range all {
		if c.ParentID == nil {
			out.Items = append(out.Items, c)
		} else if parent := byID[*c.ParentID]; parent != nil {
			parent.Children = append(parent.Children, c)
		}
	}
	err = tx.Commit(ctx)
	return out, err
}
func (r *Repository) CategoryDetail(ctx context.Context, userID, id int64) (models.Category, error) {
	return scanCategory(r.pool.QueryRow(ctx, `SELECT `+categoryColumns+` FROM categories WHERE user_id=$1 AND id=$2`, userID, id))
}
func sameID(a, b *int64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }
func (r *Repository) CategoryMutation(ctx context.Context, userID int64, key string, fingerprint []byte, action models.CategoryAction) (models.CategoryOutcome, error) {
	var out models.CategoryOutcome
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	// Lock the account before the tree, consistently with account idempotency.
	var revision int64
	if err = tx.QueryRow(ctx, `SELECT category_order_revision FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&revision); err != nil {
		return out, err
	}
	var savedFingerprint, saved []byte
	err = tx.QueryRow(ctx, `SELECT fingerprint,response FROM idempotency_results WHERE user_id=$1 AND key=$2`, userID, key).Scan(&savedFingerprint, &saved)
	if err == nil {
		if !bytes.Equal(savedFingerprint, fingerprint) {
			return out, apperrors.New(apperrors.IdempotencyConflict, "Idempotency key was already used for a different request.")
		}
		err = json.Unmarshal(saved, &out)
		return out, err
	}
	if err != pgx.ErrNoRows {
		return out, err
	}
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, userID); err != nil {
		return out, err
	}
	var current models.Category
	if action.Operation != "create" {
		current, err = scanCategory(tx.QueryRow(ctx, `SELECT `+categoryColumns+` FROM categories WHERE user_id=$1 AND id=$2 FOR UPDATE`, userID, action.ID))
		if err != nil {
			return out, err
		}
		if action.ETag != current.ETag {
			return out, apperrors.New(apperrors.PreconditionFailed, "The category has changed. Reload and retry.")
		}
	}
	orderChanged := false
	switch action.Operation {
	case "create":
		req := action.Create
		req.Name = strings.TrimSpace(req.Name)
		if req.Name == "" || utf8.RuneCountInString(req.Name) > 128 || (req.RecordType != models.Income && req.RecordType != models.Expense) {
			return out, apperrors.New(apperrors.Validation, "Invalid category.")
		}
		if err = r.validateCategoryParent(ctx, tx, userID, 0, req.ParentID, req.RecordType); err != nil {
			return out, err
		}
		current, err = scanCategory(tx.QueryRow(ctx, `INSERT INTO categories(user_id,parent_id,record_type,name,position) SELECT $1,$2,$3,$4,COALESCE(MAX(position),0)+1 FROM categories WHERE user_id=$1 AND record_type=$3 AND parent_id IS NOT DISTINCT FROM $2 RETURNING `+categoryColumns, userID, req.ParentID, req.RecordType, req.Name))
		if err != nil {
			return out, err
		}
		orderChanged = true
		out.Category = &current
	case "update":
		name := current.Name
		if action.Patch.Name != nil {
			name = strings.TrimSpace(*action.Patch.Name)
			if name == "" || utf8.RuneCountInString(name) > 128 {
				return out, apperrors.New(apperrors.Validation, "Category name must contain 1 to 128 characters.")
			}
		}
		if action.Patch.ParentID != nil || action.Patch.ClearParent {
			return out, apperrors.New(apperrors.Validation, "Use the move operation to change parent.")
		}
		if name != current.Name {
			current, err = scanCategory(tx.QueryRow(ctx, `UPDATE categories SET name=$3,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING `+categoryColumns, userID, action.ID, name))
			if err != nil {
				return out, err
			}
		}
		out.Category = &current
	case "move":
		move := action.Move
		if move.OrderRevision != categoryOrderTag(revision) {
			return out, apperrors.New(apperrors.PreconditionFailed, "Category order has changed. Reload and retry.")
		}
		if move.BeforeID != nil && move.AfterID != nil {
			return out, apperrors.New(apperrors.Validation, "Specify at most one placement anchor.")
		}
		if err = r.validateCategoryParent(ctx, tx, userID, current.ID, move.ParentID, current.Type); err != nil {
			return out, err
		}
		rows, e := tx.Query(ctx, `SELECT id FROM categories WHERE user_id=$1 AND record_type=$2 AND parent_id IS NOT DISTINCT FROM $3 ORDER BY position,id`, userID, current.Type, move.ParentID)
		if e != nil {
			return out, e
		}
		var ids []int64
		oldIndex := -1
		for rows.Next() {
			var id int64
			if e = rows.Scan(&id); e != nil {
				rows.Close()
				return out, e
			}
			if id == current.ID {
				oldIndex = len(ids)
			} else {
				ids = append(ids, id)
			}
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return out, e
		}
		idx := len(ids)
		anchor := move.BeforeID
		if anchor == nil {
			anchor = move.AfterID
		}
		if anchor != nil {
			idx = -1
			for i, id := range ids {
				if id == *anchor {
					idx = i
					if move.AfterID != nil {
						idx++
					}
					break
				}
			}
			if idx < 0 {
				return out, apperrors.New(apperrors.Validation, "Placement anchor must be a different sibling in the destination.")
			}
		}
		parentChanged := !sameID(current.ParentID, move.ParentID)
		orderChanged = parentChanged || oldIndex != idx
		if orderChanged {
			ids = append(ids, 0)
			copy(ids[idx+1:], ids[idx:])
			ids[idx] = current.ID
			for i, id := range ids {
				if id == current.ID && parentChanged {
					current, err = scanCategory(tx.QueryRow(ctx, `UPDATE categories SET parent_id=$3,position=$4,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2 RETURNING `+categoryColumns, userID, id, move.ParentID, i+1))
				} else {
					_, err = tx.Exec(ctx, `UPDATE categories SET position=$3 WHERE user_id=$1 AND id=$2`, userID, id, i+1)
				}
				if err != nil {
					return out, err
				}
			}
		}
		out.Category = &current
	case "delete":
		ids, e := categorySubtree(ctx, tx, userID, action.ID)
		if e != nil {
			return out, e
		}
		rows, e := tx.Query(ctx, `SELECT id FROM categories WHERE user_id=$1 AND id=ANY($2::bigint[]) ORDER BY id FOR UPDATE`, userID, ids)
		if e != nil {
			return out, e
		}
		for rows.Next() {
			var id int64
			if e = rows.Scan(&id); e != nil {
				rows.Close()
				return out, e
			}
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return out, e
		}
		records, e := categoryRecordIDs(ctx, tx, userID, ids, true)
		if e != nil {
			return out, e
		}
		if int64(len(ids)) != action.Expected.CategoryCount || int64(len(records)) != action.Expected.RecordCount || categoryDeletionSnapshot(ids, records) != action.Expected.Snapshot {
			return out, apperrors.New(apperrors.Conflict, "Category contents changed. Review the updated deletion count and confirm again.")
		}
		if _, err = tx.Exec(ctx, `DELETE FROM records WHERE user_id=$1 AND category_id=ANY($2::bigint[])`, userID, ids); err != nil {
			return out, err
		}
		for _, id := range ids {
			if _, err = tx.Exec(ctx, `DELETE FROM categories WHERE user_id=$1 AND id=$2`, userID, id); err != nil {
				return out, err
			}
		}
		out.Deleted = true
		if len(records) > 0 {
			if _, err = tx.Exec(ctx, `UPDATE users SET history_revision=history_revision+1,record_order_revision=record_order_revision+1 WHERE id=$1`, userID); err != nil {
				return out, err
			}
		}
		orderChanged = true
	default:
		return out, apperrors.New(apperrors.Validation, "Invalid category operation.")
	}
	if orderChanged {
		revision++
		if _, err = tx.Exec(ctx, `UPDATE users SET category_order_revision=$2 WHERE id=$1`, userID, revision); err != nil {
			return out, err
		}
	}
	out.OrderRevision = categoryOrderTag(revision)
	raw, err := json.Marshal(out)
	if err != nil {
		return out, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO idempotency_results(user_id,key,fingerprint,response) VALUES($1,$2,$3,$4)`, userID, key, fingerprint, raw); err != nil {
		return out, err
	}
	err = tx.Commit(ctx)
	return out, err
}
