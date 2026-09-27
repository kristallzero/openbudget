package repositories

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (r *Repository) CreateCategory(ctx context.Context, userID int64, request models.CategoryRequest) (models.Category, error) {
	request.Name = strings.TrimSpace(request.Name)
	if request.Name == "" || utf8.RuneCountInString(request.Name) > 128 {
		return models.Category{}, apperrors.New(apperrors.Validation, "Category name must contain 1 to 128 characters.")
	}
	if request.RecordType != models.Income && request.RecordType != models.Expense {
		return models.Category{}, apperrors.New(apperrors.Validation, "record_type must be income or expense.")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return models.Category{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, userID); err != nil {
		return models.Category{}, err
	}
	if err := r.validateCategoryParent(ctx, tx, userID, 0, request.ParentID, request.RecordType); err != nil {
		return models.Category{}, err
	}
	var category models.Category
	err = tx.QueryRow(ctx, `INSERT INTO categories(user_id,parent_id,record_type,name) VALUES($1,$2,$3,$4) RETURNING id,parent_id,name,record_type`, userID, request.ParentID, request.RecordType, request.Name).Scan(&category.ID, &category.ParentID, &category.Name, &category.Type)
	if err != nil {
		return models.Category{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return models.Category{}, err
	}
	category.Children = []*models.Category{}
	return category, nil
}

func (r *Repository) ListCategories(ctx context.Context, userID int64, recordType models.RecordType) ([]*models.Category, error) {
	rows, err := r.pool.Query(ctx, `SELECT id,parent_id,name,record_type FROM categories WHERE user_id=$1 AND record_type=$2 ORDER BY lower(name),id`, userID, recordType)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	byID := map[int64]*models.Category{}
	var all []*models.Category
	roots := make([]*models.Category, 0)
	for rows.Next() {
		category := &models.Category{Children: []*models.Category{}}
		if err := rows.Scan(&category.ID, &category.ParentID, &category.Name, &category.Type); err != nil {
			return nil, err
		}
		byID[category.ID] = category
		all = append(all, category)
		if category.ParentID == nil {
			roots = append(roots, category)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, category := range all {
		if category.ParentID != nil {
			if parent := byID[*category.ParentID]; parent != nil {
				parent.Children = append(parent.Children, category)
			}
		}
	}
	return roots, nil
}

// validateCategoryParent keeps the user-defined tree acyclic and at most five levels deep.
// It loads one user's small category set so the same rule is used for creation and moves.
func (r *Repository) validateCategoryParent(ctx context.Context, tx pgx.Tx, userID, movingID int64, target *int64, recordType models.RecordType) error {
	if target == nil {
		return nil
	}
	type node struct {
		parent     *int64
		recordType models.RecordType
	}
	rows, err := tx.Query(ctx, `SELECT id,parent_id,record_type FROM categories WHERE user_id=$1`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	nodes := map[int64]node{}
	children := map[int64][]int64{}
	for rows.Next() {
		var id int64
		var category node
		if err := rows.Scan(&id, &category.parent, &category.recordType); err != nil {
			return err
		}
		nodes[id] = category
		if category.parent != nil {
			children[*category.parent] = append(children[*category.parent], id)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	targetNode, ok := nodes[*target]
	if !ok || targetNode.recordType != recordType {
		return apperrors.New(apperrors.Validation, "Parent category must exist and have the same type.")
	}
	depth := 1
	for current := *target; ; {
		if movingID != 0 && current == movingID {
			return apperrors.New(apperrors.Validation, "Category cannot be moved into itself or a descendant.")
		}
		category := nodes[current]
		if category.parent == nil {
			break
		}
		depth++
		current = *category.parent
		if depth > 5 {
			return apperrors.New(apperrors.Validation, "Category hierarchy is invalid.")
		}
	}
	height := 1
	var descend func(int64, int) error
	descend = func(id int64, level int) error {
		if level > height {
			height = level
		}
		for _, child := range children[id] {
			if err := descend(child, level+1); err != nil {
				return err
			}
		}
		return nil
	}
	if movingID != 0 {
		if _, ok := nodes[movingID]; !ok {
			return pgx.ErrNoRows
		}
		if err := descend(movingID, 1); err != nil {
			return err
		}
	}
	if depth+height > 5 {
		return apperrors.New(apperrors.Validation, "Category nesting cannot exceed five levels.")
	}
	return nil
}

func (r *Repository) CategoryByID(ctx context.Context, userID, id int64) (models.Category, error) {
	category := models.Category{Children: []*models.Category{}}
	err := r.pool.QueryRow(ctx, `SELECT id,parent_id,name,record_type FROM categories WHERE id=$1 AND user_id=$2`, id, userID).Scan(&category.ID, &category.ParentID, &category.Name, &category.Type)
	return category, err
}

func (r *Repository) UpdateCategory(ctx context.Context, userID, id int64, name *string, parentID *int64, clear bool) (models.Category, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return models.Category{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, userID); err != nil {
		return models.Category{}, err
	}
	category := models.Category{Children: []*models.Category{}}
	err = tx.QueryRow(ctx, `SELECT id,parent_id,name,record_type FROM categories WHERE id=$1 AND user_id=$2`, id, userID).Scan(&category.ID, &category.ParentID, &category.Name, &category.Type)
	if err != nil {
		return category, err
	}
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" || utf8.RuneCountInString(trimmed) > 128 {
			return category, apperrors.New(apperrors.Validation, "Category name must contain 1 to 128 characters.")
		}
		name = &trimmed
	}
	target := category.ParentID
	if clear {
		target = nil
	} else if parentID != nil {
		target = parentID
	}
	if err := r.validateCategoryParent(ctx, tx, userID, id, target, category.Type); err != nil {
		return category, err
	}
	err = tx.QueryRow(ctx, `UPDATE categories SET name=COALESCE($3,name),parent_id=$4,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING id,parent_id,name,record_type`, id, userID, name, target).Scan(&category.ID, &category.ParentID, &category.Name, &category.Type)
	if err != nil {
		return category, err
	}
	if err = tx.Commit(ctx); err != nil {
		return category, err
	}
	return category, nil
}

type categoryQueryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func categorySubtree(ctx context.Context, queryer categoryQueryer, userID, id int64) ([]int64, error) {
	rows, err := queryer.Query(ctx, `WITH RECURSIVE subtree AS (
		SELECT id, 0 AS depth FROM categories WHERE id=$2 AND user_id=$1
		UNION ALL
		SELECT child.id, subtree.depth+1 FROM categories child JOIN subtree ON child.parent_id=subtree.id WHERE child.user_id=$1
	) SELECT id FROM subtree ORDER BY depth DESC,id DESC`, userID, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]int64, 0)
	for rows.Next() {
		var categoryID int64
		if err := rows.Scan(&categoryID); err != nil {
			return nil, err
		}
		ids = append(ids, categoryID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, pgx.ErrNoRows
	}
	return ids, nil
}

func categoryRecordIDs(ctx context.Context, queryer categoryQueryer, userID int64, categoryIDs []int64, lock bool) ([]int64, error) {
	query := `SELECT id FROM records WHERE user_id=$1 AND category_id=ANY($2::bigint[]) ORDER BY id`
	if lock {
		query += ` FOR UPDATE`
	}
	rows, err := queryer.Query(ctx, query, userID, categoryIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]int64, 0)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func categoryDeletionSnapshot(categoryIDs, recordIDs []int64) string {
	hash := sha256.New()
	sortedCategoryIDs := slices.Clone(categoryIDs)
	slices.Sort(sortedCategoryIDs)
	for _, id := range sortedCategoryIDs {
		fmt.Fprintf(hash, "category:%d\n", id)
	}
	for _, id := range recordIDs {
		fmt.Fprintf(hash, "record:%d\n", id)
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func (r *Repository) CategoryDeletionPreview(ctx context.Context, userID, id int64) (models.CategoryDeletionPreview, error) {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return models.CategoryDeletionPreview{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	ids, err := categorySubtree(ctx, tx, userID, id)
	if err != nil {
		return models.CategoryDeletionPreview{}, err
	}
	recordIDs, err := categoryRecordIDs(ctx, tx, userID, ids, false)
	if err != nil {
		return models.CategoryDeletionPreview{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return models.CategoryDeletionPreview{}, err
	}
	return models.CategoryDeletionPreview{
		CategoryCount: int64(len(ids)),
		RecordCount:   int64(len(recordIDs)),
		Snapshot:      categoryDeletionSnapshot(ids, recordIDs),
	}, nil
}

func (r *Repository) DeleteCategory(ctx context.Context, userID, id int64, expected models.CategoryDeletionPreview) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, userID); err != nil {
		return err
	}
	ids, err := categorySubtree(ctx, tx, userID, id)
	if err != nil {
		return err
	}
	// Lock category rows before counting so concurrent record inserts cannot
	// add data to the branch after the user has confirmed the preview.
	rows, err := tx.Query(ctx, `SELECT id FROM categories WHERE user_id=$1 AND id=ANY($2::bigint[]) ORDER BY id FOR UPDATE`, userID, ids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var lockedID int64
		if err := rows.Scan(&lockedID); err != nil {
			rows.Close()
			return err
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	recordIDs, err := categoryRecordIDs(ctx, tx, userID, ids, true)
	if err != nil {
		return err
	}
	if int64(len(ids)) != expected.CategoryCount || int64(len(recordIDs)) != expected.RecordCount || categoryDeletionSnapshot(ids, recordIDs) != expected.Snapshot {
		return apperrors.New(apperrors.Conflict, "Category contents changed. Review the updated deletion count and confirm again.")
	}
	if _, err := tx.Exec(ctx, `DELETE FROM records WHERE user_id=$1 AND category_id=ANY($2::bigint[])`, userID, ids); err != nil {
		return err
	}
	for _, categoryID := range ids {
		if _, err := tx.Exec(ctx, `DELETE FROM categories WHERE id=$1 AND user_id=$2`, categoryID, userID); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
