package repositories

import (
	"context"
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
	"github.com/kristallzero/openbudget/backend/internal/services"
)

func TestImportCandidatePathsFollowDatabaseCaseFolding(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "import-casefold")
	ctx := context.Background()
	svc := services.New(r, "casefold-test-secret")
	table := portability.Table{Columns: []string{"type", "path", "amount", "currency", "date"}, Rows: []portability.Row{{Number: 2, Values: []string{"expense", "upper", "1.00", "USD", "2026-01-01"}}, {Number: 3, Values: []string{"expense", "lower", "1.00", "USD", "2026-01-01"}}}}
	job, err := svc.ImportMutation(ctx, u.ID, "upload", []byte("upload"), models.ImportAction{Operation: "create", Format: "csv", Table: table})
	if err != nil {
		t.Fatal(err)
	}
	cfg := models.ImportConfig{Columns: map[string]string{"record_type": "type", "category_path": "path", "amount": "amount", "currency": "currency", "occurred_on": "date"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "upper", CreatePath: []string{"Food"}}, {RecordType: models.Expense, SourcePath: "lower", CreatePath: []string{"food"}}}, Decisions: map[string]string{}}
	job, err = svc.ImportMutation(ctx, u.ID, "config", []byte("config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	if job.CandidateCount != 1 || job.Rows[1].Status != "candidate" {
		t.Fatalf("case-folded duplicate not identified: %+v", job.Rows)
	}
	_, err = svc.ImportMutation(ctx, u.ID, "undecided", []byte("undecided"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag})
	if err == nil {
		t.Fatal("unresolved duplicate was committed")
	}
	cfg.Decisions["3"] = "skip"
	job, err = svc.ImportMutation(ctx, u.ID, "decide", []byte("decide"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	job, err = svc.ImportMutation(ctx, u.ID, "commit", []byte("commit"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag})
	if err != nil {
		t.Fatal(err)
	}
	if job.Result.Added != 1 || job.Result.Skipped != 1 {
		t.Fatalf("result %+v", job.Result)
	}
	var count int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM categories WHERE user_id=$1`, u.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("categories=%d err=%v", count, err)
	}
}
