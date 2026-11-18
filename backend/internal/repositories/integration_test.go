package repositories

import (
	"bytes"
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
	"github.com/kristallzero/openbudget/backend/internal/portability"
	"github.com/kristallzero/openbudget/backend/internal/services"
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

func TestAccountIdempotencyAndPreconditions(t *testing.T) {
	repository, _ := integrationRepository(t)
	user := createIntegrationUser(t, repository, "account-retry")
	ctx := context.Background()
	applyCalls := 0
	apply := func(current models.User, _ string) (models.User, *string, error) {
		applyCalls++
		current.Preferences.Theme = "dark"
		return current, nil, nil
	}
	fingerprint := []byte("request-one")
	updated, err := repository.UpdateAccountAtomic(ctx, user.ID, "key-one", fingerprint, user.Version, apply)
	if err != nil || updated.Version != user.Version+1 || updated.Preferences.Theme != "dark" {
		t.Fatalf("update: %+v %v", updated, err)
	}
	replay, err := repository.UpdateAccountAtomic(ctx, user.ID, "key-one", fingerprint, user.Version, apply)
	if err != nil || replay.Version != updated.Version || applyCalls != 1 {
		t.Fatalf("replay: %+v calls=%d err=%v", replay, applyCalls, err)
	}
	_, err = repository.UpdateAccountAtomic(ctx, user.ID, "key-one", []byte("different"), user.Version, apply)
	if kind, _, _ := apperrors.Details(err); kind != apperrors.IdempotencyConflict {
		t.Fatalf("expected key conflict, got %v", err)
	}
	_, err = repository.UpdateAccountAtomic(ctx, user.ID, "key-two", fingerprint, user.Version, apply)
	if kind, _, _ := apperrors.Details(err); kind != apperrors.PreconditionFailed {
		t.Fatalf("expected stale conflict, got %v", err)
	}
	noop, err := repository.UpdateAccountAtomic(ctx, user.ID, "key-three", fingerprint, updated.Version, apply)
	if err != nil || noop.Version != updated.Version || !noop.UpdatedAt.Equal(updated.UpdatedAt) {
		t.Fatalf("no-op: %+v %v", noop, err)
	}
}

func TestAccountConcurrentRetryAndRollback(t *testing.T) {
	repository, pool := integrationRepository(t)
	user := createIntegrationUser(t, repository, "account-concurrent")
	ctx := context.Background()
	type result struct {
		user models.User
		err  error
	}
	results := make(chan result, 2)
	apply := func(u models.User, _ string) (models.User, *string, error) {
		u.Preferences.Language = "ru"
		return u, nil, nil
	}
	for i := 0; i < 2; i++ {
		go func() {
			u, err := repository.UpdateAccountAtomic(ctx, user.ID, "concurrent", []byte("same"), user.Version, apply)
			results <- result{u, err}
		}()
	}
	for i := 0; i < 2; i++ {
		r := <-results
		if r.err != nil || r.user.Version != user.Version+1 {
			t.Fatalf("concurrent retry: %+v %v", r.user, r.err)
		}
	}
	var receipts int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM idempotency_results WHERE user_id=$1 AND key='concurrent'`, user.ID).Scan(&receipts); err != nil || receipts != 1 {
		t.Fatalf("receipts=%d err=%v", receipts, err)
	}
	failure := func(u models.User, _ string) (models.User, *string, error) {
		return u, nil, apperrors.New(apperrors.Validation, "failed")
	}
	if _, err := repository.UpdateAccountAtomic(ctx, user.ID, "rollback", []byte("retry"), user.Version+1, failure); err == nil {
		t.Fatal("expected error")
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM idempotency_results WHERE user_id=$1 AND key='rollback'`, user.ID).Scan(&receipts); err != nil || receipts != 0 {
		t.Fatalf("failed update retained receipt: %d %v", receipts, err)
	}
	if _, err := repository.UpdateAccountAtomic(ctx, user.ID, "rollback", []byte("retry"), user.Version+1, apply); err != nil {
		t.Fatalf("retry after rollback: %v", err)
	}
}

func TestCategoryMutationsOrderingAndRetry(t *testing.T) {
	repository, _ := integrationRepository(t)
	u := createIntegrationUser(t, repository, "category-order")
	ctx := context.Background()
	mutate := func(key string, action models.CategoryAction) (models.CategoryOutcome, error) {
		return repository.CategoryMutation(ctx, u.ID, key, []byte(key), action)
	}
	create := func(key, name string, parent *int64) models.CategoryOutcome {
		out, err := mutate(key, models.CategoryAction{Operation: "create", Create: models.CategoryRequest{Name: name, RecordType: models.Expense, ParentID: parent}})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	a := create("a", "Alpha", nil)
	b := create("b", "Beta", nil)
	child := create("child", "Child", &a.Category.ID)
	list, err := repository.CategoryList(ctx, u.ID, models.Expense, "manual", "asc")
	if err != nil {
		t.Fatal(err)
	}
	move := models.CategoryAction{Operation: "move", ID: b.Category.ID, ETag: b.Category.ETag, Move: models.CategoryMove{ParentID: nil, BeforeID: &a.Category.ID, OrderRevision: list.OrderRevision}}
	moved, err := mutate("move", move)
	if err != nil {
		t.Fatal(err)
	}
	if moved.Category.ETag != b.Category.ETag || !moved.Category.UpdatedAt.Equal(b.Category.UpdatedAt) || moved.OrderRevision == list.OrderRevision {
		t.Fatal("pure reorder changed content or failed to advance ordering")
	}
	replay, err := mutate("move", move)
	if err != nil || replay.OrderRevision != moved.OrderRevision {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	_, err = mutate("stale", move)
	if kind, _, _ := apperrors.Details(err); kind != apperrors.PreconditionFailed {
		t.Fatalf("expected stale order: %v", err)
	}
	list, err = repository.CategoryList(ctx, u.ID, models.Expense, "manual", "asc")
	if err != nil || list.Items[0].ID != b.Category.ID {
		t.Fatalf("manual order: %+v %v", list, err)
	}
	_, err = mutate("cycle", models.CategoryAction{Operation: "move", ID: a.Category.ID, ETag: a.Category.ETag, Move: models.CategoryMove{ParentID: &child.Category.ID, OrderRevision: list.OrderRevision}})
	if kind, _, _ := apperrors.Details(err); kind != apperrors.Validation {
		t.Fatalf("expected cycle rejection: %v", err)
	}
	movedChild, err := mutate("child-root", models.CategoryAction{Operation: "move", ID: child.Category.ID, ETag: child.Category.ETag, Move: models.CategoryMove{ParentID: nil, OrderRevision: list.OrderRevision}})
	if err != nil || movedChild.Category.ParentID != nil || movedChild.Category.ETag == child.Category.ETag {
		t.Fatalf("reparent: %+v %v", movedChild, err)
	}
	name := "  Alpha  "
	noOp, err := mutate("noop", models.CategoryAction{Operation: "update", ID: a.Category.ID, ETag: a.Category.ETag, Patch: models.CategoryPatch{Name: &name}})
	if err != nil || noOp.Category.ETag != a.Category.ETag || !noOp.Category.UpdatedAt.Equal(a.Category.UpdatedAt) {
		t.Fatalf("no-op: %+v %v", noOp, err)
	}
}

func TestAccountReceiptPreservesMaximumResourceID(t *testing.T) {
	repository, pool := integrationRepository(t)
	ctx := context.Background()
	const id int64 = 9007199254740991
	_, err := pool.Exec(ctx, `INSERT INTO users(id,email,password_hash) OVERRIDING SYSTEM VALUE VALUES($1,'unsafe-id@example.com','unused')`, id+1)
	var pgError *pgconn.PgError
	if !errors.As(err, &pgError) || pgError.ConstraintName != "users_json_safe_id" {
		t.Fatalf("expected out-of-range ID constraint, got %v", err)
	}
	_, err = pool.Exec(ctx, `INSERT INTO users(id,email,password_hash) OVERRIDING SYSTEM VALUE VALUES($1,$2,'unused')`, id, fmt.Sprintf("large-id-%d@example.com", time.Now().UnixNano()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, id) })
	apply := func(u models.User, _ string) (models.User, *string, error) {
		u.Preferences.Theme = "dark"
		return u, nil, nil
	}
	if _, err = repository.UpdateAccountAtomic(ctx, id, "large-id", []byte("same"), 1, apply); err != nil {
		t.Fatal(err)
	}
	replay, err := repository.UpdateAccountAtomic(ctx, id, "large-id", []byte("same"), 1, apply)
	if err != nil || replay.ID != id {
		t.Fatalf("replay ID=%d err=%v", replay.ID, err)
	}
}

func TestCategoryConcurrentRetryAndReceiptFailureRollback(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "category-atomic")
	ctx := context.Background()
	action := models.CategoryAction{Operation: "create", Create: models.CategoryRequest{Name: "Concurrent", RecordType: models.Expense}}
	type result struct {
		out models.CategoryOutcome
		err error
	}
	results := make(chan result, 2)
	for i := 0; i < 2; i++ {
		go func() {
			out, err := r.CategoryMutation(ctx, u.ID, "category-concurrent", []byte("identical"), action)
			results <- result{out, err}
		}()
	}
	a, b := <-results, <-results
	if a.err != nil || b.err != nil || a.out.Category.ID != b.out.Category.ID {
		t.Fatalf("concurrent results %+v %+v", a, b)
	}
	_, err := pool.Exec(ctx, `CREATE FUNCTION reject_test_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.key='receipt-failure' THEN RAISE EXCEPTION 'receipt failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_test_receipt BEFORE INSERT ON idempotency_results FOR EACH ROW EXECUTE FUNCTION reject_test_receipt()`)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS reject_test_receipt ON idempotency_results; DROP FUNCTION IF EXISTS reject_test_receipt()`)
	})
	action.Create.Name = "Must Roll Back"
	_, err = r.CategoryMutation(ctx, u.ID, "receipt-failure", []byte("same"), action)
	if err == nil {
		t.Fatal("expected receipt write failure")
	}
	var count int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM categories WHERE user_id=$1 AND name='Must Roll Back'`, u.ID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("mutation survived receipt failure: %d %v", count, err)
	}
}

func TestCategoryNewPathDepthAndForeignAnchors(t *testing.T) {
	r, _ := integrationRepository(t)
	u := createIntegrationUser(t, r, "tree-limits")
	other := createIntegrationUser(t, r, "tree-other")
	ctx := context.Background()
	create := func(userID int64, key string, typ models.RecordType, parent *int64) (models.CategoryOutcome, error) {
		return r.CategoryMutation(ctx, userID, key, []byte(key), models.CategoryAction{Operation: "create", Create: models.CategoryRequest{Name: key, RecordType: typ, ParentID: parent}})
	}
	var parent *int64
	var first models.CategoryOutcome
	for i := 1; i <= 5; i++ {
		o, err := create(u.ID, fmt.Sprintf("depth-%d", i), models.Expense, parent)
		if err != nil {
			t.Fatal(err)
		}
		if i == 1 {
			first = o
		}
		id := o.Category.ID
		parent = &id
	}
	if _, err := create(u.ID, "depth-6", models.Expense, parent); err == nil {
		t.Fatal("sixth level accepted")
	}
	foreign, err := create(other.ID, "foreign", models.Expense, nil)
	if err != nil {
		t.Fatal(err)
	}
	income, err := create(u.ID, "income-anchor", models.Income, nil)
	if err != nil {
		t.Fatal(err)
	}
	list, err := r.CategoryList(ctx, u.ID, models.Expense, "manual", "asc")
	if err != nil {
		t.Fatal(err)
	}
	for i, id := range []int64{foreign.Category.ID, income.Category.ID} {
		_, err = r.CategoryMutation(ctx, u.ID, fmt.Sprintf("foreign-anchor-%d", i), []byte(fmt.Sprint(i)), models.CategoryAction{Operation: "move", ID: first.Category.ID, ETag: first.Category.ETag, Move: models.CategoryMove{BeforeID: &id, OrderRevision: list.OrderRevision}})
		if err == nil {
			t.Fatal("foreign anchor accepted")
		}
	}
}

func TestCategoryNewPathSortDirectionsAndTies(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "category-sorts")
	ctx := context.Background()
	ids := []int64{}
	for _, name := range []string{"zeta", "Alpha", "middle"} {
		out, err := r.CategoryMutation(ctx, u.ID, name, []byte(name), models.CategoryAction{Operation: "create", Create: models.CategoryRequest{Name: name, RecordType: models.Expense}})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, out.Category.ID)
	}
	_, err := pool.Exec(ctx, `UPDATE categories SET created_at='2020-01-01T00:00:00Z',updated_at='2020-01-01T00:00:00Z' WHERE user_id=$1`, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		key, dir string
		want     []int64
	}{{"manual", "asc", []int64{ids[0], ids[1], ids[2]}}, {"manual", "desc", []int64{ids[2], ids[1], ids[0]}}, {"name", "asc", []int64{ids[1], ids[2], ids[0]}}, {"name", "desc", []int64{ids[0], ids[2], ids[1]}}, {"created_at", "asc", ids}, {"created_at", "desc", ids}, {"updated_at", "asc", ids}, {"updated_at", "desc", ids}} {
		list, err := r.CategoryList(ctx, u.ID, models.Expense, tc.key, tc.dir)
		if err != nil {
			t.Fatal(err)
		}
		for i, want := range tc.want {
			if list.Items[i].ID != want {
				t.Fatalf("%s/%s index %d got %d want %d", tc.key, tc.dir, i, list.Items[i].ID, want)
			}
		}
	}
}

func TestJournalCursorTiesAndRevisionInvalidation(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "journal-cursors")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Cursor", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	ids := []int64{}
	for i := 0; i < 3; i++ {
		var id int64
		err = pool.QueryRow(ctx, `INSERT INTO records(user_id,category_id,record_type,occurred_on,amount_minor,currency,position,created_at,updated_at) VALUES($1,$2,'expense','2026-01-01',100,'USD',$3,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z') RETURNING id`, u.ID, cat.ID, i+1).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}
		_, err = pool.Exec(ctx, `INSERT INTO record_conversion_snapshots(record_id,source_currency,source_amount_minor,source_precision,target_currency,rate,requested_date,effective_date,source,converted_minor) VALUES($1,'USD',100,2,'USD',1,'2026-01-01','2026-01-01','identity',100)`, id)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	for _, key := range []string{"occurred_on", "created_at", "updated_at"} {
		for _, direction := range []string{"asc", "desc"} {
			f := models.JournalFilters{Type: "all", Sort: key, Direction: direction}
			cursor := ""
			for i := 0; i < 3; i++ {
				page, err := r.JournalList(ctx, u.ID, f, 1, cursor)
				if err != nil {
					t.Fatal(err)
				}
				if len(page.Items) != 1 || page.Items[0].ID != ids[i] {
					t.Fatalf("%s/%s page %d: %+v", key, direction, i, page)
				}
				if i < 2 {
					if page.NextCursor == nil {
						t.Fatal("missing cursor")
					}
					cursor = *page.NextCursor
				} else if page.NextCursor != nil {
					t.Fatal("unexpected continuation")
				}
			}
		}
	}
	f := models.JournalFilters{Type: "all", Sort: "occurred_on", Direction: "desc"}
	first, err := r.JournalList(ctx, u.ID, f, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `UPDATE users SET record_order_revision=record_order_revision+1 WHERE id=$1`, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.JournalList(ctx, u.ID, f, 1, *first.NextCursor); err == nil {
		t.Fatal("stale cursor accepted")
	}
	first, err = r.JournalList(ctx, u.ID, f, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `UPDATE users SET category_order_revision=category_order_revision+1 WHERE id=$1`, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.JournalList(ctx, u.ID, f, 1, *first.NextCursor); err == nil {
		t.Fatal("category revision stale cursor accepted")
	}

}

func TestRecordSnapshotsAndReceiptFailureAreAtomic(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "record-snapshot")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Currency", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "test-secret-long-enough-for-fingerprint")
	amount := "0.04"
	currency := "EUR"
	date := "2026-01-01"
	rate := "0.5"
	action := models.JournalAction{Operation: "create", Input: models.JournalInput{CategoryID: &cat.ID, OccurredOn: &date, Amount: &amount, Currency: &currency, ManualRate: &rate}}
	first, err := svc.JournalMutation(ctx, u.ID, "create-record", []byte("create"), action)
	if err != nil {
		t.Fatal(err)
	}
	nextAmount := "0.05"
	next, err := svc.JournalMutation(ctx, u.ID, "edit-record", []byte("edit"), models.JournalAction{Operation: "update", ID: first.Record.ID, ETag: first.Record.ETag, Input: models.JournalInput{Amount: &nextAmount}})
	if err != nil {
		t.Fatal(err)
	}
	if first.Record.Conversion.ConvertedAmount != "0.02" || next.Record.Conversion.ConvertedAmount != "0.02" || next.Record.Conversion.SourceAmount != "0.05" {
		t.Fatalf("snapshots %+v %+v", first.Record.Conversion, next.Record.Conversion)
	}
	rows, err := pool.Query(ctx, `SELECT source_amount_minor::text FROM record_conversion_snapshots WHERE record_id=$1 ORDER BY id`, first.Record.ID)
	if err != nil {
		t.Fatal(err)
	}
	var values []string
	for rows.Next() {
		var v string
		if err = rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		values = append(values, v)
	}
	rows.Close()
	if len(values) != 2 || values[0] != "4" || values[1] != "5" {
		t.Fatalf("snapshot source values %v", values)
	}
	_, err = pool.Exec(ctx, `CREATE FUNCTION reject_record_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.key='record-receipt-failure' THEN RAISE EXCEPTION 'receipt failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_record_receipt BEFORE INSERT ON idempotency_results FOR EACH ROW EXECUTE FUNCTION reject_record_receipt()`)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS reject_record_receipt ON idempotency_results; DROP FUNCTION IF EXISTS reject_record_receipt()`)
	})
	_, err = svc.JournalMutation(ctx, u.ID, "record-receipt-failure", []byte("failure"), action)
	if err == nil {
		t.Fatal("expected receipt failure")
	}
	var records, snapshots int
	err = pool.QueryRow(ctx, `SELECT count(*) FROM records WHERE user_id=$1`, u.ID).Scan(&records)
	if err != nil {
		t.Fatal(err)
	}
	err = pool.QueryRow(ctx, `SELECT count(*) FROM record_conversion_snapshots s JOIN records r ON r.id=s.record_id WHERE r.user_id=$1`, u.ID).Scan(&snapshots)
	if err != nil || records != 1 || snapshots != 2 {
		t.Fatalf("failed receipt leaked mutation records=%d snapshots=%d err=%v", records, snapshots, err)
	}
}

func TestReportUsesStoredConvertedAmountsAcrossAllTime(t *testing.T) {
	r, _ := integrationRepository(t)
	u := createIntegrationUser(t, r, "report")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Report", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "test-report-secret")
	for i, row := range []struct{ date, amount, currency, rate string }{{"2000-01-01", "0.01", "EUR", "0.5"}, {"2100-01-01", "0.03", "EUR", "0.5"}, {"2026-01-01", "10", "JPY", "0.5"}} {
		_, err = svc.JournalMutation(ctx, u.ID, fmt.Sprintf("report-%d", i), []byte(fmt.Sprint(i)), models.JournalAction{Operation: "create", Input: models.JournalInput{CategoryID: &cat.ID, OccurredOn: &row.date, Amount: &row.amount, Currency: &row.currency, ManualRate: &row.rate}})
		if err != nil {
			t.Fatal(err)
		}
	}
	report, err := r.Report(ctx, u.ID, models.ReportFilter{}, "year")
	if err != nil {
		t.Fatal(err)
	}
	if report.Summary.Expense != "5.02" || report.Summary.Net != "-5.02" || len(report.Buckets) != 3 || len(report.Originals) != 2 {
		t.Fatalf("report %+v", report)
	}
	if report.Buckets[0].Start != "2000-01-01" || report.Buckets[2].End != "2100-12-31" {
		t.Fatalf("bounds %+v", report.Buckets)
	}
	filtered, err := r.Report(ctx, u.ID, models.ReportFilter{Currency: "EUR", DateFrom: "2000-01-01", DateTo: "2100-01-01"}, "month")
	if err != nil || filtered.Summary.Expense != "0.02" || len(filtered.Originals) != 1 {
		t.Fatalf("filtered %+v %v", filtered, err)
	}
}

func TestCurrencyJobAtomicApplyAndRefresh(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "currency-job")
	ctx := context.Background()
	category, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Job", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "currency-job-secret")
	amount, currency, date, rate := "1.00", "USD", "2026-01-01", "1"
	create := func(key string) models.JournalRecord {
		o, e := svc.JournalMutation(ctx, u.ID, key, []byte(key), models.JournalAction{Operation: "create", Input: models.JournalInput{CategoryID: &category.ID, OccurredOn: &date, Amount: &amount, Currency: &currency, ManualRate: &rate}})
		if e != nil {
			t.Fatal(e)
		}
		return *o.Record
	}
	first := create("job-record-1")
	prepare := func(record models.JournalRecord, target string, manual *string) (*models.ConversionSnapshot, error) {
		if manual == nil {
			return nil, nil
		}
		return &models.ConversionSnapshot{SourceCurrency: record.Currency, SourceAmount: record.Amount, SourcePrecision: 2, TargetCurrency: target, Rate: *manual, RequestedDate: record.Conversion.RequestedDate, EffectiveDate: record.Conversion.EffectiveDate, Source: "manual", ConvertedAmount: "100"}, nil
	}
	mutate := func(key string, a models.CurrencyJobAction) (models.CurrencyJob, error) {
		return r.CurrencyJobMutation(ctx, u.ID, key, []byte(key), a, prepare)
	}
	job, err := mutate("job-create", models.CurrencyJobAction{Operation: "create", Target: "JPY"})
	if err != nil {
		t.Fatal(err)
	}
	if job.MissingCount != 1 || job.ApprovalCount != 1 {
		t.Fatalf("preview %+v", job)
	}
	approved := true
	newRate := "100"
	job, err = mutate("job-resolve", models.CurrencyJobAction{Operation: "resolve", ID: job.ID, ETag: job.ETag, RecordID: first.ID, ManualRate: &newRate, Approve: &approved})
	if err != nil {
		t.Fatal(err)
	}
	if job.MissingCount != 0 || job.ApprovalCount != 0 || job.Expense != "100" {
		t.Fatalf("resolution %+v", job)
	}
	second := create("job-record-2")
	_, err = mutate("job-stale", models.CurrencyJobAction{Operation: "apply", ID: job.ID, ETag: job.ETag})
	if err == nil {
		t.Fatal("stale history applied")
	}
	job, err = mutate("job-refresh", models.CurrencyJobAction{Operation: "refresh", ID: job.ID, ETag: job.ETag})
	if err != nil {
		t.Fatal(err)
	}
	if job.MissingCount != 1 || !job.Rows[0].Approved {
		t.Fatalf("approvals not preserved %+v", job)
	}
	job, err = mutate("job-resolve-2", models.CurrencyJobAction{Operation: "resolve", ID: job.ID, ETag: job.ETag, RecordID: second.ID, ManualRate: &newRate, Approve: &approved})
	if err != nil {
		t.Fatal(err)
	}
	before, err := r.JournalDetail(ctx, u.ID, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	apply := models.CurrencyJobAction{Operation: "apply", ID: job.ID, ETag: job.ETag}
	applied, err := mutate("job-apply", apply)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := mutate("job-apply", apply)
	if err != nil || replay.Status != "applied" || applied.Status != "applied" {
		t.Fatalf("apply replay %+v %v", replay, err)
	}
	after, err := r.JournalDetail(ctx, u.ID, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Conversion.TargetCurrency != "JPY" || after.UpdatedAt != before.UpdatedAt || after.ETag == before.ETag {
		t.Fatalf("record changed incorrectly before=%+v after=%+v", before, after)
	}
	var snapshots int
	err = pool.QueryRow(ctx, `SELECT count(*) FROM record_conversion_snapshots WHERE record_id=$1`, first.ID).Scan(&snapshots)
	if err != nil || snapshots != 2 {
		t.Fatalf("snapshot history %d %v", snapshots, err)
	}
}

func TestImportPreviewPartialCommitAndRecovery(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "import")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Food", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "import-test-secret")
	date, amount, currency := "2026-01-01", "2.00", "USD"
	_, err = svc.JournalMutation(ctx, u.ID, "existing", []byte("existing"), models.JournalAction{Operation: "create", Input: models.JournalInput{CategoryID: &cat.ID, OccurredOn: &date, Amount: &amount, Currency: &currency}})
	if err != nil {
		t.Fatal(err)
	}
	table := portability.Table{Columns: []string{"type", "path", "amount", "currency", "date", "source", "account", "id"}, Rows: []portability.Row{{Number: 2, Values: []string{"expense", "food", "2.00", "USD", "2026-01-01", "", "", ""}}, {Number: 3, Values: []string{"expense", "new", "3.00", "USD", "2026-01-02", "foreign", "account", "one"}}, {Number: 4, Values: []string{"expense", "unused", "bad", "USD", "2026-01-03", "", "", ""}}, {Number: 5, Values: []string{"expense", "new", "3.00", "USD", "2026-01-02", "foreign", "account", "one"}}}}
	job, err := svc.ImportMutation(ctx, u.ID, "upload", []byte("upload"), models.ImportAction{Operation: "create", Format: "csv", Table: table})
	if err != nil {
		t.Fatal(err)
	}
	config := models.ImportConfig{Columns: map[string]string{"record_type": "type", "category_path": "path", "amount": "amount", "currency": "currency", "occurred_on": "date", "source": "source", "source_account": "account", "source_id": "id"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "food", TargetID: &cat.ID}, {RecordType: models.Expense, SourcePath: "new", CreatePath: []string{"Created"}}, {RecordType: models.Expense, SourcePath: "unused", CreatePath: []string{"MustNotExist"}}}, Decisions: map[string]string{"2": "skip"}}
	job, err = svc.ImportMutation(ctx, u.ID, "configure", []byte("configure"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &config})
	if err != nil {
		t.Fatal(err)
	}
	if job.CandidateCount != 1 || job.InvalidCount != 1 || job.KnownCount != 1 {
		t.Fatalf("preview %+v", job)
	}
	var count int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM categories WHERE user_id=$1`, u.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("preview created categories %d %v", count, err)
	}
	_, err = svc.ImportMutation(ctx, u.ID, "no-partial", []byte("no-partial"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag})
	if err == nil {
		t.Fatal("invalid rows imported without confirmation")
	}
	changedDate := "2026-05-01"
	_, err = svc.JournalMutation(ctx, u.ID, "external-change", []byte("external"), models.JournalAction{Operation: "create", Input: models.JournalInput{CategoryID: &cat.ID, OccurredOn: &changedDate, Amount: &amount, Currency: &currency}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.ImportMutation(ctx, u.ID, "stale-commit", []byte("stale"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag, ConfirmPartial: true})
	if err == nil {
		t.Fatal("stale preview committed")
	}
	job, err = svc.ImportMutation(ctx, u.ID, "refresh-config", []byte("refresh-config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &config})
	if err != nil || job.Stale {
		t.Fatalf("refresh %+v %v", job, err)
	}
	action := models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag, ConfirmPartial: true}
	result, err := svc.ImportMutation(ctx, u.ID, "commit", []byte("commit"), action)
	if err != nil {
		t.Fatal(err)
	}
	if result.Result == nil || result.Result.Added != 1 || result.Result.Skipped != 2 || result.Result.Rejected != 1 {
		t.Fatalf("result %+v", result.Result)
	}
	replay, err := svc.ImportMutation(ctx, u.ID, "commit", []byte("commit"), action)
	if err != nil || replay.Result.Added != 1 {
		t.Fatalf("replay %+v %v", replay.Result, err)
	}
	status, err := svc.ImportByKey(ctx, u.ID, "upload")
	if err != nil || status.Status != "committed" {
		t.Fatalf("status %+v %v", status, err)
	}
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM categories WHERE user_id=$1 AND name='MustNotExist'`, u.ID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("rejected category exists %d %v", count, err)
	}
}

func TestImportTenThousandRows(t *testing.T) {
	if testing.Short() {
		t.Skip("load check")
	}
	r, _ := integrationRepository(t)
	u := createIntegrationUser(t, r, "import-load")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Load", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "load-test-secret")
	table := portability.Table{Columns: []string{"type", "path", "amount", "currency", "date"}}
	for i := 0; i < 10000; i++ {
		table.Rows = append(table.Rows, portability.Row{Number: i + 2, Values: []string{"expense", "load", fmt.Sprintf("%d.00", i+1), "USD", "2026-01-01"}})
	}
	job, err := svc.ImportMutation(ctx, u.ID, "load-upload", []byte("load"), models.ImportAction{Operation: "create", Format: "csv", Table: table})
	if err != nil {
		t.Fatal(err)
	}
	cfg := models.ImportConfig{Columns: map[string]string{"record_type": "type", "category_path": "path", "amount": "amount", "currency": "currency", "occurred_on": "date"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "load", TargetID: &cat.ID}}}
	job, err = svc.ImportMutation(ctx, u.ID, "load-config", []byte("config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	if job.ValidCount != 10000 {
		t.Fatalf("valid rows %d", job.ValidCount)
	}
	job, err = svc.ImportMutation(ctx, u.ID, "load-commit", []byte("commit"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag})
	if err != nil {
		t.Fatal(err)
	}
	if job.Result.Added != 10000 {
		t.Fatalf("added %d", job.Result.Added)
	}
}

func TestPortableImportRoundTripsAllFormats(t *testing.T) {
	r, pool := integrationRepository(t)
	ctx := context.Background()
	for _, format := range []portability.Format{portability.CSV, portability.TSV, portability.XLSX} {
		t.Run(string(format), func(t *testing.T) {
			u := createIntegrationUser(t, r, "portable-"+string(format))
			cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Food", RecordType: models.Expense})
			if err != nil {
				t.Fatal(err)
			}
			snapshot := models.ConversionSnapshot{SourceCurrency: "USD", SourceAmount: "1.00", SourcePrecision: 2, TargetCurrency: "USD", Rate: "1", RequestedDate: "2026-01-01", EffectiveDate: "2026-01-01", Source: "identity", ConvertedAmount: "1.00"}
			raw, err := json.Marshal(snapshot)
			if err != nil {
				t.Fatal(err)
			}
			input := []portability.Record{{Source: "installation-a", SourceAccount: "account-a", SourceID: "9007199254740993", RecordType: "expense", CategoryPath: []string{"Food"}, Amount: "1.00", Currency: "USD", OccurredOn: "2026-02-01", Description: "Lunch", Conversion: raw}}
			var file bytes.Buffer
			if err = portability.Write(ctx, format, &file, input); err != nil {
				t.Fatal(err)
			}
			table, err := portability.Read(ctx, format, bytes.NewReader(file.Bytes()), portability.Options{})
			if err != nil {
				t.Fatal(err)
			}
			cfg := models.ImportConfig{Columns: map[string]string{}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: `["Food"]`, TargetID: &cat.ID}}}
			for _, field := range []string{"record_type", "category_path", "amount", "currency", "occurred_on", "description", "source", "source_account", "source_id", "conversion"} {
				cfg.Columns[field] = field
			}
			svc := services.New(r, "portable-import-secret")
			job, err := svc.ImportMutation(ctx, u.ID, "upload-"+string(format), []byte("upload"), models.ImportAction{Operation: "create", Format: string(format), Table: table})
			if err != nil {
				t.Fatal(err)
			}
			job, err = svc.ImportMutation(ctx, u.ID, "config-"+string(format), []byte("config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
			if err != nil || job.ValidCount != 1 {
				t.Fatalf("preview %+v %v", job, err)
			}
			job, err = svc.ImportMutation(ctx, u.ID, "commit-"+string(format), []byte("commit"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag})
			if err != nil || job.Result.Added != 1 {
				t.Fatalf("commit %+v %v", job, err)
			}
			var count int
			err = pool.QueryRow(ctx, `SELECT count(*) FROM record_provenance WHERE user_id=$1 AND source='installation-a' AND source_account='account-a' AND source_id='9007199254740993'`, u.ID).Scan(&count)
			if err != nil || count != 1 {
				t.Fatalf("source identity count %d %v", count, err)
			}
			var requested string
			err = pool.QueryRow(ctx, `SELECT s.requested_date::text FROM record_conversion_snapshots s JOIN records r ON r.id=s.record_id WHERE r.user_id=$1`, u.ID).Scan(&requested)
			if err != nil || requested != "2026-01-01" {
				t.Fatalf("retained rate date %s %v", requested, err)
			}
		})
	}
}

func TestImportReceiptFailureRollsBackRecordsAndCategories(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "import-rollback")
	ctx := context.Background()
	svc := services.New(r, "import-rollback-secret")
	table := portability.Table{Columns: []string{"type", "path", "amount", "currency", "date"}, Rows: []portability.Row{{Number: 2, Values: []string{"expense", "new", "1.00", "USD", "2026-01-01"}}}}
	job, err := svc.ImportMutation(ctx, u.ID, "rollback-upload", []byte("upload"), models.ImportAction{Operation: "create", Format: "csv", Table: table})
	if err != nil {
		t.Fatal(err)
	}
	cfg := models.ImportConfig{Columns: map[string]string{"record_type": "type", "category_path": "path", "amount": "amount", "currency": "currency", "occurred_on": "date"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "new", CreatePath: []string{"Transient"}}}}
	job, err = svc.ImportMutation(ctx, u.ID, "rollback-config", []byte("config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	_, err = pool.Exec(ctx, `CREATE FUNCTION reject_import_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.key='import-receipt-failure' THEN RAISE EXCEPTION 'receipt failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_import_receipt BEFORE INSERT ON idempotency_results FOR EACH ROW EXECUTE FUNCTION reject_import_receipt()`)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS reject_import_receipt ON idempotency_results; DROP FUNCTION IF EXISTS reject_import_receipt()`)
	})
	_, err = svc.ImportMutation(ctx, u.ID, "import-receipt-failure", []byte("commit"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag})
	if err == nil {
		t.Fatal("expected receipt failure")
	}
	var categories, records int
	err = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM categories WHERE user_id=$1),(SELECT count(*) FROM records WHERE user_id=$1)`, u.ID).Scan(&categories, &records)
	if err != nil || categories != 0 || records != 0 {
		t.Fatalf("rollback categories=%d records=%d err=%v", categories, records, err)
	}
	status, err := svc.ImportJob(ctx, u.ID, job.ID)
	if err != nil || status.Status != "draft" {
		t.Fatalf("status after rollback %+v %v", status, err)
	}
}
