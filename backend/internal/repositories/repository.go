package repositories

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

func (r *Repository) Ping(ctx context.Context) error  { return r.pool.Ping(ctx) }
func (r *Repository) Check(ctx context.Context) error { return r.Ping(ctx) }
