package services

import (
	"context"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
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

func (s *Service) BreakdownExact(ctx context.Context, userID int64, typ models.RecordType, from, to string, root *int64, level int) (models.ExactBreakdown, error) {
	if typ != models.Income && typ != models.Expense {
		return models.ExactBreakdown{}, apperrors.New(apperrors.Validation, "Invalid record type.")
	}
	if err := validateDateRange(from, to); err != nil {
		return models.ExactBreakdown{}, err
	}
	if level < 1 || level > 5 {
		return models.ExactBreakdown{}, apperrors.New(apperrors.Validation, "Invalid level.")
	}
	v, err := s.repo.BreakdownExact(ctx, userID, typ, from, to, root, level)
	return v, translateStoreError(err, "Category")
}
func (s *Service) SeriesExact(ctx context.Context, userID int64, from, to, interval string) (models.ExactSeries, error) {
	if err := validateDateRange(from, to); err != nil {
		return models.ExactSeries{}, err
	}
	if _, ok := validIntervals[interval]; !ok {
		return models.ExactSeries{}, apperrors.New(apperrors.Validation, "Invalid interval.")
	}
	v, err := s.repo.SeriesExact(ctx, userID, from, to, interval)
	return v, translateStoreError(err, "Analytics")
}

func (s *Service) Report(ctx context.Context, userID int64, filter models.ReportFilter, interval string) (models.Report, error) {
	if err := validateDateRange(filter.DateFrom, filter.DateTo); err != nil {
		return models.Report{}, err
	}
	if _, ok := validIntervals[interval]; !ok {
		return models.Report{}, apperrors.New(apperrors.Validation, "Invalid interval.")
	}
	if filter.Level < 1 || filter.Level > 5 {
		return models.Report{}, apperrors.New(apperrors.Validation, "Invalid category level.")
	}
	if filter.Subtree && filter.CategoryID == nil {
		return models.Report{}, apperrors.New(apperrors.Validation, "Subtree requires a category.")
	}
	if filter.Currency != "" {
		if _, ok := money.Precision(filter.Currency); !ok {
			return models.Report{}, apperrors.New(apperrors.Validation, "Invalid currency.")
		}
	}
	v, err := s.repo.Report(ctx, userID, filter, interval)
	return v, translateStoreError(err, "Report")
}
