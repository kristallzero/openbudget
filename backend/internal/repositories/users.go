package repositories

import (
	"context"
	"crypto/sha256"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (r *Repository) CreateUser(ctx context.Context, email, hash string) (models.User, error) {
	var user models.User
	err := r.pool.QueryRow(ctx, `INSERT INTO users (email,password_hash) VALUES (lower($1),$2) RETURNING id,email,created_at,updated_at`, email, hash).Scan(&user.ID, &user.Email, &user.CreatedAt, &user.UpdatedAt)
	return user, err
}

func (r *Repository) CreateUserWithSession(ctx context.Context, email, passwordHash, refreshToken string, expiry time.Time) (models.User, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return models.User{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	var user models.User
	err = tx.QueryRow(ctx, `INSERT INTO users (email,password_hash) VALUES (lower($1),$2) RETURNING id,email,created_at,updated_at`, email, passwordHash).Scan(&user.ID, &user.Email, &user.CreatedAt, &user.UpdatedAt)
	if err != nil {
		return models.User{}, err
	}
	refreshHash := sha256.Sum256([]byte(refreshToken))
	if _, err = tx.Exec(ctx, `INSERT INTO sessions(user_id,refresh_token_hash,expires_at) VALUES($1,$2,$3)`, user.ID, refreshHash[:], expiry); err != nil {
		return models.User{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return models.User{}, err
	}
	return user, nil
}

func (r *Repository) UserByEmail(ctx context.Context, email string) (models.User, string, error) {
	var user models.User
	var hash string
	err := r.pool.QueryRow(ctx, `SELECT id,email,password_hash,created_at,updated_at FROM users WHERE email=lower($1)`, email).Scan(&user.ID, &user.Email, &hash, &user.CreatedAt, &user.UpdatedAt)
	return user, hash, err
}

func (r *Repository) UserByID(ctx context.Context, id int64) (models.User, error) {
	var user models.User
	err := r.pool.QueryRow(ctx, `SELECT id,email,created_at,updated_at FROM users WHERE id=$1`, id).Scan(&user.ID, &user.Email, &user.CreatedAt, &user.UpdatedAt)
	return user, err
}

func (r *Repository) PasswordHashByID(ctx context.Context, id int64) (string, error) {
	var hash string
	err := r.pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1`, id).Scan(&hash)
	return hash, err
}

func (r *Repository) UpdateUser(ctx context.Context, id int64, email, hash *string) (models.User, error) {
	var user models.User
	err := r.pool.QueryRow(ctx, `UPDATE users SET email=COALESCE(lower($2),email),password_hash=COALESCE($3,password_hash),updated_at=now() WHERE id=$1 RETURNING id,email,created_at,updated_at`, id, email, hash).Scan(&user.ID, &user.Email, &user.CreatedAt, &user.UpdatedAt)
	return user, err
}
