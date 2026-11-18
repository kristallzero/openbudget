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
	"time"
)

const journalSelect = `SELECT r.id,c.id,c.name,r.record_type,r.occurred_on,r.amount_minor::text,r.currency,r.description,r.created_at,r.updated_at,r.version,r.position,u.reporting_revision,s.source_currency,s.source_amount_minor::text,s.source_precision,s.target_currency,s.rate::text,s.requested_date,s.effective_date,s.source,s.status,s.provenance,s.converted_minor::text FROM records r JOIN categories c ON c.id=r.category_id JOIN users u ON u.id=r.user_id JOIN LATERAL (SELECT * FROM record_conversion_snapshots WHERE record_id=r.id ORDER BY id DESC LIMIT 1) s ON true `

func scanJournal(row pgx.Row) (models.JournalRecord, error) {
	var r models.JournalRecord
	var occurred, requested time.Time
	var effective *time.Time
	var rate *string
	var minor, sourceMinor, converted string
	var reportingRevision int64
	err := row.Scan(&r.ID, &r.Category.ID, &r.Category.Name, &r.Type, &occurred, &minor, &r.Currency, &r.Description, &r.CreatedAt, &r.UpdatedAt, &r.Version, &r.Position, &reportingRevision, &r.Conversion.SourceCurrency, &sourceMinor, &r.Conversion.SourcePrecision, &r.Conversion.TargetCurrency, &rate, &requested, &effective, &r.Conversion.Source, &r.Conversion.Status, &r.Conversion.Provenance, &converted)
	if err != nil {
		return r, err
	}
	p, ok := money.Precision(r.Currency)
	if !ok {
		return r, fmt.Errorf("invalid stored currency")
	}
	units, err := money.ParseUnits(minor, 0, false)
	if err != nil {
		return r, err
	}
	r.Amount = money.FormatUnits(units, p)
	sourceUnits, e := money.ParseUnits(sourceMinor, 0, true)
	if e != nil {
		return r, e
	}
	r.Conversion.SourceAmount = money.FormatUnits(sourceUnits, r.Conversion.SourcePrecision)
	p, ok = money.Precision(r.Conversion.TargetCurrency)
	if !ok {
		return r, fmt.Errorf("invalid stored reporting currency")
	}
	units, err = money.ParseUnits(converted, 0, false)
	if err != nil {
		return r, err
	}
	r.Conversion.ConvertedAmount = money.FormatUnits(units, p)
	if rate != nil {
		r.Conversion.Rate, err = money.NormalizeRate(*rate)
		if err != nil {
			return r, err
		}
	}
	if effective != nil {
		r.Conversion.EffectiveDate = effective.Format("2006-01-02")
	}
	r.OccurredOn = occurred.Format("2006-01-02")
	r.Conversion.RequestedDate = requested.Format("2006-01-02")
	r.ETag = fmt.Sprintf("\"record-%d-%d-%d\"", r.ID, r.Version, reportingRevision)
	return r, nil
}
func (r *Repository) JournalDetail(ctx context.Context, userID, id int64) (models.JournalRecord, error) {
	return scanJournal(r.pool.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2`, userID, id))
}
func (r *Repository) JournalMutation(ctx context.Context, userID int64, key string, fingerprint []byte, action models.JournalAction, prepare func(*models.JournalRecord, string, string, int64) (models.JournalPrepared, error)) (models.JournalOutcome, error) {
	var out models.JournalOutcome
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	var target, timezone string
	var orderRevision, reportingRevision int64
	if err = tx.QueryRow(ctx, `SELECT main_currency,timezone,record_order_revision,reporting_revision FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&target, &timezone, &orderRevision, &reportingRevision); err != nil {
		return out, err
	}
	if key != "" {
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
	}
	var current *models.JournalRecord
	if action.Operation != "create" {
		v, e := scanJournal(tx.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2 FOR UPDATE OF r`, userID, action.ID))
		if e != nil {
			return out, e
		}
		if v.ETag != action.ETag {
			return out, apperrors.New(apperrors.PreconditionFailed, "The record has changed. Reload and retry.")
		}
		current = &v
	}
	if action.Operation == "move" {
		moved, revision, moveErr := moveJournal(ctx, tx, userID, *current, action.Move, orderRevision)
		if moveErr != nil {
			return out, moveErr
		}
		out.Record = &moved
		out.OrderRevision = fmt.Sprintf("\"record-order-%d\"", revision)
	} else if action.Operation == "delete" {
		if _, err = tx.Exec(ctx, `DELETE FROM records WHERE user_id=$1 AND id=$2`, userID, action.ID); err != nil {
			return out, err
		}
		out.Deleted = true
		if _, err = tx.Exec(ctx, `UPDATE users SET history_revision=history_revision+1,record_order_revision=record_order_revision+1 WHERE id=$1`, userID); err != nil {
			return out, err
		}
	} else {
		prepared, e := prepare(current, target, timezone, reportingRevision)
		if e != nil {
			return out, e
		}
		v := prepared.Record
		var typ models.RecordType
		var name string
		if err = tx.QueryRow(ctx, `SELECT record_type,name FROM categories WHERE user_id=$1 AND id=$2`, userID, v.Category.ID).Scan(&typ, &name); err != nil {
			return out, err
		}
		if current != nil && typ != current.Type {
			return out, apperrors.New(apperrors.Validation, "Record type is immutable.")
		}
		v.Type = typ
		v.Category.Name = name
		precision, _ := money.Precision(v.Currency)
		units, e := money.ParseUnits(v.Amount, precision, true)
		if e != nil {
			return out, e
		}
		if current == nil {
			err = tx.QueryRow(ctx, `INSERT INTO records(user_id,category_id,record_type,occurred_on,amount_minor,currency,description,position) SELECT $1,$2,$3,$4,$5,$6,$7,COALESCE(MAX(position),0)+1 FROM records WHERE user_id=$1 AND occurred_on=$4::date RETURNING id`, userID, v.Category.ID, v.Type, v.OccurredOn, units.String(), v.Currency, v.Description).Scan(&v.ID)
			if err != nil {
				return out, err
			}
		} else {
			changed := current.Category.ID != v.Category.ID || current.OccurredOn != v.OccurredOn || current.Amount != v.Amount || current.Currency != v.Currency || !equalString(current.Description, v.Description) || prepared.SnapshotChanged
			if !changed {
				v = *current
			} else {
				dateChanged := current.OccurredOn != v.OccurredOn
				_, err = tx.Exec(ctx, `UPDATE records SET category_id=$3,occurred_on=$4,amount_minor=$5,currency=$6,description=$7,position=CASE WHEN $8 THEN (SELECT COALESCE(MAX(position),0)+1 FROM records WHERE user_id=$1 AND occurred_on=$4::date AND id<>$2) ELSE position END,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2`, userID, v.ID, v.Category.ID, v.OccurredOn, units.String(), v.Currency, v.Description, dateChanged)
				if err != nil {
					return out, err
				}
				if dateChanged {
					if _, err = tx.Exec(ctx, `UPDATE users SET record_order_revision=record_order_revision+1 WHERE id=$1`, userID); err != nil {
						return out, err
					}
				}
			}
			if !changed {
				prepared.SnapshotChanged = false
			} else {
				if _, err = tx.Exec(ctx, `UPDATE users SET history_revision=history_revision+1 WHERE id=$1`, userID); err != nil {
					return out, err
				}
			}
		}
		if current == nil || prepared.SnapshotChanged {
			p, _ := money.Precision(v.Conversion.TargetCurrency)
			converted, e := money.ParseUnits(v.Conversion.ConvertedAmount, p, false)
			if e != nil {
				return out, e
			}
			_, err = tx.Exec(ctx, `INSERT INTO record_conversion_snapshots(record_id,source_currency,source_amount_minor,source_precision,target_currency,rate,requested_date,effective_date,source,provenance,converted_minor,status) VALUES($1,$2,$3,$4,$5,NULLIF($6::text,'')::numeric,$7,NULLIF($8::text,'')::date,$9,$10,$11,$12)`, v.ID, v.Conversion.SourceCurrency, units.String(), precision, v.Conversion.TargetCurrency, v.Conversion.Rate, v.Conversion.RequestedDate, v.Conversion.EffectiveDate, v.Conversion.Source, v.Conversion.Provenance, converted.String(), v.Conversion.Status)
			if err != nil {
				return out, err
			}
		}
		if current == nil {
			if _, err = tx.Exec(ctx, `UPDATE users SET history_revision=history_revision+1,record_order_revision=record_order_revision+1 WHERE id=$1`, userID); err != nil {
				return out, err
			}
		}
		v, err = scanJournal(tx.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2`, userID, v.ID))
		if err != nil {
			return out, err
		}
		out.Record = &v
	}
	if key != "" {
		raw, err := json.Marshal(out)
		if err != nil {
			return out, err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO idempotency_results(user_id,key,fingerprint,response) VALUES($1,$2,$3,$4)`, userID, key, fingerprint, raw); err != nil {
			return out, err
		}
	}
	err = tx.Commit(ctx)
	return out, err
}
func equalString(a, b *string) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

func moveJournal(ctx context.Context, tx pgx.Tx, userID int64, current models.JournalRecord, move models.JournalMove, revision int64) (models.JournalRecord, int64, error) {
	if move.OrderRevision != fmt.Sprintf("\"record-order-%d\"", revision) {
		return current, revision, apperrors.New(apperrors.PreconditionFailed, "Record order changed. Reload and retry.")
	}
	if _, err := time.Parse("2006-01-02", move.OccurredOn); err != nil {
		return current, revision, apperrors.New(apperrors.Validation, "Invalid destination date.")
	}
	if move.BeforeID != nil && move.AfterID != nil {
		return current, revision, apperrors.New(apperrors.Validation, "Specify at most one anchor.")
	}
	rows, err := tx.Query(ctx, `SELECT id FROM records WHERE user_id=$1 AND occurred_on=$2::date ORDER BY position,id`, userID, move.OccurredOn)
	if err != nil {
		return current, revision, err
	}
	ids := []int64{}
	oldIndex := -1
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return current, revision, err
		}
		if id == current.ID {
			oldIndex = len(ids)
		} else {
			ids = append(ids, id)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return current, revision, err
	}
	index := len(ids)
	anchor := move.BeforeID
	if anchor == nil {
		anchor = move.AfterID
	}
	if anchor != nil {
		index = -1
		for i, id := range ids {
			if id == *anchor {
				index = i
				if move.AfterID != nil {
					index++
				}
				break
			}
		}
		if index < 0 {
			return current, revision, apperrors.New(apperrors.Validation, "Anchor must belong to the destination day.")
		}
	}
	dateChanged := move.OccurredOn != current.OccurredOn
	if dateChanged || oldIndex != index {
		ids = append(ids, 0)
		copy(ids[index+1:], ids[index:])
		ids[index] = current.ID
		for i, id := range ids {
			if id == current.ID && dateChanged {
				_, err = tx.Exec(ctx, `UPDATE records SET occurred_on=$3,position=$4,version=version+1,updated_at=now() WHERE user_id=$1 AND id=$2`, userID, id, move.OccurredOn, i+1)
			} else {
				_, err = tx.Exec(ctx, `UPDATE records SET position=$3 WHERE user_id=$1 AND id=$2`, userID, id, i+1)
			}
			if err != nil {
				return current, revision, err
			}
		}
		revision++
		_, err = tx.Exec(ctx, `UPDATE users SET record_order_revision=$2,history_revision=history_revision+CASE WHEN $3 THEN 1 ELSE 0 END WHERE id=$1`, userID, revision, dateChanged)
		if err != nil {
			return current, revision, err
		}
		current, err = scanJournal(tx.QueryRow(ctx, journalSelect+` WHERE r.user_id=$1 AND r.id=$2`, userID, current.ID))
		if err != nil {
			return current, revision, err
		}
	}
	return current, revision, nil
}
