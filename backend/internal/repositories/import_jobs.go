package repositories

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"strconv"
	"strings"
)

// The committed validation report is an immutable snapshot of the review,
// stored with the result in the same transaction as the imported records.
// Re-evaluating after commit would classify the newly inserted IDs as known.
type storedImportResult struct {
	models.ImportResult
	Rows           []models.ImportRowPreview `json:"preview_rows"`
	ValidCount     int                       `json:"valid_count"`
	InvalidCount   int                       `json:"invalid_count"`
	CandidateCount int                       `json:"candidate_count"`
	KnownCount     int                       `json:"known_count"`
}

func (r *Repository) ImportJob(ctx context.Context, userID int64, id string, prepare func(models.ImportRowPreview, string, *string) (*models.ConversionSnapshot, error)) (models.ImportJob, error) {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return models.ImportJob{}, err
	}
	defer tx.Rollback(ctx)
	job, err := loadImport(ctx, tx, userID, id)
	if err != nil {
		return job, err
	}
	if job.Status == "draft" {
		if err = evaluateImport(ctx, tx, userID, &job, prepare); err != nil {
			return job, apperrors.New(apperrors.Validation, err.Error())
		}
	}
	err = tx.Commit(ctx)
	return job, err
}
func (r *Repository) ImportMutation(ctx context.Context, userID int64, key string, fingerprint []byte, action models.ImportAction, prepare func(models.ImportRowPreview, string, *string) (*models.ConversionSnapshot, error)) (models.ImportJob, error) {
	var out models.ImportJob
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	var history, categoryRevision, reportingRevision int64
	if err = tx.QueryRow(ctx, `SELECT history_revision,category_order_revision,reporting_revision FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&history, &categoryRevision, &reportingRevision); err != nil {
		return out, err
	}
	var oldfp, receipt []byte
	err = tx.QueryRow(ctx, `SELECT fingerprint,response FROM idempotency_results WHERE user_id=$1 AND key=$2`, userID, key).Scan(&oldfp, &receipt)
	if err == nil {
		if !bytes.Equal(oldfp, fingerprint) {
			return out, apperrors.New(apperrors.IdempotencyConflict, "Idempotency key was already used for a different request.")
		}
		err = json.Unmarshal(receipt, &out)
		return out, err
	}
	if err != pgx.ErrNoRows {
		return out, err
	}
	if action.Operation == "create" {
		table, e := json.Marshal(action.Table)
		if e != nil {
			return out, e
		}
		err = tx.QueryRow(ctx, `INSERT INTO import_jobs(user_id,source_format,source_table,history_revision,category_revision,reporting_revision) VALUES($1,$2,$3,$4,$5,$6) RETURNING id::text`, userID, action.Format, table, history, categoryRevision, reportingRevision).Scan(&action.ID)
		if err != nil {
			return out, err
		}
	}
	job, err := loadImport(ctx, tx, userID, action.ID)
	if err != nil {
		return out, err
	}
	if action.Operation != "create" && action.ETag != job.ETag {
		return out, apperrors.New(apperrors.PreconditionFailed, "Import preview changed. Reload and retry.")
	}
	if job.Status != "draft" {
		return out, apperrors.New(apperrors.Conflict, "Import is no longer editable.")
	}
	switch action.Operation {
	case "create":
	case "configure":
		if action.Configuration == nil {
			return out, apperrors.New(apperrors.Validation, "Import mapping is required.")
		}
		raw, e := json.Marshal(action.Configuration)
		if e != nil {
			return out, e
		}
		if _, err = tx.Exec(ctx, `UPDATE import_jobs SET configuration=$2,history_revision=$3,category_revision=$4,reporting_revision=$5,version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID, raw, history, categoryRevision, reportingRevision); err != nil {
			return out, err
		}
	case "cancel":
		if _, err = tx.Exec(ctx, `UPDATE import_jobs SET status='cancelled',version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID); err != nil {
			return out, err
		}
	case "commit":
		if job.Configuration == nil {
			return out, apperrors.New(apperrors.Validation, "Configure the import first.")
		}
		if job.Stale {
			return out, apperrors.New(apperrors.Conflict, "History, categories or main currency changed. Review the preview again.")
		}
		if err = evaluateImport(ctx, tx, userID, &job, prepare); err != nil {
			return out, apperrors.New(apperrors.Validation, err.Error())
		}
		if job.InvalidCount > 0 && !action.ConfirmPartial {
			return out, apperrors.New(apperrors.Validation, "Correct invalid rows or explicitly confirm partial import.")
		}
		if job.ValidCount == 0 && job.InvalidCount > 0 {
			return out, apperrors.New(apperrors.Validation, "No valid rows are available to import.")
		}
		result := models.ImportResult{}
		categoryChanged := false
		categoryCache := map[string]int64{}
		batch := &pgx.Batch{}
		for _, row := range job.Rows {
			switch row.Status {
			case "known":
				result.Skipped++
				continue
			case "invalid":
				result.Rejected++
				continue
			case "candidate":
				decision := job.Configuration.Decisions[strconv.Itoa(row.Number)]
				if decision == "skip" {
					result.Skipped++
					continue
				}
				if decision != "add" {
					return out, apperrors.New(apperrors.Validation, "Choose skip or add for every possible duplicate.")
				}
			}
			categoryID := int64(0)
			if row.TargetCategoryID != nil {
				categoryID = *row.TargetCategoryID
			} else {
				pathKey := string(row.RecordType) + "\x00" + strings.Join(row.CreatePath, "\x00")
				if cached, ok := categoryCache[pathKey]; ok {
					categoryID = cached
				} else {
					var parent *int64
					for depth, name := range row.CreatePath {
						var id int64
						var existingParent *int64
						e := tx.QueryRow(ctx, `SELECT id,parent_id FROM categories WHERE user_id=$1 AND record_type=$2 AND lower(name)=lower($3)`, userID, row.RecordType, name).Scan(&id, &existingParent)
						if e == nil {
							if !sameID(parent, existingParent) {
								return out, apperrors.New(apperrors.Conflict, "A category name exists in another path.")
							}
						} else if e == pgx.ErrNoRows {
							if depth >= 5 {
								return out, apperrors.New(apperrors.Validation, "Category nesting cannot exceed five levels.")
							}
							e = tx.QueryRow(ctx, `INSERT INTO categories(user_id,parent_id,record_type,name,position) SELECT $1,$2,$3,$4,COALESCE(MAX(position),0)+1 FROM categories WHERE user_id=$1 AND record_type=$3 AND parent_id IS NOT DISTINCT FROM $2 RETURNING id`, userID, parent, row.RecordType, name).Scan(&id)
							if e != nil {
								return out, e
							}
							categoryChanged = true
						} else {
							return out, e
						}
						parent = &id
					}
					if parent == nil {
						return out, apperrors.New(apperrors.Validation, "Category mapping is incomplete.")
					}
					categoryID = *parent
					categoryCache[pathKey] = categoryID
				}
			}
			precision, _ := money.Precision(row.Currency)
			units, e := money.ParseUnits(row.Amount, precision, true)
			if e != nil {
				return out, e
			}
			var description *string
			if row.Description != "" {
				description = &row.Description
			}
			snap := row.Conversion
			if snap == nil {
				return out, apperrors.New(apperrors.Validation, "Exchange rate is missing.")
			}
			targetPrecision, _ := money.Precision(snap.TargetCurrency)
			converted, e := money.ParseUnits(snap.ConvertedAmount, targetPrecision, false)
			if e != nil {
				return out, e
			}
			batch.Queue(`WITH inserted AS (
              INSERT INTO records(user_id,category_id,record_type,occurred_on,amount_minor,currency,description,position)
              SELECT $1,$2,$3,$4,$5,$6,$7,COALESCE(MAX(position),0)+1 FROM records WHERE user_id=$1 AND occurred_on=$4::date RETURNING id
            ), snapshot AS (
              INSERT INTO record_conversion_snapshots(record_id,source_currency,source_amount_minor,source_precision,target_currency,rate,requested_date,effective_date,source,provenance,converted_minor,status)
              SELECT id,$6,$5,$8,$9,NULLIF($10::text,'')::numeric,$11,NULLIF($12::text,'')::date,$13,$14,$15,$19 FROM inserted
            ) INSERT INTO record_provenance(record_id,user_id,source,source_account,source_id)
              SELECT id,$1,$16,$17,$18 FROM inserted WHERE $16<>''`, userID, categoryID, row.RecordType, row.OccurredOn, units.String(), row.Currency, description, precision, snap.TargetCurrency, snap.Rate, snap.RequestedDate, snap.EffectiveDate, snap.Source, snap.Provenance, converted.String(), row.Source, row.SourceAccount, row.SourceID, snap.Status)

			result.Added++
		}
		if result.Added > 0 {
			results := tx.SendBatch(ctx, batch)
			for i := 0; i < result.Added; i++ {
				if _, e := results.Exec(); e != nil {
					results.Close()
					return out, e
				}
			}
			if e := results.Close(); e != nil {
				return out, e
			}
		}

		if result.Added > 0 {
			_, err = tx.Exec(ctx, `UPDATE users SET history_revision=history_revision+1,record_order_revision=record_order_revision+1,category_order_revision=category_order_revision+CASE WHEN $2 THEN 1 ELSE 0 END WHERE id=$1`, userID, categoryChanged)
			if err != nil {
				return out, err
			}
		}
		raw, e := json.Marshal(storedImportResult{ImportResult: result, Rows: job.Rows, ValidCount: job.ValidCount, InvalidCount: job.InvalidCount, CandidateCount: job.CandidateCount, KnownCount: job.KnownCount})
		if e != nil {
			return out, e
		}
		if _, err = tx.Exec(ctx, `UPDATE import_jobs SET status='committed',result=$2,version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID, raw); err != nil {
			return out, err
		}
	default:
		return out, apperrors.New(apperrors.Validation, "Invalid import operation.")
	}
	out, err = loadImport(ctx, tx, userID, job.ID)
	if err != nil {
		return out, err
	}
	if out.Status == "draft" {
		if err = evaluateImport(ctx, tx, userID, &out, prepare); err != nil {
			return out, apperrors.New(apperrors.Validation, err.Error())
		}
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return out, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO idempotency_results(user_id,key,fingerprint,response) VALUES($1,$2,$3,$4)`, userID, key, fingerprint, raw); err != nil {
		return out, err
	}
	err = tx.Commit(ctx)
	return out, err
}

func (r *Repository) ImportIDByKey(ctx context.Context, userID int64, key string) (string, error) {
	var raw []byte
	err := r.pool.QueryRow(ctx, `SELECT response FROM idempotency_results WHERE user_id=$1 AND key=$2`, userID, key).Scan(&raw)
	if err != nil {
		return "", err
	}
	var receipt struct {
		ID           string `json:"id"`
		SourceFormat string `json:"source_format"`
	}
	if json.Unmarshal(raw, &receipt) != nil || receipt.ID == "" || receipt.SourceFormat == "" {
		return "", pgx.ErrNoRows
	}
	return receipt.ID, nil
}
