package services

import (
	"context"
	"strings"
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

type journalReadAcceptanceStore struct {
	Store
	filters models.JournalFilters
	cursor  string
	called  bool
}

func (f *journalReadAcceptanceStore) JournalList(_ context.Context, id int64, filters models.JournalFilters, limit int, cursor string) (models.JournalPage, error) {
	if id != 42 || limit != 1000 {
		panic("lost account/page boundary")
	}
	f.called = true
	f.filters = filters
	f.cursor = cursor
	return models.JournalPage{Items: []models.JournalRecord{}}, nil
}

func TestJournalRejectsInvalidFilterBeforeReadingAccountHistory(t *testing.T) {
	valid := models.JournalFilters{Type: "all", Sort: "occurred_on", Direction: "desc"}
	for _, invalid := range []func(*models.JournalFilters){
		func(f *models.JournalFilters) { f.Type = "other" }, func(f *models.JournalFilters) { f.Sort = "amount" }, func(f *models.JournalFilters) { f.Direction = "other" },
		func(f *models.JournalFilters) { f.DateFrom = "2026-02-30" }, func(f *models.JournalFilters) { f.DateTo = "yesterday" }, func(f *models.JournalFilters) { f.DateFrom = "2026-12-01"; f.DateTo = "2026-01-01" },
		func(f *models.JournalFilters) { f.CreatedFrom = "2026-01-01" }, func(f *models.JournalFilters) { f.CreatedTo = "2026-01-01" }, func(f *models.JournalFilters) {
			f.CreatedFrom = "2026-12-01T00:00:00Z"
			f.CreatedTo = "2026-01-01T00:00:00Z"
		},
		func(f *models.JournalFilters) { f.Currency = "XYZ" }, func(f *models.JournalFilters) { f.Subtree = true }, func(f *models.JournalFilters) { f.Description = strings.Repeat("文", 129) },
		func(f *models.JournalFilters) { f.AmountMin = "1e2" }, func(f *models.JournalFilters) { f.AmountMax = "-1" }, func(f *models.JournalFilters) { f.AmountMin = "2"; f.AmountMax = "1" },
	} {
		fake := &journalReadAcceptanceStore{}
		s := New(fake, "synthetic-test-secret-at-least-32-characters")
		filter := valid
		invalid(&filter)
		_, err := s.JournalList(context.Background(), 42, filter, 1000, "")
		requireAppKind(t, err, apperrors.Validation)
		if fake.called {
			t.Fatalf("invalid filter reached history: %+v", filter)
		}
	}
	for _, limit := range []int{0, 1001} {
		_, err := New(&journalReadAcceptanceStore{}, "secret").JournalList(context.Background(), 42, valid, limit, "")
		requireAppKind(t, err, apperrors.Validation)
	}
	fake := &journalReadAcceptanceStore{}
	s := New(fake, "synthetic-test-secret-at-least-32-characters")
	id := int64(5)
	valid.CategoryID = &id
	valid.Subtree = true
	valid.Currency = "JPY"
	valid.AmountMin = "0"
	valid.AmountMax = "99999999999999999999999999999999999999"
	valid.CreatedFrom = "2026-01-01T00:00:00+03:00"
	valid.CreatedTo = "2026-12-01T00:00:00+03:00"
	if _, err := s.JournalList(context.Background(), 42, valid, 1000, "opaque-cursor"); err != nil || !fake.called || fake.filters != valid || fake.cursor != "opaque-cursor" {
		t.Fatalf("valid exact filter changed: %+v %v", fake, err)
	}
}

func TestReportingRejectsInvalidScopeBeforeReading(t *testing.T) {
	s := New(nil, "synthetic-test-secret-at-least-32-characters")
	for _, input := range []struct {
		filter   models.ReportFilter
		interval string
	}{
		{models.ReportFilter{Level: 1, DateFrom: "invalid"}, "day"}, {models.ReportFilter{Level: 1}, "hour"}, {models.ReportFilter{Level: 0}, "month"}, {models.ReportFilter{Level: 6}, "month"}, {models.ReportFilter{Level: 1, Subtree: true}, "day"}, {models.ReportFilter{Level: 1, Currency: "XYZ"}, "day"},
	} {
		_, err := s.Report(context.Background(), 42, input.filter, input.interval)
		requireAppKind(t, err, apperrors.Validation)
	}
	for _, typ := range []models.RecordType{"", "all"} {
		_, err := s.BreakdownExact(context.Background(), 42, typ, "", "", nil, 1)
		requireAppKind(t, err, apperrors.Validation)
	}
	for _, level := range []int{0, 6} {
		_, err := s.BreakdownExact(context.Background(), 42, models.Expense, "", "", nil, level)
		requireAppKind(t, err, apperrors.Validation)
	}
	_, err := s.BreakdownExact(context.Background(), 42, models.Income, "2026-02-30", "", nil, 1)
	requireAppKind(t, err, apperrors.Validation)
	_, err = s.SeriesExact(context.Background(), 42, "", "2026-02-30", "day")
	requireAppKind(t, err, apperrors.Validation)
	_, err = s.SeriesExact(context.Background(), 42, "", "", "hour")
	requireAppKind(t, err, apperrors.Validation)
}
