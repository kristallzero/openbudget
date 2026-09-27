package services

import (
	"context"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

var validIntervals = map[string]struct{}{
	"day": {}, "week": {}, "fortnight": {}, "month": {}, "quarter": {}, "year": {},
}

func validateDateRange(from, to string) error {
	var fromDate, toDate time.Time
	var err error
	if from != "" {
		fromDate, err = time.Parse("2006-01-02", from)
		if err != nil {
			return apperrors.New(apperrors.Validation, "date_from must use YYYY-MM-DD.")
		}
	}
	if to != "" {
		toDate, err = time.Parse("2006-01-02", to)
		if err != nil {
			return apperrors.New(apperrors.Validation, "date_to must use YYYY-MM-DD.")
		}
	}
	if !fromDate.IsZero() && !toDate.IsZero() && fromDate.After(toDate) {
		return apperrors.New(apperrors.Validation, "date_from cannot be later than date_to.")
	}
	return nil
}

func (s *Service) Breakdown(ctx context.Context, userID int64, recordType models.RecordType, from, to string, rootID *int64, level int) (models.Breakdown, error) {
	if recordType != models.Income && recordType != models.Expense {
		return models.Breakdown{}, apperrors.New(apperrors.Validation, "record_type must be income or expense.")
	}
	if err := validateDateRange(from, to); err != nil {
		return models.Breakdown{}, err
	}
	if level < 1 || level > 5 {
		return models.Breakdown{}, apperrors.New(apperrors.Validation, "level must be between 1 and 5.")
	}
	breakdown, err := s.repo.Breakdown(ctx, userID, recordType, from, to, rootID, level)
	return breakdown, translateStoreError(err, "Category")
}

func (s *Service) Series(ctx context.Context, userID int64, from, to, interval string) (models.Series, error) {
	if err := validateDateRange(from, to); err != nil {
		return models.Series{}, err
	}
	if _, ok := validIntervals[interval]; !ok {
		return models.Series{}, apperrors.New(apperrors.Validation, "interval is invalid.")
	}
	series, err := s.repo.Series(ctx, userID, from, to, interval)
	return series, translateStoreError(err, "Analytics")
}
