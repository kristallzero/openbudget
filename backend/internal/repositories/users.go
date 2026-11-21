package repositories

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

const userColumns = `id,email,theme,language,date_format,timezone,main_currency,record_sort,record_sort_direction,category_sort,category_sort_direction,version,reporting_revision,created_at,updated_at`

func scanUser(row pgx.Row) (models.User, error) {
	var u models.User
	err := row.Scan(&u.ID, &u.Email, &u.Preferences.Theme, &u.Preferences.Language, &u.Preferences.DateFormat, &u.Preferences.Timezone, &u.Preferences.MainCurrency, &u.Preferences.RecordSort, &u.Preferences.RecordSortDirection, &u.Preferences.CategorySort, &u.Preferences.CategorySortDirection, &u.Version, &u.ReportingRevision, &u.CreatedAt, &u.UpdatedAt)
	return u, err
}
func (r *Repository) CreateUser(ctx context.Context, email, hash string) (models.User, error) {
	return scanUser(r.pool.QueryRow(ctx, `INSERT INTO users(email,password_hash) VALUES(lower($1),$2) RETURNING `+userColumns, email, hash))
}
func (r *Repository) CreateUserWithSession(ctx context.Context, email, passwordHash, refreshToken, timezone string, expiry time.Time) (models.User, int64, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return models.User{}, 0, err
	}
	defer tx.Rollback(ctx)
	u, err := scanUser(tx.QueryRow(ctx, `INSERT INTO users(email,password_hash,timezone) VALUES(lower($1),$2,$3) RETURNING `+userColumns, email, passwordHash, timezone))
	if err != nil {
		return u, 0, err
	}
	h := sha256.Sum256([]byte(refreshToken))
	var sessionID int64
	if err = tx.QueryRow(ctx, `INSERT INTO sessions(user_id,refresh_token_hash,expires_at) VALUES($1,$2,$3) RETURNING id`, u.ID, h[:], expiry).Scan(&sessionID); err != nil {
		return u, 0, err
	}
	return u, sessionID, tx.Commit(ctx)
}
func (r *Repository) UserByEmail(ctx context.Context, email string) (models.User, string, error) {
	var u models.User
	var hash string
	err := r.pool.QueryRow(ctx, `SELECT `+userColumns+`,password_hash FROM users WHERE email=lower($1)`, email).Scan(&u.ID, &u.Email, &u.Preferences.Theme, &u.Preferences.Language, &u.Preferences.DateFormat, &u.Preferences.Timezone, &u.Preferences.MainCurrency, &u.Preferences.RecordSort, &u.Preferences.RecordSortDirection, &u.Preferences.CategorySort, &u.Preferences.CategorySortDirection, &u.Version, &u.ReportingRevision, &u.CreatedAt, &u.UpdatedAt, &hash)
	return u, hash, err
}
func (r *Repository) UserByID(ctx context.Context, id int64) (models.User, error) {
	return scanUser(r.pool.QueryRow(ctx, `SELECT `+userColumns+` FROM users WHERE id=$1`, id))
}
func (r *Repository) PasswordHashByID(ctx context.Context, id int64) (string, error) {
	var h string
	err := r.pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1`, id).Scan(&h)
	return h, err
}

type accountUpdateResult struct {
	models.User
	Version int64 `json:"_version"`
}

func (r *Repository) UpdateAccountAtomic(ctx context.Context, id int64, key string, fingerprint []byte, version int64, apply func(models.User, string) (models.User, *string, error)) (models.User, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return models.User{}, err
	}
	defer tx.Rollback(ctx)
	// The account row serializes all keys and protects password/version checks.
	current, err := scanUser(tx.QueryRow(ctx, `SELECT `+userColumns+` FROM users WHERE id=$1 FOR UPDATE`, id))
	if err != nil {
		return current, err
	}
	var priorFingerprint, prior []byte
	err = tx.QueryRow(ctx, `SELECT fingerprint,response FROM idempotency_results WHERE user_id=$1 AND key=$2`, id, key).Scan(&priorFingerprint, &prior)
	if err == nil {
		if !bytes.Equal(priorFingerprint, fingerprint) {
			return models.User{}, apperrors.New(apperrors.IdempotencyConflict, "Idempotency key was already used for a different request.")
		}
		var result accountUpdateResult
		if err = json.Unmarshal(prior, &result); err != nil {
			return models.User{}, err
		}
		result.User.Version = result.Version
		return result.User, nil
	}
	if err != pgx.ErrNoRows {
		return models.User{}, err
	}
	if current.Version != version {
		return models.User{}, apperrors.New(apperrors.PreconditionFailed, "The account has changed. Reload and retry.")
	}
	var hash string
	if err = tx.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1`, id).Scan(&hash); err != nil {
		return current, err
	}
	next, newHash, err := apply(current, hash)
	if err != nil {
		return current, err
	}
	credentialsChanged := next.Email != current.Email || newHash != nil
	if credentialsChanged || next.Preferences != current.Preferences {
		p := next.Preferences
		current, err = scanUser(tx.QueryRow(ctx, `UPDATE users SET email=$2,password_hash=COALESCE($3,password_hash),theme=$4,language=$5,date_format=$6,timezone=$7,record_sort=$8,record_sort_direction=$9,category_sort=$10,category_sort_direction=$11,version=version+1,updated_at=now() WHERE id=$1 RETURNING `+userColumns, id, next.Email, newHash, p.Theme, p.Language, p.DateFormat, p.Timezone, p.RecordSort, p.RecordSortDirection, p.CategorySort, p.CategorySortDirection))
		if err != nil {
			return current, err
		}
	}
	if credentialsChanged {
		if _, err = tx.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, id); err != nil {
			return current, err
		}
		current.SessionsRevoked = true
	}
	raw, err := json.Marshal(accountUpdateResult{User: current, Version: current.Version})
	if err != nil {
		return current, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO idempotency_results(user_id,key,fingerprint,response) VALUES($1,$2,$3,$4)`, id, key, fingerprint, raw); err != nil {
		return current, err
	}
	err = tx.Commit(ctx)
	return current, err
}
