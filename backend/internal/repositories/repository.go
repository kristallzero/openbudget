package repositories

import (
	"context"
	"github.com/kristallzero/openbudget/backend/internal/models"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

func (r *Repository) Ping(ctx context.Context) error  { return r.pool.Ping(ctx) }
func (r *Repository) Check(ctx context.Context) error { return r.Ping(ctx) }

func (r *Repository) ExportSourceID(ctx context.Context) (string, error) {
	var id string
	err := r.pool.QueryRow(ctx, `SELECT source_id::text FROM installation_metadata WHERE singleton=true`).Scan(&id)
	return id, err
}

func (r *Repository) ExportSourceIdentities(ctx context.Context, userID int64, ids []int64) (map[int64]models.PortableIdentity, error) {
	rows, err := r.pool.Query(ctx, `SELECT DISTINCT ON(record_id) record_id,source,source_account,source_id FROM record_provenance WHERE user_id=$1 AND record_id=ANY($2::bigint[]) ORDER BY record_id,source,source_account,source_id`, userID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]models.PortableIdentity{}
	for rows.Next() {
		var id int64
		var v models.PortableIdentity
		if err = rows.Scan(&id, &v.Source, &v.SourceAccount, &v.SourceID); err != nil {
			return nil, err
		}
		out[id] = v
	}
	return out, rows.Err()
}
