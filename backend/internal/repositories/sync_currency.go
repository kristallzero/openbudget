package repositories

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
)

// ApplySyncCurrency changes the reporting currency and appends its conversions
// in the same transaction. The history fingerprint covers all reviewed records.
func (r *Repository) ApplySyncCurrency(ctx context.Context, userID int64, key string, fingerprint []byte, change models.SyncCurrencyChange,
	prepare func(models.JournalRecord, models.SyncCurrencyRate) (models.ConversionSnapshot, error),
) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var currency string
	if err = tx.QueryRow(ctx, `SELECT main_currency FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&currency); err != nil {
		return err
	}
	var previous []byte
	err = tx.QueryRow(ctx, `SELECT fingerprint FROM idempotency_results WHERE user_id=$1 AND key=$2`, userID, key).Scan(&previous)
	if err == nil {
		if !bytes.Equal(previous, fingerprint) {
			return apperrors.New(apperrors.IdempotencyConflict, "Idempotency key was already used for a different request.")
		}
		return nil
	}
	if err != pgx.ErrNoRows {
		return err
	}
	stale := apperrors.New(apperrors.PreconditionFailed, "The main currency or transaction history changed. Review the conversion again.")
	if currency != change.SourceCurrency {
		return stale
	}
	rows, err := tx.Query(ctx, journalSelect+` WHERE r.user_id=$1 ORDER BY r.id`, userID)
	if err != nil {
		return err
	}
	records, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (models.JournalRecord, error) { return scanJournal(row) })
	if err != nil {
		return err
	}
	revision := sha256.New()
	for _, record := range records {
		fmt.Fprintf(revision, "%d:%s\n", record.ID, record.ETag)
	}
	if hex.EncodeToString(revision.Sum(nil)) != change.RecordRevision {
		return stale
	}
	rates := make(map[int64]models.SyncCurrencyRate, len(change.Rates))
	for _, rate := range change.Rates {
		if _, exists := rates[rate.ID]; exists {
			return apperrors.New(apperrors.Validation, "Specify at most one rate per transaction.")
		}
		rates[rate.ID] = rate
	}
	targetPrecision, _ := money.Precision(change.TargetCurrency)
	for _, record := range records {
		rate := rates[record.ID]
		delete(rates, record.ID)
		snapshot, err := prepare(record, rate)
		if err != nil {
			return err
		}
		converted, err := money.ParseUnits(snapshot.ConvertedAmount, targetPrecision, false)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO record_conversion_snapshots
			(record_id,source_currency,source_amount_minor,source_precision,target_currency,rate,requested_date,effective_date,source,converted_minor,status)
			SELECT id,currency,amount_minor,$2,$3,NULLIF($4::text,'')::numeric,$5,NULLIF($6::text,'')::date,$7,$8,$9
			FROM records WHERE id=$1`,
			record.ID, snapshot.SourcePrecision, change.TargetCurrency, snapshot.Rate, snapshot.RequestedDate,
			snapshot.EffectiveDate, snapshot.Source, converted.String(), snapshot.Status); err != nil {
			return err
		}
	}
	if len(rates) != 0 {
		return apperrors.New(apperrors.Validation, "One or more rates do not match the reviewed transactions.")
	}
	if _, err = tx.Exec(ctx, `UPDATE users SET main_currency=$2,reporting_revision=reporting_revision+1,
		version=version+1,updated_at=now() WHERE id=$1`, userID, change.TargetCurrency); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO idempotency_results (user_id,key,fingerprint,response) VALUES ($1,$2,$3,'{}')`, userID, key, fingerprint); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
