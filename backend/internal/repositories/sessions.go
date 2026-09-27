package repositories

import (
	"context"
	"crypto/sha256"
	"time"
)

func (r *Repository) CreateSession(ctx context.Context, userID int64, token string, expiry time.Time) error {
	hash := sha256.Sum256([]byte(token))
	_, err := r.pool.Exec(ctx, `INSERT INTO sessions(user_id,refresh_token_hash,expires_at) VALUES($1,$2,$3)`, userID, hash[:], expiry)
	return err
}

func (r *Repository) RotateSession(ctx context.Context, token, newToken string, expiry time.Time) (int64, error) {
	hash := sha256.Sum256([]byte(token))
	nextHash := sha256.Sum256([]byte(newToken))
	var userID int64
	err := r.pool.QueryRow(ctx, `UPDATE sessions SET refresh_token_hash=$2,expires_at=$3,last_used_at=now() WHERE refresh_token_hash=$1 AND revoked_at IS NULL AND expires_at>now() RETURNING user_id`, hash[:], nextHash[:], expiry).Scan(&userID)
	return userID, err
}

func (r *Repository) RevokeSession(ctx context.Context, token string) error {
	hash := sha256.Sum256([]byte(token))
	_, err := r.pool.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE refresh_token_hash=$1 AND revoked_at IS NULL`, hash[:])
	return err
}
