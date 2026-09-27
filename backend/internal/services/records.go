package services

import (
	"context"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (s *Service) CreateRecord(ctx context.Context, userID int64, request models.RecordRequest) (models.Record, error) {
	if _, err := time.Parse("2006-01-02", request.OccurredOn); err != nil {
		return models.Record{}, apperrors.New(apperrors.Validation, "occurred_on must use YYYY-MM-DD.")
	}
	record, err := s.repo.CreateRecord(ctx, userID, request)
	return record, translateStoreError(err, "Record")
}

func (s *Service) Record(ctx context.Context, userID, recordID int64) (models.Record, error) {
	record, err := s.repo.RecordByID(ctx, userID, recordID)
	return record, translateStoreError(err, "Record")
}

func (s *Service) Records(ctx context.Context, userID int64, recordType models.RecordType, limit int, filters models.RecordFilters) (models.RecordsPage, error) {
	if recordType != models.Income && recordType != models.Expense {
		return models.RecordsPage{}, apperrors.New(apperrors.Validation, "record_type must be income or expense.")
	}
	if limit < 1 || limit > 1000 {
		return models.RecordsPage{}, apperrors.New(apperrors.Validation, "limit must be between 1 and 1000.")
	}
	if err := validateDateRange(filters.DateFrom, filters.DateTo); err != nil {
		return models.RecordsPage{}, err
	}
	var createdFrom, createdTo time.Time
	var err error
	if filters.CreatedFrom != "" {
		createdFrom, err = time.Parse(time.RFC3339, filters.CreatedFrom)
		if err != nil {
			return models.RecordsPage{}, apperrors.New(apperrors.Validation, "created_from must use RFC 3339.")
		}
	}
	if filters.CreatedTo != "" {
		createdTo, err = time.Parse(time.RFC3339, filters.CreatedTo)
		if err != nil {
			return models.RecordsPage{}, apperrors.New(apperrors.Validation, "created_to must use RFC 3339.")
		}
	}
	if !createdFrom.IsZero() && !createdTo.IsZero() && createdFrom.After(createdTo) {
		return models.RecordsPage{}, apperrors.New(apperrors.Validation, "created_from cannot be later than created_to.")
	}
	page, err := s.repo.ListRecords(ctx, userID, recordType, limit, filters)
	return page, translateStoreError(err, "Records")
}

func (s *Service) UpdateRecord(ctx context.Context, userID, recordID int64, patch models.RecordPatch) (models.Record, error) {
	if patch.OccurredOn != nil {
		if _, err := time.Parse("2006-01-02", *patch.OccurredOn); err != nil {
			return models.Record{}, apperrors.New(apperrors.Validation, "occurred_on must use YYYY-MM-DD.")
		}
	}
	record, err := s.repo.UpdateRecord(ctx, userID, recordID, patch)
	return record, translateStoreError(err, "Record")
}

func (s *Service) DeleteRecord(ctx context.Context, userID, recordID int64) error {
	return translateStoreError(s.repo.DeleteRecord(ctx, userID, recordID), "Record")
}
