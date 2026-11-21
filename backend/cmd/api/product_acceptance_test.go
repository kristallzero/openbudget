package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/kristallzero/openbudget/backend/internal/config"
	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"github.com/kristallzero/openbudget/backend/internal/handlers"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
	"github.com/kristallzero/openbudget/backend/internal/repositories"
	"github.com/kristallzero/openbudget/backend/internal/services"
)

type productHTTP struct {
	t        *testing.T
	router   http.Handler
	token    string
	sequence int
}

func newProductHTTP(t *testing.T) *productHTTP {
	return newProductHTTPWithExchange(t, exchange.New("https://api.frankfurter.dev", nil))
}

func newProductHTTPWithExchange(t *testing.T, rates *exchange.Client) *productHTTP {
	t.Helper()
	url := os.Getenv("TEST_HTTP_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_HTTP_DATABASE_URL is not set (use an isolated database)")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	if err = pool.Ping(context.Background()); err != nil {
		pool.Close()
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	repo := repositories.New(pool)
	svc := services.NewWithExchange(repo, "http-acceptance-synthetic-secret-at-least-32-characters", rates)
	api := handlers.NewAPI(svc, false, "lax", slog.New(slog.NewTextHandler(io.Discard, nil)))
	api.ImportMaxBytes = config.MaxImportBytes
	api.ImportMaxRows = config.MaxImportRows
	router, err := newRouter(config.Config{Environment: "test", WebOrigin: "http://localhost:5173", ImportMaxBytes: config.MaxImportBytes}, handlers.NewHealthHandler(services.NewHealthService(repo)), api)
	if err != nil {
		t.Fatal(err)
	}
	h := &productHTTP{t: t, router: router}
	email := fmt.Sprintf("http-acceptance-%d@example.test", time.Now().UnixNano())
	response := h.request("POST", "/api/v1/auth/register", map[string]any{"email": email, "password": "Acceptance2026", "timezone": "Europe/Istanbul"}, nil, 201)
	var userID int64
	if err = pool.QueryRow(context.Background(), `SELECT id FROM users WHERE email=$1`, email).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, userID) })
	var tokens struct {
		Access string `json:"access_token"`
	}
	decodeHTTP(t, response, &tokens)
	h.token = tokens.Access
	return h
}

func (h *productHTTP) request(method, path string, body any, headers map[string]string, status int) *httptest.ResponseRecorder {
	h.t.Helper()
	var raw []byte
	if data, ok := body.([]byte); ok {
		raw = data
	} else if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			h.t.Fatal(err)
		}
	}
	request := httptest.NewRequest(method, path, bytes.NewReader(raw))
	request.Header.Set("Content-Type", "application/json")
	if h.token != "" {
		request.Header.Set("Authorization", "Bearer "+h.token)
	}
	if method == "POST" || method == "PATCH" || method == "DELETE" {
		h.sequence++
		request.Header.Set("Idempotency-Key", fmt.Sprintf("http-request-%d", h.sequence))
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	response := httptest.NewRecorder()
	h.router.ServeHTTP(response, request)
	if response.Code != status {
		h.t.Fatalf("%s %s status %d want %d: %s", method, path, response.Code, status, response.Body.String())
	}
	return response
}
func decodeHTTP(t *testing.T, response *httptest.ResponseRecorder, value any) {
	t.Helper()
	if err := json.Unmarshal(response.Body.Bytes(), value); err != nil {
		t.Fatalf("decode response: %v (%s)", err, response.Body.String())
	}
}

func TestProductHTTPConditionalAccountRead(t *testing.T) {
	const path = "/api/v1/account"
	h := newProductHTTP(t)
	first := h.request("GET", path, nil, nil, 200)
	tag := first.Header().Get("ETag")
	if tag == "" {
		t.Fatal("account response has no ETag")
	}
	for _, tc := range []struct {
		name   string
		values []string
	}{
		{"exact", []string{tag}},
		{"weak list", []string{`"other,tag", W/` + tag}},
		{"multiple fields", []string{`"other"`, tag}},
		{"wildcard", []string{"*"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.Header.Set("Authorization", "Bearer "+h.token)
			for _, value := range tc.values {
				req.Header.Add("If-None-Match", value)
			}
			got := httptest.NewRecorder()
			h.router.ServeHTTP(got, req)
			if got.Code != http.StatusNotModified || got.Body.Len() != 0 || got.Header().Get("ETag") != tag {
				t.Fatalf("conditional response: status=%d headers=%v body=%q", got.Code, got.Header(), got.Body)
			}
			for _, header := range []string{"Cache-Control", "Vary"} {
				if got.Header().Get(header) != first.Header().Get(header) || got.Header().Get(header) == "" {
					t.Errorf("conditional response %s = %q; want %q", header, got.Header().Get(header), first.Header().Get(header))
				}
			}
		})
	}

	conditional := map[string]string{"If-None-Match": tag}
	other := newProductHTTP(t)
	otherAccount := other.request("GET", path, nil, conditional, 200)
	if otherAccount.Header().Get("ETag") == tag {
		t.Fatal("different accounts share an ETag")
	}
	change := map[string]any{"preferences": map[string]any{"theme": "dark"}}
	other.request("PATCH", path, change, map[string]string{"If-Match": tag}, 412)
	h.request("GET", path, nil, map[string]string{"Authorization": "", "If-None-Match": "*"}, 401)

	// A draft opened before the validator format changed can still be saved.
	h.request("PATCH", path, map[string]any{"preferences": map[string]any{"theme": "system"}}, map[string]string{"If-Match": `"account-1"`}, 200)
	updated := h.request("PATCH", path, change, map[string]string{"If-Match": tag}, 200)
	fresh := h.request("GET", path, nil, conditional, 200)
	var account models.User
	decodeHTTP(t, fresh, &account)
	if account.Preferences.Theme != "dark" || fresh.Header().Get("ETag") == tag || fresh.Header().Get("ETag") != updated.Header().Get("ETag") {
		t.Fatalf("GET after PATCH did not return the changed account: ETag=%q body=%s", fresh.Header().Get("ETag"), fresh.Body)
	}
	h.request("GET", path, nil, map[string]string{"If-None-Match": fresh.Header().Get("ETag")}, 304)
}

func TestProductHTTPExactMoneyConcurrencyAndReporting(t *testing.T) {
	h := newProductHTTP(t)
	h.request("GET", "/health/live", nil, nil, 200)
	h.request("GET", "/health/ready", nil, nil, 200)
	account := h.request("GET", "/api/v1/account", nil, nil, 200)
	h.request("PATCH", "/api/v1/account", map[string]any{"preferences": map[string]any{"language": "ru", "theme": "dark"}}, map[string]string{"If-Match": account.Header().Get("ETag")}, 200)
	h.request("PATCH", "/api/v1/account", map[string]any{"email": "changed@example.test"}, map[string]string{"If-Match": account.Header().Get("ETag")}, 412)
	categoryResponse := h.request("POST", "/api/v1/categories", map[string]any{"name": "Food", "record_type": "expense"}, nil, 201)
	var category models.Category
	decodeHTTP(t, categoryResponse, &category)
	categoryPath := "/api/v1/categories/" + strconv.FormatInt(category.ID, 10)
	h.request("GET", categoryPath, nil, nil, 200)
	h.request("PATCH", categoryPath, map[string]any{"name": "Groceries"}, map[string]string{"If-Match": category.ETag}, 200)
	create := map[string]any{"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "0.01", "currency": "EUR", "manual_rate": "0.5"}
	response := h.request("POST", "/api/v1/records", create, map[string]string{"Idempotency-Key": "exact-record-create"}, 201)
	var record models.JournalRecord
	decodeHTTP(t, response, &record)
	if record.Amount != "0.01" || record.Conversion.ConvertedAmount != "0.00" {
		t.Fatalf("per-operation half-even lost: %+v", record)
	}
	replay := h.request("POST", "/api/v1/records", create, map[string]string{"Idempotency-Key": "exact-record-create"}, 201)
	var repeated models.JournalRecord
	decodeHTTP(t, replay, &repeated)
	if repeated.ID != record.ID {
		t.Fatal("retry duplicated transaction")
	}
	path := "/api/v1/records/" + strconv.FormatInt(record.ID, 10)
	h.request("GET", path, nil, nil, 200)
	response = h.request("PATCH", path, map[string]any{"amount": "0.03"}, map[string]string{"If-Match": record.ETag}, 200)
	var edited models.JournalRecord
	decodeHTTP(t, response, &edited)
	if edited.Conversion.Rate != "0.5" || edited.Conversion.ConvertedAmount != "0.02" || edited.Conversion.SourceAmount != "0.03" {
		t.Fatalf("retained rate edit: %+v", edited)
	}
	h.request("PATCH", path, map[string]any{"amount": "1.00"}, map[string]string{"If-Match": record.ETag}, 412)
	response = h.request("PATCH", path, map[string]any{"amount": "0.03"}, map[string]string{"If-Match": edited.ETag}, 200)
	var unchanged models.JournalRecord
	decodeHTTP(t, response, &unchanged)
	if !unchanged.UpdatedAt.Equal(edited.UpdatedAt) {
		t.Fatal("no-op changed modification time")
	}
	var page models.JournalPage
	decodeHTTP(t, h.request("GET", "/api/v1/records?record_type=all&amount_min=0.02&amount_max=0.02", nil, nil, 200), &page)
	if len(page.Items) != 1 {
		t.Fatal("main-currency amount bounds excluded exact equivalent")
	}
	var report models.Report
	decodeHTTP(t, h.request("GET", "/api/v1/analytics/overview?period=all&interval=year", nil, nil, 200), &report)
	if report.DateFrom != nil || report.DateTo != nil || report.Summary.Expense != "0.02" || len(report.Originals) != 1 || report.Originals[0].Expense != "0.03" {
		t.Fatalf("all-time report: %+v", report)
	}
	for _, interval := range []string{"day", "week", "fortnight", "month", "quarter", "year"} {
		h.request("GET", "/api/v1/analytics/overview?period=custom&date_from=2100-01-01&date_to=2100-01-02&interval="+interval, nil, nil, 200)
	}
	h.request("GET", "/api/v1/analytics/category-breakdown?record_type=expense", nil, nil, 200)
	h.request("GET", "/api/v1/analytics/timeseries?interval=month", nil, nil, 200)
	for _, format := range []portability.Format{portability.CSV, portability.TSV, portability.XLSX} {
		exported := h.request("GET", "/api/v1/exports?format="+string(format)+"&scope=all", nil, nil, 200)
		table, err := portability.Read(context.Background(), format, bytes.NewReader(exported.Body.Bytes()), portability.Options{})
		if err != nil {
			t.Fatal(err)
		}
		rows, err := portability.DecodePortable(table)
		if err != nil || len(rows) != 1 || rows[0].Amount != "0.03" || rows[0].CategoryPath[0] != "Groceries" {
			t.Fatalf("export: %+v %v", rows, err)
		}
	}
	response = h.request("POST", path+"/move", map[string]any{"occurred_on": "2100-02-01", "order_revision": page.OrderRevision}, map[string]string{"If-Match": edited.ETag}, 200)
	var moved models.JournalOutcome
	decodeHTTP(t, response, &moved)
	if moved.Record.Conversion.Rate != "0.5" {
		t.Fatal("date move replaced stored rate")
	}
	h.request("DELETE", path, nil, map[string]string{"If-Match": moved.Record.ETag}, 204)
	var preview models.CategoryDeletionPreview
	decodeHTTP(t, h.request("GET", categoryPath+"/deletion-preview", nil, nil, 200), &preview)
	currentCategory := h.request("GET", categoryPath, nil, nil, 200)
	h.request("DELETE", categoryPath+fmt.Sprintf("?expected_category_count=%d&expected_record_count=%d&expected_snapshot=%s", preview.CategoryCount, preview.RecordCount, preview.Snapshot), nil, map[string]string{"If-Match": currentCategory.Header().Get("ETag")}, 204)
}

func TestProductHTTPCurrencyHistoryApprovalAndReplay(t *testing.T) {
	h := newProductHTTP(t)
	var category models.Category
	decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{"name": "History", "record_type": "expense"}, nil, 201), &category)
	var record models.JournalRecord
	decodeHTTP(t, h.request("POST", "/api/v1/records", map[string]any{"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1.01", "currency": "USD"}, nil, 201), &record)
	var job models.CurrencyJob
	decodeHTTP(t, h.request("POST", "/api/v1/currency-jobs", map[string]any{"target_currency": "JPY"}, map[string]string{"Idempotency-Key": "history-start"}, 201), &job)
	if job.MissingCount != 1 || job.Status != "preparing" {
		t.Fatalf("missing rate not explicit: %+v", job)
	}
	path := "/api/v1/currency-jobs/" + job.ID
	h.request("GET", path, nil, nil, 200)
	h.request("GET", "/api/v1/currency-jobs/status?key=history-start", nil, nil, 200)
	h.request("POST", path+"/apply", nil, map[string]string{"If-Match": job.ETag}, 400)
	decodeHTTP(t, h.request("PATCH", path+"/records/"+strconv.FormatInt(record.ID, 10), map[string]any{"manual_rate": "1.5", "approved": true}, map[string]string{"If-Match": job.ETag}, 200), &job)
	if job.MissingCount != 0 || job.ApprovalCount != 0 || job.Expense != "2" {
		t.Fatalf("manual approval preview: %+v", job)
	}
	headers := map[string]string{"If-Match": job.ETag, "Idempotency-Key": "history-apply"}
	var applied models.CurrencyJob
	decodeHTTP(t, h.request("POST", path+"/apply", nil, headers, 200), &applied)
	if applied.Status != "applied" {
		t.Fatalf("history not applied: %+v", applied)
	}
	h.request("POST", path+"/apply", nil, headers, 200)
	var account models.User
	decodeHTTP(t, h.request("GET", "/api/v1/account", nil, nil, 200), &account)
	if account.Preferences.MainCurrency != "JPY" {
		t.Fatal("main currency not updated atomically")
	}
	var updated models.JournalRecord
	decodeHTTP(t, h.request("GET", "/api/v1/records/"+strconv.FormatInt(record.ID, 10), nil, nil, 200), &updated)
	if !updated.UpdatedAt.Equal(record.UpdatedAt) || updated.Conversion.ConvertedAmount != "2" || updated.Amount != "1.01" {
		t.Fatalf("history changed content metadata: %+v", updated)
	}
	// A second preview can be explicitly cancelled without changing history.
	decodeHTTP(t, h.request("POST", "/api/v1/currency-jobs", map[string]any{"target_currency": "EUR"}, nil, 201), &job)
	decodeHTTP(t, h.request("POST", "/api/v1/currency-jobs/"+job.ID+"/cancel", nil, map[string]string{"If-Match": job.ETag}, 200), &job)
	if job.Status != "cancelled" {
		t.Fatalf("cancelled preview: %+v", job)
	}
}

func TestProductHTTPImport120RequiresExplicitDuplicateAndPartialDecisions(t *testing.T) {
	fixture, err := os.ReadFile("../../../scripts/fixtures/import-120.csv")
	if err != nil {
		t.Fatal(err)
	}
	for _, decision := range []string{"skip", "add"} {
		t.Run(decision, func(t *testing.T) {
			h := newProductHTTP(t)
			var category models.Category
			decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{"name": "Food", "record_type": "expense"}, nil, 201), &category)
			cfg := models.ImportConfig{Columns: map[string]string{"source": "source", "source_account": "source_account", "source_id": "source_id", "record_type": "record_type", "category_path": "category", "amount": "amount", "currency": "currency", "occurred_on": "occurred_on", "description": "description"}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: "Food", TargetID: &category.ID}}, Decisions: map[string]string{}}
			// Seed a reliable ID via the real import endpoint, never a test-only bypass.
			lines := strings.Split(string(fixture), "\n")
			seed := []byte(lines[0] + "\n" + lines[1] + "\n")
			var job models.ImportJob
			decodeHTTP(t, h.request("POST", "/api/v1/imports?format=csv", seed, nil, 201), &job)
			path := "/api/v1/imports/" + job.ID
			decodeHTTP(t, h.request("PATCH", path, cfg, map[string]string{"If-Match": job.ETag}, 200), &job)
			decodeHTTP(t, h.request("POST", path+"/commit", map[string]bool{"confirm_partial": false}, map[string]string{"If-Match": job.ETag}, 200), &job)
			if job.Result == nil || job.Result.Added != 1 {
				t.Fatalf("seed import: %+v", job)
			}
			h.request("POST", "/api/v1/records", map[string]any{"category_id": category.ID, "occurred_on": "2026-11-15", "amount": "12.34", "currency": "USD", "description": "Candidate"}, nil, 201)
			decodeHTTP(t, h.request("POST", "/api/v1/imports?format=csv", fixture, map[string]string{"Idempotency-Key": "fixture-upload"}, 201), &job)
			path = "/api/v1/imports/" + job.ID
			decodeHTTP(t, h.request("PATCH", path, cfg, map[string]string{"If-Match": job.ETag}, 200), &job)
			if len(job.Rows) != 120 || job.KnownCount != 1 || job.CandidateCount != 1 || job.InvalidCount != 3 {
				t.Fatalf("120-row classification: rows=%d known=%d candidate=%d invalid=%d", len(job.Rows), job.KnownCount, job.CandidateCount, job.InvalidCount)
			}
			h.request("POST", path+"/commit", map[string]bool{"confirm_partial": false}, map[string]string{"If-Match": job.ETag}, 400)
			h.request("POST", path+"/commit", map[string]bool{"confirm_partial": true}, map[string]string{"If-Match": job.ETag}, 400)
			var page models.JournalPage
			decodeHTTP(t, h.request("GET", "/api/v1/records", nil, nil, 200), &page)
			if len(page.Items) != 2 {
				t.Fatal("preview or rejected commit mutated history")
			}
			for _, row := range job.Rows {
				if row.Status == "candidate" {
					cfg.Decisions[strconv.Itoa(row.Number)] = decision
				}
			}
			decodeHTTP(t, h.request("PATCH", path, cfg, map[string]string{"If-Match": job.ETag}, 200), &job)
			headers := map[string]string{"If-Match": job.ETag, "Idempotency-Key": "fixture-commit"}
			decodeHTTP(t, h.request("POST", path+"/commit", map[string]bool{"confirm_partial": true}, headers, 200), &job)
			wantAdded, wantSkipped := 115, 2
			if decision == "add" {
				wantAdded, wantSkipped = 116, 1
			}
			if job.Result == nil || job.Result.Added != wantAdded || job.Result.Skipped != wantSkipped || job.Result.Rejected != 3 {
				t.Fatalf("partial result: %+v", job.Result)
			}
			if len(job.Rows) != 120 || job.InvalidCount != 3 {
				t.Fatal("commit discarded its reviewed validation report")
			}
			h.request("POST", path+"/commit", map[string]bool{"confirm_partial": true}, headers, 200)
			var recovered models.ImportJob
			decodeHTTP(t, h.request("GET", "/api/v1/imports/status?key=fixture-upload", nil, nil, 200), &recovered)
			if len(recovered.Rows) != 120 || recovered.InvalidCount != 3 {
				t.Fatal("status recovery lost validation report")
			}
			invalid := 0
			for _, row := range recovered.Rows {
				if row.Status == "invalid" {
					invalid++
					if row.Message == "" {
						t.Fatal("rejected row lost reason")
					}
				}
			}
			if invalid != 3 {
				t.Fatal("recovered report reclassified committed rows")
			}
			h.request("GET", path, nil, nil, 200)
			decodeHTTP(t, h.request("GET", "/api/v1/records?limit=1000", nil, nil, 200), &page)
			if len(page.Items) != wantAdded+2 {
				t.Fatal("replayed commit duplicated history")
			}
		})
	}
}

func TestProductHTTPPortableUploadFormatsAndLimits(t *testing.T) {
	h := newProductHTTP(t)
	var category models.Category
	decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{"name": "Portable", "record_type": "expense"}, nil, 201), &category)
	for _, format := range []portability.Format{portability.CSV, portability.TSV, portability.XLSX} {
		t.Run(string(format), func(t *testing.T) {
			previousTest := h.t
			h.t = t
			defer func() { h.t = previousTest }()
			var file bytes.Buffer
			conversion := models.ConversionSnapshot{SourceAmount: "1.00", SourcePrecision: 2, SourceCurrency: "USD", TargetCurrency: "USD", Rate: "1", RequestedDate: "2026-01-01", EffectiveDate: "2026-01-01", Source: "identity", ConvertedAmount: "1.00"}
			metadata, _ := json.Marshal(conversion)
			err := portability.Write(context.Background(), format, &file, []portability.Record{{Source: "portable-test", SourceAccount: "source-account", SourceID: "9007199254740993-" + string(format), RecordType: "expense", CategoryPath: []string{"Portable"}, Amount: "1.00", Currency: "USD", OccurredOn: "2026-01-02", Description: "=formula\r\nтекст", Conversion: metadata}})
			if err != nil {
				t.Fatal(err)
			}
			var job models.ImportJob
			decodeHTTP(t, h.request("POST", "/api/v1/imports?format="+string(format), file.Bytes(), nil, 201), &job)
			path := "/api/v1/imports/" + job.ID
			cfg := models.ImportConfig{Columns: map[string]string{}, Currencies: map[string]string{"USD": "USD"}, Categories: []models.ImportCategoryMapping{{RecordType: models.Expense, SourcePath: `["Portable"]`, TargetID: &category.ID}}}
			for _, column := range portability.Headers {
				cfg.Columns[column] = column
			}
			decodeHTTP(t, h.request("PATCH", path, cfg, map[string]string{"If-Match": job.ETag}, 200), &job)
			if job.InvalidCount != 0 || len(job.Rows) != 1 || job.Rows[0].Description != "=formula\r\nтекст" || job.Rows[0].Conversion.RequestedDate != "2026-01-01" {
				t.Fatalf("portable HTTP preview lost values: %+v", job.Rows)
			}
			// Each format is independent of candidate decisions from other imports.
			h.request("POST", path+"/cancel", nil, map[string]string{"If-Match": job.ETag}, 200)
		})
	}
	// The default limits must be enforced at the HTTP boundary, including an
	// exact-byte upload and a one-byte overflow before a job can be created.
	const header = "description\n"
	boundary := []byte(header + strings.Repeat("x", config.MaxImportBytes-len(header)-1) + "\n")
	h.request("POST", "/api/v1/imports?format=csv", boundary, nil, 201)
	h.request("POST", "/api/v1/imports?format=csv", append(boundary, 'x'), nil, 413)
	h.request("POST", "/api/v1/imports?format=csv", []byte("amount\n"+strings.Repeat("1\n", config.MaxImportRows)), nil, 201)
	h.request("POST", "/api/v1/imports?format=csv", []byte("amount\n"+strings.Repeat("1\n", config.MaxImportRows+1)), nil, 400)
}

func TestProductHTTPValidationAndAccountIsolation(t *testing.T) {
	h := newProductHTTP(t)
	var category models.Category
	decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{"name": "Private", "record_type": "expense"}, nil, 201), &category)
	var record models.JournalRecord
	decodeHTTP(t, h.request("POST", "/api/v1/records", map[string]any{"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1.00", "currency": "USD"}, nil, 201), &record)
	categoryPath := "/api/v1/categories/" + strconv.FormatInt(category.ID, 10)
	recordPath := "/api/v1/records/" + strconv.FormatInt(record.ID, 10)
	for _, query := range []string{"limit=no", "limit=0", "record_type=other", "sort=amount", "direction=other", "date_from=bad", "date_to=bad", "date_from=2100-02-01&date_to=2100-01-01", "created_from=bad", "created_to=bad", "amount_min=-1", "amount_max=1e3", "amount_min=2&amount_max=1", "currency=XYZ", "category_id=bad", "subtree=bad", "subtree=true", "cursor=bad"} {
		h.request("GET", "/api/v1/records?"+query, nil, nil, 400)
	}
	for _, path := range []string{"records/bad", "categories/bad", "currency-jobs/bad", "imports/bad"} {
		h.request("GET", "/api/v1/"+path, nil, nil, 400)
	}
	for _, query := range []string{"period=other", "period=all&date_from=2100-01-01", "period=custom", "period=month&year=no", "period=month&year=0", "period=month&month=13", "period=year&year=10000", "level=no", "level=6", "category_id=bad", "subtree=bad", "subtree=true", "currency=XYZ", "interval=hour"} {
		h.request("GET", "/api/v1/analytics/overview?"+query, nil, nil, 400)
	}
	for _, query := range []string{"record_type=all", "record_type=expense&sort=other", "record_type=expense&direction=other"} {
		h.request("GET", "/api/v1/categories?"+query, nil, nil, 400)
	}
	for _, invalid := range []map[string]any{{"unknown": true}, {"amount": nil}, {"category_id": category.ID, "occurred_on": "2100-01-01", "currency": "USD"}, {"category_id": category.ID, "occurred_on": "invalid", "amount": "1", "currency": "USD"}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1.001", "currency": "USD"}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1", "currency": "XYZ"}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1", "currency": "USD", "description": strings.Repeat("x", 129)}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1", "currency": "USD", "manual_rate": "2"}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1", "currency": "EUR", "manual_rate": "1e3"}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1", "currency": "EUR", "manual_rate": "2", "quote_token": "fake"}, {"category_id": category.ID, "occurred_on": "2100-01-01", "amount": "1", "currency": "EUR", "quote_token": "fake"}} {
		h.request("POST", "/api/v1/records", invalid, nil, 400)
	}
	h.request("PATCH", recordPath, map[string]any{"currency": "EUR"}, map[string]string{"If-Match": record.ETag}, 400)
	for _, invalid := range []map[string]any{{"unknown": true}, {"name": nil}, {"name": " "}, {"parent_id": category.ID}} {
		h.request("PATCH", categoryPath, invalid, map[string]string{"If-Match": category.ETag}, 400)
	}
	account := h.request("GET", "/api/v1/account", nil, nil, 200)
	for _, invalid := range []map[string]any{{"unknown": true}, {"preferences": nil}, {"preferences": map[string]any{"theme": nil}}, {"preferences": map[string]any{"main_currency": "EUR"}}, {"preferences": map[string]any{"theme": "invalid"}}} {
		h.request("PATCH", "/api/v1/account", invalid, map[string]string{"If-Match": account.Header().Get("ETag")}, 400)
	}
	h.request("PATCH", "/api/v1/account", map[string]any{"email": "valid@example.test"}, nil, 428)
	h.request("PATCH", "/api/v1/account", map[string]any{"email": "valid@example.test"}, map[string]string{"If-Match": "invalid"}, 412)
	h.request("POST", "/api/v1/records", map[string]any{}, map[string]string{"Idempotency-Key": ""}, 400)
	h.request("GET", "/api/v1/rates/quote?currency=XYZ&date=2100-01-01", nil, nil, 400)
	h.request("POST", "/api/v1/auth/refresh", nil, nil, 401)
	h.request("POST", "/api/v1/auth/refresh", nil, map[string]string{"Origin": "https://foreign.example.test"}, 403)
	// Knowing another account's IDs or ETags must never grant read/write access.
	other := newProductHTTP(t)
	other.request("GET", categoryPath, nil, nil, 404)
	other.request("GET", recordPath, nil, nil, 404)
	other.request("PATCH", recordPath, map[string]any{"amount": "9.00"}, map[string]string{"If-Match": record.ETag}, 404)
	other.request("PATCH", categoryPath, map[string]any{"name": "Stolen"}, map[string]string{"If-Match": category.ETag}, 404)
	var unchanged models.JournalRecord
	decodeHTTP(t, h.request("GET", recordPath, nil, nil, 200), &unchanged)
	if unchanged.Amount != "1.00" || unchanged.ETag != record.ETag {
		t.Fatal("foreign or invalid request mutated transaction")
	}
}

func TestCredentialChangeRevokesAccessAndRefreshSessions(t *testing.T) {
	h := newProductHTTP(t)
	const accountPath = "/api/v1/account"
	const loginPath = "/api/v1/auth/login"
	const refreshPath = "/api/v1/auth/refresh"

	var account models.User
	current := h.request("GET", accountPath, nil, nil, 200)
	decodeHTTP(t, current, &account)
	newEmail := "changed-" + account.Email
	credentials := map[string]any{"email": account.Email, "password": "Acceptance2026"}
	login := func() (string, string) {
		t.Helper()
		response := h.request("POST", loginPath, credentials, nil, 200)
		var tokens struct {
			Access string `json:"access_token"`
		}
		decodeHTTP(t, response, &tokens)
		for _, cookie := range response.Result().Cookies() {
			if cookie.Name == "refresh_token" && cookie.Value != "" {
				return tokens.Access, cookie.Value
			}
		}
		t.Fatal("missing refresh cookie")
		return "", ""
	}
	checkRevoked := func(access, refresh string) {
		t.Helper()
		h.request("GET", accountPath, nil, map[string]string{"Authorization": "Bearer " + access}, 401)
		h.request("POST", refreshPath, nil, map[string]string{"Cookie": "refresh_token=" + refresh}, 401)
	}
	checkSignal := func(response *httptest.ResponseRecorder) {
		t.Helper()
		if response.Header().Get("X-Session-Revoked") != "true" {
			t.Fatal("missing revocation header")
		}
		for _, cookie := range response.Result().Cookies() {
			if cookie.Name == "refresh_token" && cookie.MaxAge < 0 {
				return
			}
		}
		t.Fatal("revoked refresh cookie was not cleared")
	}

	firstAccess, firstRefresh := login()
	secondAccess, secondRefresh := login()
	current = h.request("PATCH", accountPath, map[string]any{
		"email": strings.ToUpper(account.Email), "preferences": map[string]any{"theme": "dark"},
	}, map[string]string{"If-Match": current.Header().Get("ETag")}, 200)
	if current.Header().Get("X-Session-Revoked") != "" {
		t.Fatal("preferences-only update revoked sessions")
	}
	tag := map[string]string{"If-Match": current.Header().Get("ETag")}
	h.request("PATCH", accountPath, map[string]any{"email": newEmail}, tag, 400)
	h.request("PATCH", accountPath, map[string]any{"email": newEmail, "current_password": "Incorrect2026"}, tag, 400)
	h.request("GET", accountPath, nil, map[string]string{"Authorization": "Bearer " + firstAccess}, 200)
	checkSignal(h.request("PATCH", accountPath, map[string]any{"email": newEmail, "current_password": credentials["password"]}, tag, 200))
	checkRevoked(firstAccess, firstRefresh)
	checkRevoked(secondAccess, secondRefresh)
	h.request("GET", accountPath, nil, nil, 401)
	h.request("POST", loginPath, credentials, nil, 401)

	credentials["email"] = newEmail
	h.token, firstRefresh = login()
	firstAccess = h.token
	secondAccess, secondRefresh = login()
	current = h.request("GET", accountPath, nil, nil, 200)
	const newPassword = "Updated2026"
	checkSignal(h.request("PATCH", accountPath, map[string]any{"new_password": newPassword, "current_password": credentials["password"]},
		map[string]string{"If-Match": current.Header().Get("ETag")}, 200))
	checkRevoked(firstAccess, firstRefresh)
	checkRevoked(secondAccess, secondRefresh)
	h.request("POST", loginPath, credentials, nil, 401)
	credentials["password"] = newPassword
	h.token, _ = login()
	h.request("GET", accountPath, nil, nil, 200)
}
