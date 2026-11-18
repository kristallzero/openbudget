package services

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"math/big"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"
)

func (s *Service) JournalDetail(ctx context.Context, userID, id int64) (models.JournalRecord, error) {
	v, err := s.repo.JournalDetail(ctx, userID, id)
	return v, translateStoreError(err, "Record")
}
func (s *Service) JournalMutation(ctx context.Context, userID int64, key string, fingerprint []byte, action models.JournalAction) (models.JournalOutcome, error) {
	out, err := s.repo.JournalMutation(ctx, userID, key, fingerprint, action, func(current *models.JournalRecord, target, timezone string, reportingRevision int64) (models.JournalPrepared, error) {
		var v models.JournalRecord
		input := action.Input
		if current != nil {
			v = *current
		}
		if input.CategoryID != nil {
			v.Category.ID = *input.CategoryID
		}
		if input.OccurredOn != nil {
			v.OccurredOn = *input.OccurredOn
		}
		if input.Amount != nil {
			v.Amount = *input.Amount
		}
		if input.Currency != nil {
			v.Currency = *input.Currency
		}
		if input.ClearDescription {
			v.Description = nil
		} else if input.Description != nil {
			v.Description = input.Description
		}
		if v.Category.ID < 1 || v.OccurredOn == "" || v.Amount == "" || v.Currency == "" {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "category_id, occurred_on, amount and currency are required.")
		}
		if _, e := time.Parse("2006-01-02", v.OccurredOn); e != nil {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "occurred_on must use YYYY-MM-DD.")
		}
		p, ok := money.Precision(v.Currency)
		if !ok {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Unsupported currency.")
		}
		units, e := money.ParseUnits(v.Amount, p, true)
		if e != nil {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Invalid amount or currency precision.")
		}
		v.Amount = money.FormatUnits(units, p)
		if v.Description != nil && utf8.RuneCountInString(*v.Description) > 128 {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Description is too long.")
		}
		currencyChanged := current != nil && v.Currency != current.Currency
		if currencyChanged && !input.CurrencyChangeConfirmed {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Currency change requires confirmation.")
		}
		deferred := input.DeferredConversion
		if deferred != nil && (input.ManualRate != nil || input.QuoteToken != nil) {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Specify only one exchange rate source.")
		}
		if deferred != nil && v.Currency == target {
			return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "A same-currency transaction does not need a deferred exchange rate.")
		}
		needsRate := current == nil || currencyChanged || input.ManualRate != nil || input.QuoteToken != nil || deferred != nil
		changedSnapshot := needsRate || current != nil && v.Amount != current.Amount
		if deferred != nil {
			v.Conversion, e = deferredSnapshot(v.Currency, target, v.OccurredOn, *deferred)
			if e != nil {
				return models.JournalPrepared{}, e
			}
		} else if needsRate {
			var rate, source, requested, effective string
			var provenance json.RawMessage
			if input.ManualRate != nil && input.QuoteToken != nil {
				return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Specify manual rate or quote, not both.")
			}
			if input.ManualRate != nil {
				if strings.ContainsAny(*input.ManualRate, "eE") {
					return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Invalid manual rate.")
				}
				rate, e = money.NormalizeRate(*input.ManualRate)
				if e != nil {
					return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Invalid manual rate.")
				}
				source = "manual"
				requested = v.OccurredOn
				effective = v.OccurredOn
			} else {
				var obs exchange.Observation
				if input.QuoteToken != nil {
					obs, e = s.verifyQuote(*input.QuoteToken, userID, v.Currency, target, v.OccurredOn, reportingRevision)
				} else if v.Currency == target {
					obs = exchange.Observation{Rate: "1", RequestedDate: v.OccurredOn, EffectiveDate: v.OccurredOn, Source: "identity"}
				} else {
					e = apperrors.New(apperrors.Validation, "A confirmed exchange quote or manual rate is required.")
				}
				if e != nil {
					return models.JournalPrepared{}, e
				}
				rate, source, requested, effective = obs.Rate, obs.Source, obs.RequestedDate, obs.EffectiveDate
				provenance = obs.Provenance
			}
			if v.Currency == target && rate != "1" {
				return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Same-currency rate must be 1.")
			}
			v.Conversion = models.ConversionSnapshot{SourceCurrency: v.Currency, TargetCurrency: target, Rate: rate, RequestedDate: requested, EffectiveDate: effective, Source: source, Provenance: provenance}
		}
		if changedSnapshot {
			converted, e := convertSnapshot(v.Amount, v.Conversion)
			if e != nil {
				return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Conversion exceeds supported precision or range.")
			}
			v.Conversion.ConvertedAmount = converted
		}
		v.Conversion.SourceAmount = v.Amount
		v.Conversion.SourcePrecision = p
		if current != nil && v.Amount == current.Amount && snapshotEqual(v.Conversion, current.Conversion) {
			changedSnapshot = false
		}
		return models.JournalPrepared{Record: v, SnapshotChanged: changedSnapshot}, nil
	})
	return out, translateStoreError(err, "Record")
}

func deferredSnapshot(currency, target, date string, request models.DeferredConversion) (models.ConversionSnapshot, error) {
	value := models.ConversionSnapshot{SourceCurrency: currency, TargetCurrency: target, RequestedDate: date}
	if request.Rate == nil && request.EffectiveDate == nil {
		value.Status, value.Source = models.ConversionMissing, "unavailable"
		return value, nil
	}
	if request.Rate == nil || request.EffectiveDate == nil || strings.ContainsAny(*request.Rate, "eE") {
		return value, apperrors.New(apperrors.Validation, "A cached exchange rate requires a positive rate and its observation date.")
	}
	rate, rateErr := money.NormalizeRate(*request.Rate)
	_, dateErr := time.Parse("2006-01-02", *request.EffectiveDate)
	if rateErr != nil || dateErr != nil {
		return value, apperrors.New(apperrors.Validation, "Invalid cached exchange rate or observation date.")
	}
	value.Status, value.Source = models.ConversionProvisional, "cached"
	value.Rate, value.EffectiveDate = rate, *request.EffectiveDate
	return value, nil
}

func convertSnapshot(amount string, conversion models.ConversionSnapshot) (string, error) {
	if conversion.Status == models.ConversionMissing {
		precision, ok := money.Precision(conversion.TargetCurrency)
		if !ok {
			return "", fmt.Errorf("invalid reporting currency")
		}
		return money.FormatUnits(new(big.Int), precision), nil
	}
	return money.Convert(amount, conversion.SourceCurrency, conversion.TargetCurrency, conversion.Rate)
}

func (s *Service) ReconcileJournalRate(ctx context.Context, userID, id int64, tag string) (models.JournalRecord, error) {
	record, err := s.JournalDetail(ctx, userID, id)
	if err != nil {
		return record, err
	}
	if record.ETag != tag {
		return record, apperrors.New(apperrors.PreconditionFailed, "The record has changed. Reload and retry.")
	}
	if record.Conversion.Status == "" {
		return record, nil
	}
	account, err := s.Account(ctx, userID)
	if err != nil {
		return record, err
	}
	loc, err := time.LoadLocation(account.Preferences.Timezone)
	if err != nil {
		return record, err
	}
	target := account.Preferences.MainCurrency
	observation, err := s.fx.ResolveForReconciliation(ctx, record.Currency, target, record.OccurredOn, time.Now().In(loc).Format("2006-01-02"))
	if err != nil {
		// The source amount and any provisional conversion are already persisted.
		return record, nil
	}
	out, err := s.repo.JournalMutation(ctx, userID, "", nil, models.JournalAction{Operation: "reconcile-rate", ID: id, ETag: tag},
		func(current *models.JournalRecord, lockedTarget, _ string, _ int64) (models.JournalPrepared, error) {
			if lockedTarget != target || current.Conversion.Status == "" {
				return models.JournalPrepared{}, apperrors.New(apperrors.PreconditionFailed, "The exchange rate context changed. Reload and retry.")
			}
			result := *current
			converted, err := money.Convert(result.Amount, result.Currency, lockedTarget, observation.Rate)
			if err != nil {
				return models.JournalPrepared{}, apperrors.New(apperrors.Validation, "Conversion exceeds supported precision or range.")
			}
			result.Conversion = models.ConversionSnapshot{
				SourceCurrency: result.Currency, SourceAmount: result.Amount, SourcePrecision: current.Conversion.SourcePrecision,
				TargetCurrency: lockedTarget, Rate: observation.Rate, RequestedDate: observation.RequestedDate,
				EffectiveDate: observation.EffectiveDate, Source: observation.Source, Provenance: observation.Provenance,
				ConvertedAmount: converted,
			}
			return models.JournalPrepared{Record: result, SnapshotChanged: true}, nil
		})
	if err != nil {
		return record, translateStoreError(err, "Record")
	}
	return *out.Record, nil
}

func (s *Service) JournalList(ctx context.Context, userID int64, filter models.JournalFilters, limit int, cursor string) (models.JournalPage, error) {
	if filter.Type != "all" && filter.Type != "income" && filter.Type != "expense" {
		return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid record type.")
	}
	if filter.Sort != "occurred_on" && filter.Sort != "created_at" && filter.Sort != "updated_at" {
		return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid sort.")
	}
	if filter.Direction != "asc" && filter.Direction != "desc" || limit < 1 || limit > 1000 {
		return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid sort direction or limit.")
	}
	if err := validateDateRange(filter.DateFrom, filter.DateTo); err != nil {
		return models.JournalPage{}, err
	}
	for _, date := range []string{filter.CreatedFrom, filter.CreatedTo} {
		if date != "" {
			if _, err := time.Parse(time.RFC3339, date); err != nil {
				return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid creation timestamp.")
			}
		}
	}
	if filter.CreatedFrom != "" && filter.CreatedTo != "" {
		a, _ := time.Parse(time.RFC3339, filter.CreatedFrom)
		b, _ := time.Parse(time.RFC3339, filter.CreatedTo)
		if a.After(b) {
			return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid creation range.")
		}
	}
	if filter.Currency != "" {
		if _, ok := money.Precision(filter.Currency); !ok {
			return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid currency.")
		}
	}
	if filter.Subtree && filter.CategoryID == nil {
		return models.JournalPage{}, apperrors.New(apperrors.Validation, "Subtree requires a category.")
	}
	if utf8.RuneCountInString(filter.Description) > 128 {
		return models.JournalPage{}, apperrors.New(apperrors.Validation, "Description filter is too long.")
	}
	var minAmount, maxAmount *big.Rat
	var err error
	if filter.AmountMin != "" {
		minAmount, err = parseFilterAmount(filter.AmountMin)
		if err != nil {
			return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid amount filter.")
		}
	}
	if filter.AmountMax != "" {
		maxAmount, err = parseFilterAmount(filter.AmountMax)
		if err != nil {
			return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid amount filter.")
		}
	}
	if minAmount != nil && maxAmount != nil && minAmount.Cmp(maxAmount) > 0 {
		return models.JournalPage{}, apperrors.New(apperrors.Validation, "Invalid amount range.")
	}

	page, err := s.repo.JournalList(ctx, userID, filter, limit, cursor)
	return page, translateStoreError(err, "Records")
}

// snapshotEqual compares JSON provenance structurally while preserving number text.
func snapshotEqual(a, b models.ConversionSnapshot) bool {
	ar, br := a.Provenance, b.Provenance
	a.Provenance = nil
	b.Provenance = nil
	if !reflect.DeepEqual(a, b) {
		return false
	}
	if len(ar) == 0 || string(ar) == "null" {
		return len(br) == 0 || string(br) == "null"
	}
	if len(br) == 0 || string(br) == "null" {
		return false
	}
	var av, bv any
	ad := json.NewDecoder(bytes.NewReader(ar))
	bd := json.NewDecoder(bytes.NewReader(br))
	ad.UseNumber()
	bd.UseNumber()
	return ad.Decode(&av) == nil && bd.Decode(&bv) == nil && jsonValueEqual(av, bv)
}

func parseFilterAmount(value string) (*big.Rat, error) {
	parts := strings.Split(value, ".")
	if len(parts) > 2 || parts[0] == "" || len(strings.TrimLeft(parts[0], "0")) > 38 {
		return nil, fmt.Errorf("invalid decimal")
	}
	if len(parts) == 2 && (parts[1] == "" || len(parts[1]) > 3) {
		return nil, fmt.Errorf("invalid decimal")
	}
	for _, p := range parts {
		for _, r := range p {
			if r < '0' || r > '9' {
				return nil, fmt.Errorf("invalid decimal")
			}
		}
	}
	n, ok := new(big.Rat).SetString(value)
	if !ok {
		return nil, fmt.Errorf("invalid decimal")
	}
	return n, nil
}

func jsonValueEqual(a, b any) bool {
	switch x := a.(type) {
	case json.Number:
		y, ok := b.(json.Number)
		if !ok {
			return false
		}
		xr, xok := new(big.Rat).SetString(string(x))
		yr, yok := new(big.Rat).SetString(string(y))
		return xok && yok && xr.Cmp(yr) == 0
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for k, v := range x {
			w, ok := y[k]
			if !ok || !jsonValueEqual(v, w) {
				return false
			}
		}
		return true
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !jsonValueEqual(x[i], y[i]) {
				return false
			}
		}
		return true
	default:
		return reflect.DeepEqual(a, b)
	}
}
