package services

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"strings"
	"time"
)

func (s *Service) importPreparer(ctx context.Context, userID int64) (func(models.ImportRowPreview, string, *string) (*models.ConversionSnapshot, error), error) {
	account, err := s.Account(ctx, userID)
	if err != nil {
		return nil, err
	}
	loc, err := time.LoadLocation(account.Preferences.Timezone)
	if err != nil {
		return nil, err
	}
	today := time.Now().In(loc).Format("2006-01-02")
	return func(row models.ImportRowPreview, target string, manual *string) (*models.ConversionSnapshot, error) {
		precision, _ := money.Precision(row.Currency)
		requested, effective := row.OccurredOn, row.OccurredOn
		var imported models.ConversionSnapshot
		var hasImported bool
		if len(row.SourceConversion) > 0 && string(row.SourceConversion) != "null" {
			if json.Unmarshal(row.SourceConversion, &imported) != nil {
				return nil, fmt.Errorf("invalid conversion metadata")
			}
			hasImported = true
			if imported.SourceCurrency != row.Currency || imported.SourceAmount != row.Amount || imported.SourcePrecision != precision {
				return nil, fmt.Errorf("conversion does not match original amount")
			}
			if _, e := time.Parse("2006-01-02", imported.RequestedDate); e != nil {
				return nil, e
			}
			requested, effective = imported.RequestedDate, imported.EffectiveDate
			if imported.Status == models.ConversionMissing {
				if imported.Rate != "" || imported.EffectiveDate != "" || imported.SourceCurrency == imported.TargetCurrency {
					return nil, fmt.Errorf("invalid missing conversion metadata")
				}
			} else {
				if imported.Status != "" && (imported.Status != models.ConversionProvisional || imported.SourceCurrency == imported.TargetCurrency) {
					return nil, fmt.Errorf("invalid conversion status")
				}
				if _, e := time.Parse("2006-01-02", imported.EffectiveDate); e != nil {
					return nil, e
				}
				normalized, e := money.NormalizeRate(imported.Rate)
				if e != nil {
					return nil, e
				}
				imported.Rate = normalized
				if imported.SourceCurrency == imported.TargetCurrency && imported.Rate != "1" {
					return nil, fmt.Errorf("identity rate must equal one")
				}
			}
			expected, e := convertSnapshot(row.Amount, imported)
			if e != nil || expected != imported.ConvertedAmount {
				return nil, fmt.Errorf("conversion metadata does not reproduce total")
			}
		}
		if manual == nil && hasImported && imported.TargetCurrency == target {
			raw, _ := json.Marshal(imported)
			switch imported.Status {
			case models.ConversionMissing:
				imported.Source = "unavailable"
			case models.ConversionProvisional:
				imported.Source = "cached"
			default:
				imported.Source = "imported"
			}
			imported.Provenance = raw
			return &imported, nil
		}
		rate, source := "", ""
		var provenance json.RawMessage
		if manual != nil {
			if effective == "" {
				effective = requested
			}
			if strings.ContainsAny(*manual, "eE") {
				return nil, fmt.Errorf("invalid manual rate")
			}
			var e error
			rate, e = money.NormalizeRate(*manual)
			if e != nil {
				return nil, e
			}
			source = "manual"
		} else {
			obs, e := s.fx.Resolve(ctx, row.Currency, target, requested, today)
			if e != nil {
				if imported.Status != "" && row.Currency != target {
					value, err := deferredSnapshot(row.Currency, target, row.OccurredOn, models.DeferredConversion{})
					if err != nil {
						return nil, err
					}
					value.SourceAmount, value.SourcePrecision = row.Amount, precision
					value.ConvertedAmount, err = convertSnapshot(row.Amount, value)
					return &value, err
				}
				return nil, nil
			}
			rate, source, effective, provenance = obs.Rate, obs.Source, obs.EffectiveDate, obs.Provenance
		}
		if row.Currency == target && rate != "1" {
			return nil, fmt.Errorf("identity rate must equal one")
		}
		converted, e := money.Convert(row.Amount, row.Currency, target, rate)
		if e != nil {
			return nil, e
		}
		return &models.ConversionSnapshot{SourceCurrency: row.Currency, SourceAmount: row.Amount, SourcePrecision: precision, TargetCurrency: target, Rate: rate, RequestedDate: requested, EffectiveDate: effective, Source: source, Provenance: provenance, ConvertedAmount: converted}, nil
	}, nil
}
func (s *Service) ImportJob(ctx context.Context, userID int64, id string) (models.ImportJob, error) {
	prepare, err := s.importPreparer(ctx, userID)
	if err != nil {
		return models.ImportJob{}, err
	}
	v, err := s.repo.ImportJob(ctx, userID, id, prepare)
	return v, translateStoreError(err, "Import")
}
func (s *Service) ImportMutation(ctx context.Context, userID int64, key string, fp []byte, action models.ImportAction) (models.ImportJob, error) {
	prepare, err := s.importPreparer(ctx, userID)
	if err != nil {
		return models.ImportJob{}, err
	}
	v, err := s.repo.ImportMutation(ctx, userID, key, fp, action, prepare)
	return v, translateStoreError(err, "Import")
}

func (s *Service) ImportByKey(ctx context.Context, userID int64, key string) (models.ImportJob, error) {
	id, err := s.repo.ImportIDByKey(ctx, userID, key)
	if err != nil {
		return models.ImportJob{}, translateStoreError(err, "Import")
	}
	return s.ImportJob(ctx, userID, id)
}
