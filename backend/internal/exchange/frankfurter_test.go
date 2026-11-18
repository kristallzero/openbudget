package exchange

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func response(body string) *http.Response {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}
}
func TestHistoricalWindowAndCache(t *testing.T) {
	calls := 0
	httpClient := &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Query().Get("from") != "2026-01-03" || r.URL.Query().Get("to") != "2026-01-10" {
			t.Error("incorrect date range")
		}
		return response(`[{"base":"EUR","quote":"USD","date":"2026-01-02","rate":1.2},{"base":"EUR","quote":"USD","date":"2026-01-03","rate":1.123456789012345678,"providers":[{"key":"ecb","date":"2026-01-03","rate":1.123456789012345678}]}]`), nil
	})}
	client := New("https://example.invalid", httpClient)
	for i := 0; i < 2; i++ {
		obs, err := client.Resolve(context.Background(), "EUR", "USD", "2026-01-10", "2026-01-10")
		if err != nil || obs.EffectiveDate != "2026-01-03" || obs.Rate != "1.123456789012345678" || !strings.Contains(string(obs.Provenance), "1.123456789012345678") {
			t.Fatalf("observation %+v %v", obs, err)
		}
	}
	if calls != 1 {
		t.Fatalf("calls %d", calls)
	}

}
func TestRejectTooOldObservation(t *testing.T) {
	httpClient := &http.Client{Transport: transportFunc(func(*http.Request) (*http.Response, error) {
		return response(`[{"base":"EUR","quote":"USD","date":"2026-01-02","rate":1.2}]`), nil
	})}
	if _, err := New("https://example.invalid", httpClient).Resolve(context.Background(), "EUR", "USD", "2026-01-10", "2026-01-10"); err == nil {
		t.Fatal("D-8 accepted")
	}
}

func TestFutureDateAcceptsPublishedQuoteOnlyWithinWindow(t *testing.T) {
	httpClient := &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("to") != "2026-01-10" {
			t.Fatal("requested future provider date")
		}
		return response(`[{"base":"EUR","quote":"USD","date":"2026-01-11","rate":9},{"base":"EUR","quote":"USD","date":"2026-01-10","rate":1.25}]`), nil
	})}
	client := New("https://example.invalid", httpClient)
	obs, err := client.Resolve(context.Background(), "EUR", "USD", "2026-01-11", "2026-01-10")
	if err != nil || obs.EffectiveDate != "2026-01-10" || obs.Rate != "1.25" {
		t.Fatalf("future observation %+v %v", obs, err)
	}
	if _, err = client.Resolve(context.Background(), "EUR", "USD", "2026-01-18", "2026-01-10"); err == nil {
		t.Fatal("accepted observation older than seven days")
	}
}

func TestReconciliationWaitsForCurrentDateObservation(t *testing.T) {
	calls := 0
	const date = "2026-01-10"
	httpClient := &http.Client{Transport: transportFunc(func(*http.Request) (*http.Response, error) {
		calls++
		if calls == 3 {
			return response(`[{"base":"EUR","quote":"USD","date":"2026-01-10","rate":1.5}]`), nil
		}
		return response(`[{"base":"EUR","quote":"USD","date":"2026-01-09","rate":1.25}]`), nil
	})}
	client := New("https://example.invalid", httpClient)
	if obs, err := client.Resolve(context.Background(), "EUR", "USD", date, date); err != nil || obs.EffectiveDate != "2026-01-09" {
		t.Fatalf("regular quote: %+v %v", obs, err)
	}
	if _, err := client.ResolveForReconciliation(context.Background(), "EUR", "USD", date, date); err == nil {
		t.Fatal("confirmed today's cached fallback")
	}
	obs, err := client.ResolveForReconciliation(context.Background(), "EUR", "USD", date, date)
	if err != nil || obs.EffectiveDate != date || obs.Rate != "1.5" {
		t.Fatalf("reconciliation quote: %+v %v", obs, err)
	}
}
