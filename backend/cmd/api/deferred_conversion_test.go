package main

import (
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

type rateTransport func(*http.Request) (*http.Response, error)

func (send rateTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return send(request)
}

func TestDeferredConversionReconcilesAndPreservesOriginals(t *testing.T) {
	requested := time.Now().UTC().AddDate(0, 0, -10).Format("2006-01-02")
	available := false
	calls := 0
	var concurrentEdit func()
	rates := exchange.New("https://rates.example.test", &http.Client{Transport: rateTransport(func(request *http.Request) (*http.Response, error) {
		calls++
		if request.URL.Query().Get("base") != "EUR" || request.URL.Query().Get("quotes") != "USD" || request.URL.Query().Get("to") != requested {
			t.Errorf("unexpected quote query: %s", request.URL)
		}
		if concurrentEdit != nil {
			concurrentEdit()
		}
		body := "[]"
		if available {
			body = fmt.Sprintf(`[{"date":%q,"base":"EUR","quote":"USD","rate":1.25}]`, requested)
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})})
	h := newProductHTTPWithExchange(t, rates)
	var category models.Category
	decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{"name": "Foreign", "record_type": "expense"}, nil, 201), &category)
	create := func(amount string, rate map[string]string) models.JournalRecord {
		t.Helper()
		var record models.JournalRecord
		decodeHTTP(t, h.request("POST", "/api/v1/records", map[string]any{
			"category_id": category.ID, "occurred_on": requested, "amount": amount, "currency": "EUR",
			"deferred_conversion": rate,
		}, nil, 201), &record)
		return record
	}
	missing := create("9.00", map[string]string{})
	cached := create("1.01", map[string]string{"rate": "1", "effective_date": "2026-01-01"})
	if missing.Conversion.Status != models.ConversionMissing || missing.Conversion.Rate != "" || missing.Conversion.EffectiveDate != "" || missing.Conversion.ConvertedAmount != "0.00" {
		t.Fatalf("missing: %+v", missing)
	}
	if cached.Conversion.Status != models.ConversionProvisional || cached.Conversion.Rate != "1" || cached.Conversion.ConvertedAmount != "1.01" || calls != 0 {
		t.Fatalf("provisional: %+v, provider calls: %d", cached, calls)
	}
	path := func(record models.JournalRecord) string { return "/api/v1/records/" + strconv.FormatInt(record.ID, 10) }
	tagged := func(record models.JournalRecord) map[string]string { return map[string]string{"If-Match": record.ETag} }
	updated := h.request("PATCH", path(cached), map[string]any{"amount": "3.02"}, tagged(cached), 200)
	var edited models.JournalRecord
	decodeHTTP(t, updated, &edited)
	if edited.Conversion.ConvertedAmount != "3.02" || edited.Conversion.EffectiveDate != cached.Conversion.EffectiveDate || edited.Conversion.Status != models.ConversionProvisional {
		t.Fatalf("amount-only edit lost the provisional rate: %+v", edited)
	}
	var report models.Report
	decodeHTTP(t, h.request("GET", "/api/v1/analytics/overview?period=all", nil, nil, 200), &report)
	if report.MissingCount != 1 || report.ProvisionalCount != 1 || report.Summary.Expense != "3.02" || len(report.Originals) != 1 || report.Originals[0].Expense != "12.02" {
		t.Fatalf("report did not distinguish original, missing and provisional amounts: %+v", report)
	}
	h.request("POST", path(cached)+"/reconcile-rate", nil, nil, 428)
	h.request("POST", path(cached)+"/reconcile-rate", nil, tagged(cached), 412)
	noRate := h.request("POST", path(missing)+"/reconcile-rate", nil, tagged(missing), 200)
	if noRate.Header().Get("ETag") != missing.ETag || calls != 1 {
		t.Fatalf("provider outage changed the revision: %s, %d", noRate.Header().Get("ETag"), calls)
	}
	export := h.request("GET", "/api/v1/exports?format=csv", nil, nil, 200)
	if !strings.Contains(export.Body.String(), "provisional") || !strings.Contains(export.Body.String(), "missing") {
		t.Fatal("export dropped a deferred conversion")
	}

	available = true
	concurrentEdit = func() {
		decodeHTTP(t, h.request("PATCH", path(missing), map[string]any{"manual_rate": "2"}, tagged(missing), 200), &missing)
	}
	h.request("POST", path(missing)+"/reconcile-rate", nil, tagged(missing), 412)
	concurrentEdit = nil
	final := h.request("POST", path(edited)+"/reconcile-rate", nil, tagged(edited), 200)
	var reconciled models.JournalRecord
	decodeHTTP(t, final, &reconciled)
	if final.Header().Get("ETag") == edited.ETag || reconciled.Conversion.Status != "" || reconciled.Conversion.Rate != "1.25" ||
		reconciled.Amount != "3.02" || reconciled.Currency != "EUR" || reconciled.OccurredOn != requested ||
		reconciled.Conversion.ConvertedAmount != "3.78" || reconciled.Conversion.EffectiveDate != requested {
		t.Fatalf("reconciliation did not update the conversion safely: %+v", reconciled)
	}
	h.request("POST", path(edited)+"/reconcile-rate", nil, tagged(edited), 412)
	callsBefore := calls
	h.request("POST", path(reconciled)+"/reconcile-rate", nil, tagged(reconciled), 200)
	if calls != callsBefore {
		t.Fatal("confirmed reconciliation should not query the provider")
	}

	h.request("POST", path(missing)+"/reconcile-rate", nil, tagged(missing), 200)
	var manual models.JournalRecord
	decodeHTTP(t, h.request("GET", path(missing), nil, nil, 200), &manual)
	if manual.ETag != missing.ETag || manual.Conversion.Source != "manual" || manual.Conversion.ConvertedAmount != "18.00" || calls != callsBefore {
		t.Fatalf("manual rate was not preserved: %+v", missing)
	}
}
