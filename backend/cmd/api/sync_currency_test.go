package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/models"
)

func TestDesktopCurrencyChangeIsAtomicAndRejectsStaleHistory(t *testing.T) {
	h := newProductHTTP(t)
	var category models.Category
	decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{
		"name": "Reporting currency", "record_type": "expense",
	}, nil, 201), &category)
	addRecord := func(description string) (record models.JournalRecord) {
		t.Helper()
		decodeHTTP(t, h.request("POST", "/api/v1/records", map[string]any{
			"category_id": category.ID, "amount": "10.00", "currency": "USD",
			"occurred_on": "2026-01-12", "description": description,
		}, nil, 201), &record)
		return record
	}
	manual, missing := addRecord("Manual"), addRecord("Pending")
	revision := func() string {
		fingerprint := sha256.Sum256([]byte(fmt.Sprintf("%d:%s\n%d:%s\n", manual.ID, manual.ETag, missing.ID, missing.ETag)))
		return hex.EncodeToString(fingerprint[:])
	}
	recordPath := func(record models.JournalRecord) string { return fmt.Sprintf("/api/v1/records/%d", record.ID) }
	path := "/api/v1/sync/main-currency"
	request := map[string]any{"source_currency": "USD", "target_currency": "EUR", "record_revision": revision(),
		"rates": []map[string]any{{"id": manual.ID, "manual_rate": "0.875"}}}
	decodeHTTP(t, h.request("PATCH", recordPath(missing), map[string]string{"description": "Edited on another device"},
		map[string]string{"If-Match": missing.ETag}, 200), &missing)
	h.request("POST", path, request, nil, 412)
	var account models.User
	decodeHTTP(t, h.request("GET", "/api/v1/account", nil, nil, 200), &account)
	if account.Preferences.MainCurrency != "USD" {
		t.Fatalf("stale review changed the main currency: %s", account.Preferences.MainCurrency)
	}
	request["record_revision"] = revision()
	headers := map[string]string{"Idempotency-Key": "reporting-currency-offline-test"}
	h.request("POST", path, request, headers, 204)
	h.request("POST", path, request, headers, 204)
	decodeHTTP(t, h.request("GET", recordPath(manual), nil, nil, 200), &manual)
	decodeHTTP(t, h.request("GET", recordPath(missing), nil, nil, 200), &missing)
	if manual.Currency != "USD" || manual.Amount != "10.00" || manual.Conversion.TargetCurrency != "EUR" ||
		manual.Conversion.Source != "manual" || manual.Conversion.ConvertedAmount != "8.75" {
		t.Fatalf("approved manual conversion was changed: %+v", manual)
	}
	if missing.Conversion.TargetCurrency != "EUR" || missing.Conversion.Status != models.ConversionMissing ||
		missing.Currency != "USD" || missing.Amount != "10.00" {
		t.Fatalf("missing rate did not preserve the original: %+v", missing)
	}
}
