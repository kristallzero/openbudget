package repositories

import (
	"context"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"math/big"
	"sort"
	"time"
)

func (r *Repository) BreakdownExact(ctx context.Context, userID int64, typ models.RecordType, from, to string, root *int64, level int) (models.ExactBreakdown, error) {
	result := models.ExactBreakdown{Items: []models.ExactBreakdownItem{}}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return result, err
	}
	defer tx.Rollback(ctx)
	var currency string
	if err = tx.QueryRow(ctx, `SELECT main_currency FROM users WHERE id=$1`, userID).Scan(&currency); err != nil {
		return result, err
	}
	precision, ok := money.Precision(currency)
	if !ok {
		return result, fmt.Errorf("unsupported main currency")
	}
	rows, err := tx.Query(ctx, `SELECT id,parent_id,name FROM categories WHERE user_id=$1 AND record_type=$2`, userID, typ)
	if err != nil {
		return result, err
	}
	categories := map[int64]breakdownCategory{}
	for rows.Next() {
		var c breakdownCategory
		if err = rows.Scan(&c.id, &c.parent, &c.name); err != nil {
			rows.Close()
			return result, err
		}
		categories[c.id] = c
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return result, err
	}
	for _, c := range categories {
		if c.parent != nil {
			p := categories[*c.parent]
			p.hasChildren = true
			categories[*c.parent] = p
		}
	}
	if root != nil {
		if _, ok := categories[*root]; !ok {
			return result, pgx.ErrNoRows
		}
	}
	rows, err = tx.Query(ctx, `SELECT r.category_id,COALESCE(SUM(s.converted_minor),0)::text FROM records r JOIN LATERAL (SELECT converted_minor FROM record_conversion_snapshots WHERE record_id=r.id ORDER BY id DESC LIMIT 1) s ON true WHERE r.user_id=$1 AND r.record_type=$2 AND ($3='' OR r.occurred_on >= $3::date) AND ($4='' OR r.occurred_on <= $4::date) GROUP BY r.category_id`, userID, typ, from, to)
	if err != nil {
		return result, err
	}
	buckets := map[breakdownKey]*big.Int{}
	for rows.Next() {
		var id int64
		var raw string
		if err = rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return result, err
		}
		n, ok := new(big.Int).SetString(raw, 10)
		if !ok {
			rows.Close()
			return result, fmt.Errorf("invalid sum")
		}
		bucket, include, unassigned := breakdownBucket(categories, id, root, level)
		if include {
			key := breakdownKey{id: bucket, unassigned: unassigned}
			if buckets[key] == nil {
				buckets[key] = new(big.Int)
			}
			buckets[key].Add(buckets[key], n)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return result, err
	}
	total := new(big.Int)
	type item struct {
		key    breakdownKey
		amount *big.Int
	}
	items := []item{}
	for key, n := range buckets {
		if n.Sign() > 0 {
			total.Add(total, n)
			items = append(items, item{key, n})
		}
	}
	sort.Slice(items, func(i, j int) bool {
		cmp := items[i].amount.Cmp(items[j].amount)
		if cmp == 0 {
			return items[i].key.id < items[j].key.id
		}
		return cmp > 0
	})
	for _, i := range items {
		pct, _ := new(big.Rat).SetFrac(new(big.Int).Mul(i.amount, big.NewInt(100)), total).Float64()
		entry := models.ExactBreakdownItem{Category: models.CategorySummary{ID: i.key.id, Name: categories[i.key.id].name}, Amount: money.FormatUnits(i.amount, precision), Percentage: pct}
		if i.key.unassigned {
			entry.Kind = "unassigned"
		}
		result.Items = append(result.Items, entry)
	}
	result.Total = money.FormatUnits(total, precision)
	err = tx.Commit(ctx)
	return result, err
}
func (r *Repository) SeriesExact(ctx context.Context, userID int64, from, to, interval string) (models.ExactSeries, error) {
	result := models.ExactSeries{Interval: interval, Items: []models.ExactSeriesItem{}}
	expressions := map[string]string{"day": "date_trunc('day',r.occurred_on)::date", "week": "date_trunc('week',r.occurred_on)::date", "fortnight": "(date '1970-01-05' + (floor((r.occurred_on - date '1970-01-05')::numeric / 14)::int * 14))", "month": "date_trunc('month',r.occurred_on)::date", "quarter": "date_trunc('quarter',r.occurred_on)::date", "year": "date_trunc('year',r.occurred_on)::date"}
	expr := expressions[interval]
	if expr == "" {
		return result, fmt.Errorf("invalid interval")
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return result, err
	}
	defer tx.Rollback(ctx)
	var currency string
	if err = tx.QueryRow(ctx, `SELECT main_currency FROM users WHERE id=$1`, userID).Scan(&currency); err != nil {
		return result, err
	}
	precision, ok := money.Precision(currency)
	if !ok {
		return result, fmt.Errorf("invalid currency")
	}
	query := `SELECT ` + expr + `,COALESCE(SUM(s.converted_minor) FILTER(WHERE r.record_type='income'),0)::text,COALESCE(SUM(s.converted_minor) FILTER(WHERE r.record_type='expense'),0)::text FROM records r JOIN LATERAL (SELECT converted_minor FROM record_conversion_snapshots WHERE record_id=r.id ORDER BY id DESC LIMIT 1) s ON true WHERE r.user_id=$1 AND ($2='' OR r.occurred_on>=$2::date) AND ($3='' OR r.occurred_on<=$3::date) GROUP BY 1 ORDER BY 1`
	rows, err := tx.Query(ctx, query, userID, from, to)
	if err != nil {
		return result, err
	}
	for rows.Next() {
		var date time.Time
		var incomeRaw, expenseRaw string
		if err = rows.Scan(&date, &incomeRaw, &expenseRaw); err != nil {
			rows.Close()
			return result, err
		}
		income, _ := new(big.Int).SetString(incomeRaw, 10)
		expense, _ := new(big.Int).SetString(expenseRaw, 10)
		balance := new(big.Int).Sub(new(big.Int).Set(income), expense)
		result.Items = append(result.Items, models.ExactSeriesItem{PeriodStart: date.Format("2006-01-02"), Income: money.FormatUnits(income, precision), Expense: money.FormatUnits(expense, precision), Balance: money.FormatUnits(balance, precision)})
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return result, err
	}
	err = tx.Commit(ctx)
	return result, err
}
