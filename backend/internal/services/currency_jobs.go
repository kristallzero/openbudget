package services

import (
	"context"
	"encoding/json"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"strings"
	"time"
)

func (s *Service) CurrencyJob(ctx context.Context, userID int64, id string) (models.CurrencyJob, error) {
	v, err := s.repo.CurrencyJob(ctx, userID, id)
	return v, translateStoreError(err, "Currency preview")
}
func (s *Service) CurrencyJobMutation(ctx context.Context, userID int64, key string, fingerprint []byte, action models.CurrencyJobAction) (models.CurrencyJob, error) {
	account, err := s.Account(ctx, userID)
	if err != nil {
		return models.CurrencyJob{}, err
	}
	loc, err := time.LoadLocation(account.Preferences.Timezone)
	if err != nil {
		return models.CurrencyJob{}, err
	}
	today := time.Now().In(loc).Format("2006-01-02")
	out, err := s.repo.CurrencyJobMutation(ctx, userID, key, fingerprint, action, func(record models.JournalRecord, target string, manual *string) (*models.ConversionSnapshot, error) {
		rate, source, requested, effective := "", "", record.Conversion.RequestedDate, record.Conversion.EffectiveDate
		if record.Conversion.Status != "" {
			requested, effective = record.OccurredOn, record.OccurredOn
		}
		var provenance json.RawMessage
		if manual != nil {
			if strings.ContainsAny(*manual, "eE") {
				return nil, apperrors.New(apperrors.Validation, "Invalid manual rate.")
			}
			var e error
			rate, e = money.NormalizeRate(*manual)
			if e != nil {
				return nil, apperrors.New(apperrors.Validation, "Invalid manual rate.")
			}
			source = "manual"
			if record.Currency == target && rate != "1" {
				return nil, apperrors.New(apperrors.Validation, "Same-currency rate must be 1.")
			}
		} else {
			obs, e := s.fx.Resolve(ctx, record.Currency, target, requested, today)
			if e != nil {
				return nil, nil
			}
			rate, source, effective, provenance = obs.Rate, obs.Source, obs.EffectiveDate, obs.Provenance
		}
		converted, e := money.Convert(record.Amount, record.Currency, target, rate)
		if e != nil {
			return nil, apperrors.New(apperrors.Validation, "Converted amount exceeds supported precision or range.")
		}
		precision, _ := money.Precision(record.Currency)
		return &models.ConversionSnapshot{SourceCurrency: record.Currency, SourceAmount: record.Amount, SourcePrecision: precision, TargetCurrency: target, Rate: rate, RequestedDate: requested, EffectiveDate: effective, Source: source, Provenance: provenance, ConvertedAmount: converted}, nil
	})
	return out, translateStoreError(err, "Currency preview")
}

func (s *Service) CurrencyJobByKey(ctx context.Context, userID int64, key string) (models.CurrencyJob, error) {
	id, err := s.repo.CurrencyJobIDByKey(ctx, userID, key)
	if err != nil {
		return models.CurrencyJob{}, translateStoreError(err, "Currency preview")
	}
	return s.CurrencyJob(ctx, userID, id)
}
