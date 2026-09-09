package database

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

// NewPool is the sole entry point for PostgreSQL pools. It is not called by the
// feature-free scaffold; later repositories receive the constructed pool.
func NewPool(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	return pgxpool.New(ctx, databaseURL)
}
