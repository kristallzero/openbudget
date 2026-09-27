package repositories

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func integrationRepository(t *testing.T) (*Repository, *pgxpool.Pool) {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	if err = pool.Ping(context.Background()); err != nil {
		pool.Close()
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return New(pool), pool
}

func createIntegrationUser(t *testing.T, repository *Repository, suffix string) models.User {
	t.Helper()
	user, err := repository.CreateUser(context.Background(), fmt.Sprintf("integration-%s-%d@example.com", suffix, time.Now().UnixNano()), "not-used")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = repository.pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, user.ID)
	})
	return user
}

func TestEmptyCollectionsSerializeAsArrays(t *testing.T) {
	repository, _ := integrationRepository(t)
	user := createIntegrationUser(t, repository, "empty")

	categories, err := repository.ListCategories(context.Background(), user.ID, models.Expense)
	if err != nil {
		t.Fatal(err)
	}
	page, err := repository.ListRecords(context.Background(), user.ID, models.Expense, 100, models.RecordFilters{})
	if err != nil {
		t.Fatal(err)
	}
	breakdown, err := repository.Breakdown(context.Background(), user.ID, models.Expense, "", "", nil, 1)
	if err != nil {
		t.Fatal(err)
	}
	series, err := repository.Series(context.Background(), user.ID, "", "", "month")
	if err != nil {
		t.Fatal(err)
	}

	for name, value := range map[string]any{"categories": categories, "records": page.Items, "breakdown": breakdown.Items, "series": series.Items} {
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatalf("marshal %s: %v", name, err)
		}
		if string(raw) != "[]" {
			t.Errorf("%s serialized as %s", name, raw)
		}
	}
}

func TestCategoryNamesAreUniqueWithinRecordType(t *testing.T) {
	repository, _ := integrationRepository(t)
	user := createIntegrationUser(t, repository, "category-names")

	expense, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Shared", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Shared", RecordType: models.Income}); err != nil {
		t.Fatalf("same name should be allowed in the other record type: %v", err)
	}
	_, err = repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "sHaReD", RecordType: models.Expense, ParentID: &expense.ID})
	var pgError *pgconn.PgError
	if !errors.As(err, &pgError) || pgError.Code != "23505" {
		t.Fatalf("expected case-insensitive duplicate within expense categories, got %v", err)
	}
}

func TestDatabaseRejectsCrossOwnerRelationships(t *testing.T) {
	repository, pool := integrationRepository(t)
	first := createIntegrationUser(t, repository, "first")
	second := createIntegrationUser(t, repository, "second")
	category, err := repository.CreateCategory(context.Background(), first.ID, models.CategoryRequest{Name: "First category", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}

	_, err = pool.Exec(context.Background(), `INSERT INTO categories(user_id,parent_id,record_type,name) VALUES($1,$2,'expense','Invalid child')`, second.ID, category.ID)
	assertForeignKeyViolation(t, err)
	_, err = pool.Exec(context.Background(), `INSERT INTO records(user_id,category_id,record_type,occurred_on,amount_minor) VALUES($1,$2,'expense','2026-09-09',100)`, second.ID, category.ID)
	assertForeignKeyViolation(t, err)
	_, err = pool.Exec(context.Background(), `INSERT INTO records(user_id,category_id,record_type,occurred_on,amount_minor) VALUES($1,$2,'income','2026-09-09',100)`, first.ID, category.ID)
	assertForeignKeyViolation(t, err)
	_, err = pool.Exec(context.Background(), `UPDATE categories SET record_type='income' WHERE id=$1`, category.ID)
	var pgError *pgconn.PgError
	if !errors.As(err, &pgError) || pgError.Code != "23514" {
		t.Fatalf("expected check violation for immutable category type, got %v", err)
	}
}

func TestConcurrentPartialUpdatesDoNotClobberFields(t *testing.T) {
	repository, _ := integrationRepository(t)
	user := createIntegrationUser(t, repository, "concurrent")
	firstRoot, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "First root", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	secondRoot, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Second root", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	child, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Child", RecordType: models.Expense, ParentID: &firstRoot.ID})
	if err != nil {
		t.Fatal(err)
	}
	description := "Original"
	record, err := repository.CreateRecord(context.Background(), user.ID, models.RecordRequest{CategoryID: child.ID, OccurredOn: "2026-09-09", Amount: 100, Description: &description})
	if err != nil {
		t.Fatal(err)
	}

	categoryName := "Renamed child"
	categoryErrors := make(chan error, 2)
	go func() {
		_, updateErr := repository.UpdateCategory(context.Background(), user.ID, child.ID, &categoryName, nil, false)
		categoryErrors <- updateErr
	}()
	go func() {
		_, updateErr := repository.UpdateCategory(context.Background(), user.ID, child.ID, nil, &secondRoot.ID, false)
		categoryErrors <- updateErr
	}()
	for range 2 {
		if err = <-categoryErrors; err != nil {
			t.Fatal(err)
		}
	}
	updatedCategory, err := repository.CategoryByID(context.Background(), user.ID, child.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updatedCategory.Name != categoryName || updatedCategory.ParentID == nil || *updatedCategory.ParentID != secondRoot.ID {
		t.Fatalf("category update was clobbered: %#v", updatedCategory)
	}

	nextAmount := models.Money(200)
	nextDescription := "Updated"
	recordErrors := make(chan error, 2)
	go func() {
		_, updateErr := repository.UpdateRecord(context.Background(), user.ID, record.ID, models.RecordPatch{Amount: &nextAmount})
		recordErrors <- updateErr
	}()
	go func() {
		_, updateErr := repository.UpdateRecord(context.Background(), user.ID, record.ID, models.RecordPatch{Description: &nextDescription})
		recordErrors <- updateErr
	}()
	for range 2 {
		if err = <-recordErrors; err != nil {
			t.Fatal(err)
		}
	}
	updatedRecord, err := repository.RecordByID(context.Background(), user.ID, record.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updatedRecord.Amount != nextAmount || updatedRecord.Description == nil || *updatedRecord.Description != nextDescription {
		t.Fatalf("record update was clobbered: %#v", updatedRecord)
	}
}

func TestDeleteCategoryRemovesDescendantsAndRecordsAtomically(t *testing.T) {
	repository, pool := integrationRepository(t)
	user := createIntegrationUser(t, repository, "category-deletion")
	other := createIntegrationUser(t, repository, "category-deletion-other")
	root, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Root", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	child, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Child", RecordType: models.Expense, ParentID: &root.ID})
	if err != nil {
		t.Fatal(err)
	}
	grandchild, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Grandchild", RecordType: models.Expense, ParentID: &child.ID})
	if err != nil {
		t.Fatal(err)
	}
	outside, err := repository.CreateCategory(context.Background(), user.ID, models.CategoryRequest{Name: "Outside", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{root.ID, child.ID, grandchild.ID, outside.ID} {
		if _, err := repository.CreateRecord(context.Background(), user.ID, models.RecordRequest{CategoryID: id, OccurredOn: "2026-09-09", Amount: 100}); err != nil {
			t.Fatal(err)
		}
	}

	preview, err := repository.CategoryDeletionPreview(context.Background(), user.ID, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	if preview.CategoryCount != 3 || preview.RecordCount != 3 {
		t.Fatalf("unexpected deletion preview: %#v", preview)
	}
	if len(preview.Snapshot) != 64 {
		t.Fatalf("deletion preview has no snapshot: %#v", preview)
	}
	if _, err := repository.CategoryDeletionPreview(context.Background(), other.ID, root.ID); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("another user could preview the category: %v", err)
	}
	wrongCount := preview
	wrongCount.RecordCount--
	if err := repository.DeleteCategory(context.Background(), user.ID, root.ID, wrongCount); err == nil {
		t.Fatal("deletion with a stale record count succeeded")
	} else if kind, _, ok := apperrors.Details(err); !ok || kind != apperrors.Conflict {
		t.Fatalf("expected stale preview conflict, got %v", err)
	}
	var remaining int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM records WHERE user_id=$1`, user.ID).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 4 {
		t.Fatalf("stale preview deleted records: %d remain", remaining)
	}
	var replacedRecordID int64
	if err := pool.QueryRow(context.Background(), `SELECT id FROM records WHERE user_id=$1 AND category_id=$2`, user.ID, child.ID).Scan(&replacedRecordID); err != nil {
		t.Fatal(err)
	}
	if err := repository.DeleteRecord(context.Background(), user.ID, replacedRecordID); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.CreateRecord(context.Background(), user.ID, models.RecordRequest{CategoryID: child.ID, OccurredOn: "2026-09-10", Amount: 200}); err != nil {
		t.Fatal(err)
	}
	if err := repository.DeleteCategory(context.Background(), user.ID, root.ID, preview); err == nil {
		t.Fatal("deletion with replaced records but equal counts succeeded")
	} else if kind, _, ok := apperrors.Details(err); !ok || kind != apperrors.Conflict {
		t.Fatalf("expected changed membership conflict, got %v", err)
	}
	freshPreview, err := repository.CategoryDeletionPreview(context.Background(), user.ID, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	if freshPreview.Snapshot == preview.Snapshot {
		t.Fatal("replaced record did not change the deletion snapshot")
	}
	if err := repository.DeleteCategory(context.Background(), user.ID, root.ID, freshPreview); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM categories WHERE user_id=$1`, user.ID).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 1 {
		t.Fatalf("expected only unrelated category, found %d", remaining)
	}
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM records WHERE user_id=$1`, user.ID).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 1 {
		t.Fatalf("expected only unrelated record, found %d", remaining)
	}
	if _, err := repository.CategoryByID(context.Background(), user.ID, outside.ID); err != nil {
		t.Fatalf("unrelated category was removed: %v", err)
	}
}

func assertForeignKeyViolation(t *testing.T, err error) {
	t.Helper()
	var pgError *pgconn.PgError
	if !errors.As(err, &pgError) || pgError.Code != "23503" {
		t.Fatalf("expected foreign-key violation, got %v", err)
	}
}
