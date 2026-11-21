package repositories

import (
	"context"
	"crypto/sha256"
	"time"
)

func (r *Repository) CreateSession(ctx context.Context, userID int64, email, passwordHash, token string, expiry time.Time) (int64, error) {
	hash := sha256.Sum256([]byte(token))
	var sessionID int64
	// Serialize against credential changes and verify that the credentials
	// checked by Login still match before issuing a session.
	err := r.pool.QueryRow(ctx, `
		INSERT INTO sessions(user_id, refresh_token_hash, expires_at)
		SELECT id, $4, $5 FROM users
		WHERE id=$1 AND email=$2 AND password_hash=$3 FOR UPDATE
		RETURNING id
	`, userID, email, passwordHash, hash[:], expiry).Scan(&sessionID)
	return sessionID, err
}

func (r *Repository) RotateSession(ctx context.Context, token, newToken string, expiry time.Time) (int64, int64, error) {
	hash := sha256.Sum256([]byte(token))
	nextHash := sha256.Sum256([]byte(newToken))
	var userID, sessionID int64
	err := r.pool.QueryRow(ctx, `UPDATE sessions SET refresh_token_hash=$2,expires_at=$3,last_used_at=now() WHERE refresh_token_hash=$1 AND revoked_at IS NULL AND expires_at>now() RETURNING user_id,id`, hash[:], nextHash[:], expiry).Scan(&userID, &sessionID)
	return userID, sessionID, err
}

func (r *Repository) ActiveSession(ctx context.Context, userID, sessionID int64) (bool, error) {
	var active bool
	err := r.pool.QueryRow(ctx, `SELECT EXISTS (
		SELECT 1 FROM sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now()
	)`, sessionID, userID).Scan(&active)
	return active, err
}

func (r *Repository) RevokeSession(ctx context.Context, token string) error {
	hash := sha256.Sum256([]byte(token))
	_, err := r.pool.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE refresh_token_hash=$1 AND revoked_at IS NULL`, hash[:])
	return err
}
