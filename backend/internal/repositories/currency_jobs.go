package repositories

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"math/big"
)

type currencyPrepare func(models.JournalRecord, string, *string) (*models.ConversionSnapshot, error)

func loadCurrencyJob(ctx context.Context, tx pgx.Tx, userID int64, id string) (models.CurrencyJob, error) {
	var job models.CurrencyJob
	job.Rows = []models.CurrencyJobRow{}
	err := tx.QueryRow(ctx, `SELECT id::text,target_currency,status,version,history_revision,reporting_revision,created_at,updated_at FROM currency_jobs WHERE id=$1::uuid AND user_id=$2`, id, userID).Scan(&job.ID, &job.TargetCurrency, &job.Status, &job.Version, &job.HistoryRevision, &job.ReportingRevision, &job.CreatedAt, &job.UpdatedAt)
	if err != nil {
		return job, err
	}
	job.ETag = fmt.Sprintf("\"currency-job-%s-%d\"", job.ID, job.Version)
	var currentHistory, currentReporting int64
	if err = tx.QueryRow(ctx, `SELECT history_revision,reporting_revision FROM users WHERE id=$1`, userID).Scan(&currentHistory, &currentReporting); err != nil {
		return job, err
	}
	job.Stale = job.Status == "preparing" && (job.HistoryRevision != currentHistory || job.ReportingRevision != currentReporting)
	p, ok := money.Precision(job.TargetCurrency)
	if !ok {
		return job, fmt.Errorf("invalid target currency")
	}
	rows, err := tx.Query(ctx, `SELECT record_id,source_snapshot_id,proposal,manual_approval_required,approved FROM currency_job_rows WHERE job_id=$1::uuid ORDER BY record_id`, id)
	if err != nil {
		return job, err
	}
	type rowdata struct {
		id, snapshot    int64
		raw             []byte
		needs, approved bool
	}
	list := []rowdata{}
	for rows.Next() {
		var d rowdata
		if err = rows.Scan(&d.id, &d.snapshot, &d.raw, &d.needs, &d.approved); err != nil {
			rows.Close()
			return job, err
		}
		list = append(list, d)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return job, err
	}
	incomes, expenses := new(big.Int), new(big.Int)
	for _, d := range list {
		record, e := scanJournal(tx.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2`, userID, d.id))
		if e != nil {
			return job, e
		}
		row := models.CurrencyJobRow{RecordID: d.id, SourceSnapshotID: d.snapshot, Record: record, ManualApprovalRequired: d.needs, Approved: d.approved}
		if len(d.raw) > 0 && string(d.raw) != "null" {
			var proposal models.ConversionSnapshot
			if e = json.Unmarshal(d.raw, &proposal); e != nil {
				return job, e
			}
			row.Proposal = &proposal
			n, e := money.ParseUnits(proposal.ConvertedAmount, p, false)
			if e != nil {
				return job, e
			}
			if record.Type == models.Income {
				incomes.Add(incomes, n)
			} else {
				expenses.Add(expenses, n)
			}
		} else {
			job.MissingCount++
		}
		if d.needs && !d.approved {
			job.ApprovalCount++
		}
		job.Rows = append(job.Rows, row)
	}
	job.Income = money.FormatUnits(incomes, p)
	job.Expense = money.FormatUnits(expenses, p)
	job.Net = money.FormatUnits(new(big.Int).Sub(incomes, expenses), p)
	return job, nil
}
func (r *Repository) CurrencyJob(ctx context.Context, userID int64, id string) (models.CurrencyJob, error) {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return models.CurrencyJob{}, err
	}
	defer tx.Rollback(ctx)
	out, err := loadCurrencyJob(ctx, tx, userID, id)
	if err != nil {
		return out, err
	}
	err = tx.Commit(ctx)
	return out, err
}
func (r *Repository) CurrencyJobMutation(ctx context.Context, userID int64, key string, fingerprint []byte, action models.CurrencyJobAction, prepare func(models.JournalRecord, string, *string) (*models.ConversionSnapshot, error)) (models.CurrencyJob, error) {
	var out models.CurrencyJob
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	var history, reporting int64
	var currentCurrency string
	if err = tx.QueryRow(ctx, `SELECT history_revision,reporting_revision,main_currency FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&history, &reporting, &currentCurrency); err != nil {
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
		if _, ok := money.Precision(action.Target); !ok {
			return out, apperrors.New(apperrors.Validation, "Unsupported target currency.")
		}
		if action.Target == currentCurrency {
			return out, apperrors.New(apperrors.Validation, "Target currency is already active.")
		}
		err = tx.QueryRow(ctx, `INSERT INTO currency_jobs(user_id,target_currency,history_revision,reporting_revision) VALUES($1,$2,$3,$4) RETURNING id::text`, userID, action.Target, history, reporting).Scan(&action.ID)
		if err != nil {
			return out, err
		}
	}
	job, err := loadCurrencyJob(ctx, tx, userID, action.ID)
	if err != nil {
		return out, err
	}
	if action.Operation != "create" && action.ETag != job.ETag {
		return out, apperrors.New(apperrors.PreconditionFailed, "Currency preview has changed. Reload and retry.")
	}
	if job.Status != "preparing" {
		return out, apperrors.New(apperrors.Conflict, "Currency job is no longer editable.")
	}
	switch action.Operation {
	case "create", "refresh":
		if job.ReportingRevision != reporting {
			return out, apperrors.New(apperrors.Conflict, "The main currency has changed. Create a new preview.")
		}
		rows, e := tx.Query(ctx, `SELECT r.id,s.id FROM records r JOIN LATERAL (SELECT id FROM record_conversion_snapshots WHERE record_id=r.id ORDER BY id DESC LIMIT 1) s ON true WHERE r.user_id=$1 ORDER BY r.id`, userID)
		if e != nil {
			return out, e
		}
		type pair struct{ id, snapshot int64 }
		pairs := []pair{}
		for rows.Next() {
			var p pair
			if e = rows.Scan(&p.id, &p.snapshot); e != nil {
				rows.Close()
				return out, e
			}
			pairs = append(pairs, p)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return out, e
		}
		existing := map[int64]models.CurrencyJobRow{}
		for _, row := range job.Rows {
			existing[row.RecordID] = row
		}
		for _, pair := range pairs {
			if prior, ok := existing[pair.id]; ok && prior.SourceSnapshotID == pair.snapshot && prior.Proposal != nil {
				continue
			}
			record, e := scanJournal(tx.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2`, userID, pair.id))
			if e != nil {
				return out, e
			}
			proposal, e := prepare(record, job.TargetCurrency, nil)
			if e != nil {
				return out, e
			}
			var raw []byte
			if proposal != nil {
				raw, e = json.Marshal(proposal)
				if e != nil {
					return out, e
				}
			}
			needs := record.Conversion.Source == "manual" || record.Conversion.Source == "imported"
			_, e = tx.Exec(ctx, `INSERT INTO currency_job_rows(job_id,record_id,source_snapshot_id,proposal,manual_approval_required,approved) VALUES($1::uuid,$2,$3,$4,$5,false) ON CONFLICT(job_id,record_id) DO UPDATE SET source_snapshot_id=EXCLUDED.source_snapshot_id,proposal=EXCLUDED.proposal,manual_approval_required=EXCLUDED.manual_approval_required,approved=false`, job.ID, pair.id, pair.snapshot, raw, needs)
			if e != nil {
				return out, e
			}
		}
		if _, err = tx.Exec(ctx, `UPDATE currency_jobs SET history_revision=$2,version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID, history); err != nil {
			return out, err
		}
	case "resolve":
		if action.ManualRate == nil && action.Approve == nil {
			return out, apperrors.New(apperrors.Validation, "A rate or approval is required.")
		}
		var sourceSnapshot int64
		var existingProposal []byte
		var need, approved bool
		err = tx.QueryRow(ctx, `SELECT source_snapshot_id,proposal,manual_approval_required,approved FROM currency_job_rows WHERE job_id=$1::uuid AND record_id=$2`, job.ID, action.RecordID).Scan(&sourceSnapshot, &existingProposal, &need, &approved)
		if err != nil {
			return out, err
		}
		record, e := scanJournal(tx.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2`, userID, action.RecordID))
		if e != nil {
			return out, e
		}
		var latest int64
		if e = tx.QueryRow(ctx, `SELECT id FROM record_conversion_snapshots WHERE record_id=$1 ORDER BY id DESC LIMIT 1`, record.ID).Scan(&latest); e != nil {
			return out, e
		}
		if latest != sourceSnapshot {
			return out, apperrors.New(apperrors.Conflict, "Record changed. Refresh the preview.")
		}
		if action.ManualRate != nil {
			proposal, e := prepare(record, job.TargetCurrency, action.ManualRate)
			if e != nil {
				return out, e
			}
			existingProposal, e = json.Marshal(proposal)
			if e != nil {
				return out, e
			}
			approved = false
			need = true
		}
		if action.Approve != nil {
			if *action.Approve && (len(existingProposal) == 0 || string(existingProposal) == "null") {
				return out, apperrors.New(apperrors.Validation, "Resolve the rate before approval.")
			}
			approved = *action.Approve
		}
		_, err = tx.Exec(ctx, `UPDATE currency_job_rows SET proposal=$3,approved=$4,manual_approval_required=$5 WHERE job_id=$1::uuid AND record_id=$2`, job.ID, action.RecordID, existingProposal, approved, need)
		if err != nil {
			return out, err
		}
		if _, err = tx.Exec(ctx, `UPDATE currency_jobs SET version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID); err != nil {
			return out, err
		}
	case "apply":
		if job.HistoryRevision != history || job.ReportingRevision != reporting {
			return out, apperrors.New(apperrors.Conflict, "History or main currency changed. Refresh the preview.")
		}
		if job.MissingCount > 0 || job.ApprovalCount > 0 {
			return out, apperrors.New(apperrors.Validation, "Resolve all rates and approvals before applying.")
		}
		for _, row := range job.Rows {
			var latest int64
			if err = tx.QueryRow(ctx, `SELECT id FROM record_conversion_snapshots WHERE record_id=$1 ORDER BY id DESC LIMIT 1`, row.RecordID).Scan(&latest); err != nil {
				return out, err
			}
			if latest != row.SourceSnapshotID {
				return out, apperrors.New(apperrors.Conflict, "Record snapshots changed. Refresh the preview.")
			}
			p := row.Proposal
			precision, _ := money.Precision(p.TargetCurrency)
			amount, e := money.ParseUnits(p.ConvertedAmount, precision, false)
			if e != nil {
				return out, e
			}
			sourceAmount, e := money.ParseUnits(p.SourceAmount, p.SourcePrecision, true)
			if e != nil {
				return out, e
			}
			_, err = tx.Exec(ctx, `INSERT INTO record_conversion_snapshots(record_id,source_currency,source_amount_minor,source_precision,target_currency,rate,requested_date,effective_date,source,provenance,converted_minor) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, row.RecordID, p.SourceCurrency, sourceAmount.String(), p.SourcePrecision, p.TargetCurrency, p.Rate, p.RequestedDate, p.EffectiveDate, p.Source, p.Provenance, amount.String())
			if err != nil {
				return out, err
			}
		}
		if _, err = tx.Exec(ctx, `UPDATE users SET main_currency=$2,reporting_revision=reporting_revision+1,version=version+1,updated_at=now() WHERE id=$1`, userID, job.TargetCurrency); err != nil {
			return out, err
		}
		if _, err = tx.Exec(ctx, `UPDATE currency_jobs SET status='applied',version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID); err != nil {
			return out, err
		}
	case "cancel":
		if _, err = tx.Exec(ctx, `UPDATE currency_jobs SET status='cancelled',version=version+1,updated_at=now() WHERE id=$1::uuid`, job.ID); err != nil {
			return out, err
		}
	default:
		return out, apperrors.New(apperrors.Validation, "Invalid currency operation.")
	}
	out, err = loadCurrencyJob(ctx, tx, userID, job.ID)
	if err != nil {
		return out, err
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

func (r *Repository) CurrencyJobIDByKey(ctx context.Context, userID int64, key string) (string, error) {
	var raw []byte
	err := r.pool.QueryRow(ctx, `SELECT response FROM idempotency_results WHERE user_id=$1 AND key=$2`, userID, key).Scan(&raw)
	if err != nil {
		return "", err
	}
	var receipt struct {
		ID             string `json:"id"`
		TargetCurrency string `json:"target_currency"`
	}
	if json.Unmarshal(raw, &receipt) != nil || receipt.ID == "" || receipt.TargetCurrency == "" {
		return "", pgx.ErrNoRows
	}
	return receipt.ID, nil
}
