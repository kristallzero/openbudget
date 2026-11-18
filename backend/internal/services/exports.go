package services

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"strconv"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
)

type exportSource interface {
	CategoryList(context.Context, int64, models.RecordType, string, string) (models.CategoryList, error)
	JournalList(context.Context, int64, models.JournalFilters, int, string) (models.JournalPage, error)
	ExportSourceID(context.Context) (string, error)
	ExportSourceIdentities(context.Context, int64, []int64) (map[int64]models.PortableIdentity, error)
}

// ExportJournal finishes the complete traversal before exposing a file. Cursor
// revisions protect the record snapshot; category versions also protect paths
// against concurrent renames, which do not change the manual-order revision.
func (s *Service) ExportJournal(ctx context.Context, userID int64, filters models.JournalFilters, scope string, format portability.Format) ([]byte, error) {
	return exportJournal(ctx, s, userID, filters, scope, format)
}

func exportJournal(ctx context.Context, source exportSource, userID int64, filters models.JournalFilters, scope string, format portability.Format) ([]byte, error) {
	if format != portability.CSV && format != portability.TSV && format != portability.XLSX {
		return nil, apperrors.New(apperrors.Validation, "Supported export formats are CSV, TSV and XLSX.")
	}
	if scope != "filtered" && scope != "all" {
		return nil, apperrors.New(apperrors.Validation, "Export scope must be filtered or all.")
	}
	if scope == "all" {
		filters = models.JournalFilters{Type: "all", Sort: filters.Sort, Direction: filters.Direction}
	}
	before, err := exportCategories(ctx, source, userID)
	if err != nil {
		return nil, err
	}
	installation, err := source.ExportSourceID(ctx)
	if err != nil {
		return nil, err
	}
	records := []portability.Record{}
	cursor := ""
	snapshot := ""
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		page, err := source.JournalList(ctx, userID, filters, 1000, cursor)
		if err != nil {
			return nil, err
		}
		if snapshot == "" {
			snapshot = page.SnapshotRevision
		} else if snapshot != page.SnapshotRevision {
			return nil, exportChanged()
		}
		ids := make([]int64, len(page.Items))
		for i, record := range page.Items {
			ids[i] = record.ID
		}
		identities, err := source.ExportSourceIdentities(ctx, userID, ids)
		if err != nil {
			return nil, err
		}
		for _, record := range page.Items {
			category, ok := before[record.Category.ID]
			if !ok {
				return nil, exportChanged()
			}
			conversion, err := json.Marshal(record.Conversion)
			if err != nil {
				return nil, err
			}
			description := ""
			if record.Description != nil {
				description = *record.Description
			}
			identity, ok := identities[record.ID]
			if !ok {
				identity = models.PortableIdentity{Source: installation, SourceAccount: strconv.FormatInt(userID, 10), SourceID: strconv.FormatInt(record.ID, 10)}
			}
			records = append(records, portability.Record{Source: identity.Source, SourceAccount: identity.SourceAccount, SourceID: identity.SourceID, RecordType: string(record.Type), CategoryPath: category.Path, Amount: record.Amount, Currency: record.Currency, OccurredOn: record.OccurredOn, Description: description, Conversion: conversion})
		}
		if page.NextCursor == nil {
			break
		}
		cursor = *page.NextCursor
	}
	after, err := exportCategories(ctx, source, userID)
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(before, after) {
		return nil, exportChanged()
	}
	// Provenance is loaded after each record page. A concurrent deletion could
	// otherwise remove its external identity and silently trigger local fallback.
	check, err := source.JournalList(ctx, userID, filters, 1, "")
	if err != nil {
		return nil, err
	}
	if check.SnapshotRevision != snapshot {
		return nil, exportChanged()
	}
	var out bytes.Buffer
	if err = portability.Write(ctx, format, &out, records); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

type exportCategory struct {
	Path []string
	ETag string
}

func exportCategories(ctx context.Context, source exportSource, userID int64) (map[int64]exportCategory, error) {
	result := map[int64]exportCategory{}
	var walk func([]*models.Category, []string)
	walk = func(categories []*models.Category, parent []string) {
		for _, category := range categories {
			path := append(append([]string{}, parent...), category.Name)
			result[category.ID] = exportCategory{Path: path, ETag: category.ETag}
			walk(category.Children, path)
		}
	}
	for _, typ := range []models.RecordType{models.Expense, models.Income} {
		list, err := source.CategoryList(ctx, userID, typ, "manual", "asc")
		if err != nil {
			return nil, err
		}
		walk(list.Items, nil)
	}
	return result, nil
}

func exportChanged() error {
	return apperrors.New(apperrors.Conflict, "History or categories changed during export. Retry to obtain a consistent file.")
}
