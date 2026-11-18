package repositories

import (
	"context"
	"encoding/json"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
	"github.com/kristallzero/openbudget/backend/internal/services"
	"testing"
)

func TestManualCurrencyProposalRequiresApproval(t *testing.T) {
	r, _ := integrationRepository(t)
	u := createIntegrationUser(t, r, "manual-approval")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Review", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "review-secret")
	date, amount, currency := "2026-01-01", "1.00", "USD"
	record, err := svc.JournalMutation(ctx, u.ID, "create", []byte("create"), models.JournalAction{Operation: "create", Input: models.JournalInput{CategoryID: &cat.ID, OccurredOn: &date, Amount: &amount, Currency: &currency}})
	if err != nil {
		t.Fatal(err)
	}
	prepare := func(v models.JournalRecord, target string, manual *string) (*models.ConversionSnapshot, error) {
		rate, source := "100", "frankfurter"
		if manual != nil {
			rate = *manual
			source = "manual"
		}
		return &models.ConversionSnapshot{SourceCurrency: v.Currency, SourceAmount: v.Amount, SourcePrecision: 2, TargetCurrency: target, Rate: rate, RequestedDate: v.Conversion.RequestedDate, EffectiveDate: v.Conversion.EffectiveDate, Source: source, ConvertedAmount: "100"}, nil
	}
	mutate := func(key string, a models.CurrencyJobAction) (models.CurrencyJob, error) {
		return r.CurrencyJobMutation(ctx, u.ID, key, []byte(key), a, prepare)
	}
	job, err := mutate("job", models.CurrencyJobAction{Operation: "create", Target: "JPY"})
	if err != nil {
		t.Fatal(err)
	}
	if job.ApprovalCount != 0 {
		t.Fatal("automatic proposal unexpectedly requires approval")
	}
	manual := "100"
	job, err = mutate("manual", models.CurrencyJobAction{Operation: "resolve", ID: job.ID, ETag: job.ETag, RecordID: record.Record.ID, ManualRate: &manual})
	if err != nil {
		t.Fatal(err)
	}
	if job.ApprovalCount != 1 || !job.Rows[0].ManualApprovalRequired || job.Rows[0].Approved {
		t.Fatalf("manual proposal %+v", job)
	}
	if _, err = mutate("apply-unapproved", models.CurrencyJobAction{Operation: "apply", ID: job.ID, ETag: job.ETag}); err == nil {
		t.Fatal("unapproved manual proposal applied")
	}
	approved := true
	job, err = mutate("combined", models.CurrencyJobAction{Operation: "resolve", ID: job.ID, ETag: job.ETag, RecordID: record.Record.ID, ManualRate: &manual, Approve: &approved})
	if err != nil || job.ApprovalCount != 0 {
		t.Fatalf("combined approval %+v %v", job, err)
	}
	if _, err = mutate("apply-approved", models.CurrencyJobAction{Operation: "apply", ID: job.ID, ETag: job.ETag}); err != nil {
		t.Fatal(err)
	}
}
func TestImportRejectsConflictingProposedPathsBeforePartialCommit(t *testing.T) {
	r, pool := integrationRepository(t)
	u := createIntegrationUser(t, r, "path-conflict")
	ctx := context.Background()
	svc := services.New(r, "review-secret")
	table := portability.Table{Columns: []string{"type", "path", "amount", "currency", "date"}, Rows: []portability.Row{{Number: 2, Values: []string{"expense", "first", "1.00", "USD", "2026-01-01"}}, {Number: 3, Values: []string{"expense", "second", "2.00", "USD", "2026-01-01"}}}}
	job, err := svc.ImportMutation(ctx, u.ID, "upload", []byte("upload"), models.ImportAction{Operation: "create", Format: "csv", Table: table})
	if err != nil {
		t.Fatal(err)
	}
	cfg := models.ImportConfig{Columns: map[string]string{"record_type": "type", "category_path": "path", "amount": "amount", "currency": "currency", "occurred_on": "date"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "first", CreatePath: []string{"A", "Food"}}, {RecordType: models.Expense, SourcePath: "second", CreatePath: []string{"B", "Food"}}}}
	job, err = svc.ImportMutation(ctx, u.ID, "config", []byte("config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	if job.ValidCount != 1 || job.InvalidCount != 1 || job.Rows[1].Status != "invalid" {
		t.Fatalf("preview %+v", job)
	}
	job, err = svc.ImportMutation(ctx, u.ID, "commit", []byte("commit"), models.ImportAction{Operation: "commit", ID: job.ID, ETag: job.ETag, ConfirmPartial: true})
	if err != nil {
		t.Fatal(err)
	}
	if job.Result.Added != 1 || job.Result.Rejected != 1 {
		t.Fatalf("result %+v", job.Result)
	}
	var bCount int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM categories WHERE user_id=$1 AND name='B'`, u.ID).Scan(&bCount); err != nil || bCount != 0 {
		t.Fatalf("rejected path created B: %d %v", bCount, err)
	}
}
func TestImportRejectsInvalidSameCurrencySnapshot(t *testing.T) {
	r, _ := integrationRepository(t)
	u := createIntegrationUser(t, r, "identity-rate")
	ctx := context.Background()
	cat, err := r.CreateCategory(ctx, u.ID, models.CategoryRequest{Name: "Identity", RecordType: models.Expense})
	if err != nil {
		t.Fatal(err)
	}
	svc := services.New(r, "review-secret")
	snapshot := models.ConversionSnapshot{SourceCurrency: "USD", SourceAmount: "1.00", SourcePrecision: 2, TargetCurrency: "USD", Rate: "2", RequestedDate: "2026-01-01", EffectiveDate: "2026-01-01", Source: "identity", ConvertedAmount: "2.00"}
	raw, _ := json.Marshal(snapshot)
	table := portability.Table{Columns: []string{"type", "path", "amount", "currency", "date", "conversion"}, Rows: []portability.Row{{Number: 2, Values: []string{"expense", "food", "1.00", "USD", "2026-01-01", string(raw)}}}}
	job, err := svc.ImportMutation(ctx, u.ID, "upload", []byte("upload"), models.ImportAction{Operation: "create", Format: "csv", Table: table})
	if err != nil {
		t.Fatal(err)
	}
	cfg := models.ImportConfig{Columns: map[string]string{"record_type": "type", "category_path": "path", "amount": "amount", "currency": "currency", "occurred_on": "date", "conversion": "conversion"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "food", TargetID: &cat.ID}}}
	job, err = svc.ImportMutation(ctx, u.ID, "config", []byte("config"), models.ImportAction{Operation: "configure", ID: job.ID, ETag: job.ETag, Configuration: &cfg})
	if err != nil {
		t.Fatal(err)
	}
	if job.InvalidCount != 1 || job.Rows[0].Status != "invalid" {
		t.Fatalf("invalid rate accepted %+v", job)
	}
}
