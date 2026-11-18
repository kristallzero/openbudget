package services

import (
	"context"
	"encoding/hex"
	"strings"

	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
)

func (s *Service) ApplySyncCurrency(ctx context.Context, userID int64, key string, fingerprint []byte, change models.SyncCurrencyChange) error {
	_, sourceOK := money.Precision(change.SourceCurrency)
	_, targetOK := money.Precision(change.TargetCurrency)
	revision, revisionErr := hex.DecodeString(change.RecordRevision)
	if !sourceOK || !targetOK || change.SourceCurrency == change.TargetCurrency || revisionErr != nil || len(revision) != 32 {
		return apperrors.New(apperrors.Validation, "Invalid reporting currency or history revision.")
	}
	return translateStoreError(s.repo.ApplySyncCurrency(ctx, userID, key, fingerprint, change,
		func(record models.JournalRecord, rate models.SyncCurrencyRate) (models.ConversionSnapshot, error) {
			target := change.TargetCurrency
			var snapshot models.ConversionSnapshot
			var err error
			switch {
			case record.Currency == target:
				if rate.ID != 0 {
					return snapshot, apperrors.New(apperrors.Validation, "A same-currency transaction does not need an exchange rate.")
				}
				snapshot = models.ConversionSnapshot{Source: "identity", Rate: "1", EffectiveDate: record.OccurredOn}
			case rate.ManualRate != nil:
				if rate.DeferredConversion != nil || strings.ContainsAny(*rate.ManualRate, "eE") {
					return snapshot, apperrors.New(apperrors.Validation, "Invalid manual rate.")
				}
				snapshot.Rate, err = money.NormalizeRate(*rate.ManualRate)
				if err != nil {
					return snapshot, apperrors.New(apperrors.Validation, "Invalid manual rate.")
				}
				snapshot.Source, snapshot.EffectiveDate = "manual", record.OccurredOn
			default:
				deferred := models.DeferredConversion{}
				if rate.DeferredConversion != nil {
					deferred = *rate.DeferredConversion
				}
				snapshot, err = deferredSnapshot(record.Currency, target, record.OccurredOn, deferred)
				if err != nil {
					return snapshot, err
				}
			}
			snapshot.SourceCurrency, snapshot.TargetCurrency, snapshot.RequestedDate = record.Currency, target, record.OccurredOn
			snapshot.SourcePrecision, _ = money.Precision(record.Currency)
			snapshot.ConvertedAmount, err = convertSnapshot(record.Amount, snapshot)
			if err != nil {
				return snapshot, apperrors.New(apperrors.Validation, "Converted amount exceeds supported precision or range.")
			}
			return snapshot, nil
		}), "Reporting currency")
}
