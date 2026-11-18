package repositories

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/models"
)

func TestDesktopSyncAssignsCursorsInCommitOrder(t *testing.T) {
	repo, pool := integrationRepository(t)
	user := createIntegrationUser(t, repo, "sync-order")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	create := func(name string) models.Category {
		t.Helper()
		category, err := repo.CreateCategory(ctx, user.ID, models.CategoryRequest{Name: name, RecordType: models.Expense})
		if err != nil {
			t.Fatal(err)
		}
		return category
	}
	first := create("First")
	second := create("Second")
	read := func(after *int64) (models.DesktopSyncPage, int64) {
		t.Helper()
		page, err := repo.DesktopSyncChanges(ctx, user.ID, after, 10)
		if err != nil {
			t.Fatal(err)
		}
		cursor, err := strconv.ParseInt(page.Cursor, 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		return page, cursor
	}
	_, baseline := read(nil)

	delayed, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer delayed.Rollback(ctx)
	if _, err := delayed.Exec(ctx, `UPDATE categories SET name=$2 WHERE id=$1`, first.ID, "First delayed"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE categories SET name=$2 WHERE id=$1`, second.ID, "Second committed"); err != nil {
		t.Fatal(err)
	}
	interim, next := read(&baseline)
	if len(interim.Changes) != 1 || interim.Changes[0].ID != second.ID || next <= baseline {
		t.Fatalf("expected only the committed change: %+v", interim)
	}
	if err := delayed.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	final, cursor := read(&next)
	if len(final.Changes) != 1 || final.Changes[0].ID != first.ID || cursor <= next {
		t.Fatalf("delayed commit was skipped: %+v", final)
	}
}
