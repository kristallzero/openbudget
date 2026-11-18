package services

import (
	"bytes"
	"context"
	"errors"
	"strconv"
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
)

type exportFake struct {
	filters             []models.JournalFilters
	pages               int
	categories          int
	mutate              bool
	pageError           error
	categoryError       error
	sourceError         error
	identities          map[int64]models.PortableIdentity
	deletedDuringExport bool
}

func (f *exportFake) ExportSourceIdentities(_ context.Context, id int64, _ []int64) (map[int64]models.PortableIdentity, error) {
	if id != 9007199254740993 {
		panic("wrong identity scope")
	}
	return f.identities, nil
}

func (f *exportFake) CategoryList(_ context.Context, id int64, typ models.RecordType, _, _ string) (models.CategoryList, error) {
	if id != 9007199254740993 {
		panic("wrong account")
	}
	f.categories++
	if f.categoryError != nil {
		return models.CategoryList{}, f.categoryError
	}
	if typ == models.Income {
		return models.CategoryList{Items: []*models.Category{}}, nil
	}
	tag := "v1"
	if f.mutate && f.categories > 2 {
		tag = "v2"
	}
	return models.CategoryList{Items: []*models.Category{{ID: 1, Name: "Food", ETag: tag, Children: []*models.Category{{ID: 2, Name: "Groceries", ETag: "v1"}}}}}, nil
}
func (f *exportFake) ExportSourceID(context.Context) (string, error) {
	return "installation-uuid", f.sourceError
}
func (f *exportFake) JournalList(_ context.Context, id int64, filters models.JournalFilters, limit int, cursor string) (models.JournalPage, error) {
	if id != 9007199254740993 || (limit != 1000 && limit != 1) {
		panic("wrong account or page size")
	}
	if limit == 1 {
		revision := "snapshot-1"
		if f.deletedDuringExport {
			revision = "snapshot-2"
		}
		return models.JournalPage{SnapshotRevision: revision}, nil
	}
	f.filters = append(f.filters, filters)
	f.pages++
	if f.pages == 2 && f.pageError != nil {
		return models.JournalPage{}, f.pageError
	}
	start, count := 0, 1000
	var next *string
	if cursor == "" {
		token := "opaque-continuation"
		next = &token
	} else if cursor == "opaque-continuation" {
		start, count = 1000, 1
	} else {
		panic("cursor was modified")
	}
	rows := []models.JournalRecord{}
	for i := start; i < start+count; i++ {
		description := "=formula\r\nЮникод"
		rows = append(rows, models.JournalRecord{ID: 9007199254740993 + int64(i), Type: models.Expense, Category: models.CategorySummary{ID: 2}, Amount: "0.01", Currency: "EUR", OccurredOn: "2026-11-15", Description: &description, Conversion: models.ConversionSnapshot{SourceAmount: "0.01", SourcePrecision: 2, SourceCurrency: "EUR", TargetCurrency: "USD", Rate: "0.500000000000000001", ConvertedAmount: "0.01", Source: "manual", RequestedDate: "2026-11-15", EffectiveDate: "2026-11-15"}})
	}
	return models.JournalPage{Items: rows, NextCursor: next, SnapshotRevision: "snapshot-1"}, nil
}

func TestExportTraversesAllPagesAndKeepsPortableContext(t *testing.T) {
	filters := models.JournalFilters{Type: "expense", Sort: "updated_at", Direction: "asc", Currency: "EUR", Description: "saved filter"}
	for _, format := range []portability.Format{portability.CSV, portability.TSV, portability.XLSX} {
		t.Run(string(format), func(t *testing.T) {
			fake := &exportFake{}
			data, err := exportJournal(context.Background(), fake, 9007199254740993, filters, "filtered", format)
			if err != nil {
				t.Fatal(err)
			}
			table, err := portability.Read(context.Background(), format, bytes.NewReader(data), portability.Options{})
			if err != nil {
				t.Fatal(err)
			}
			rows, err := portability.DecodePortable(table)
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) != 1001 || fake.pages != 2 {
				t.Fatalf("lost continuation: rows=%d pages=%d", len(rows), fake.pages)
			}
			for i, row := range rows {
				if row.SourceID != strconv.FormatInt(9007199254740993+int64(i), 10) || row.SourceAccount != "9007199254740993" || row.Source != "installation-uuid" || len(row.CategoryPath) != 2 || row.CategoryPath[0] != "Food" || row.CategoryPath[1] != "Groceries" || row.Description != "=formula\r\nЮникод" || row.Amount != "0.01" {
					t.Fatalf("row %d lost exact context: %+v", i, row)
				}
			}
			if fake.filters[0] != filters || fake.filters[1] != filters {
				t.Fatal("export changed active filters or order")
			}
		})
	}
}

func TestExportAllClearsFiltersButPreservesSelectedOrder(t *testing.T) {
	fake := &exportFake{}
	_, err := exportJournal(context.Background(), fake, 9007199254740993, models.JournalFilters{Type: "income", Sort: "created_at", Direction: "asc", Currency: "EUR", DateFrom: "2026-01-01"}, "all", portability.CSV)
	if err != nil {
		t.Fatal(err)
	}
	if fake.filters[0] != (models.JournalFilters{Type: "all", Sort: "created_at", Direction: "asc"}) {
		t.Fatalf("all export kept filters: %+v", fake.filters[0])
	}
}

func TestExportRetainsImportedSourceIdentity(t *testing.T) {
	fake := &exportFake{identities: map[int64]models.PortableIdentity{9007199254740993: {Source: "original-installation", SourceAccount: "original-account", SourceID: "original-id"}}}
	data, err := exportJournal(context.Background(), fake, 9007199254740993, models.JournalFilters{}, "filtered", portability.CSV)
	if err != nil {
		t.Fatal(err)
	}
	table, err := portability.Read(context.Background(), portability.CSV, bytes.NewReader(data), portability.Options{})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := portability.DecodePortable(table)
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].Source != "original-installation" || rows[0].SourceAccount != "original-account" || rows[0].SourceID != "original-id" || rows[1].Source != "installation-uuid" {
		t.Fatal("source provenance was replaced")
	}
}

func TestExportRejectsConcurrentChangesWithoutPartialFile(t *testing.T) {
	stale := apperrors.New(apperrors.Conflict, "stale cursor")
	for _, fake := range []*exportFake{{mutate: true}, {deletedDuringExport: true}, {pageError: stale}, {sourceError: errors.New("source failed")}, {categoryError: errors.New("categories failed")}} {
		data, err := exportJournal(context.Background(), fake, 9007199254740993, models.JournalFilters{}, "filtered", portability.CSV)
		if err == nil || len(data) != 0 {
			t.Fatalf("returned partial file: %d bytes, %v", len(data), err)
		}
	}
}

func TestExportValidatesFormatAndScopeBeforeReading(t *testing.T) {
	for _, input := range []struct {
		scope  string
		format portability.Format
	}{{"current-page", portability.CSV}, {"filtered", "xls"}} {
		fake := &exportFake{}
		_, err := exportJournal(context.Background(), fake, 9007199254740993, models.JournalFilters{}, input.scope, input.format)
		if err == nil || fake.categories != 0 {
			t.Fatal("invalid export accessed data")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	data, err := exportJournal(ctx, &exportFake{}, 9007199254740993, models.JournalFilters{}, "filtered", portability.CSV)
	if !errors.Is(err, context.Canceled) || len(data) != 0 {
		t.Fatalf("cancelled export returned data: %v", err)
	}
}
