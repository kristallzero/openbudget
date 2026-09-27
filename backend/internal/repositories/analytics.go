package repositories

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

type breakdownCategory struct {
	id          int64
	parent      *int64
	name        string
	hasChildren bool
}

func (r *Repository) Breakdown(ctx context.Context, userID int64, recordType models.RecordType, from, to string, rootID *int64, level int) (models.Breakdown, error) {
	rows, err := r.pool.Query(ctx, `SELECT id,parent_id,name FROM categories WHERE user_id=$1 AND record_type=$2 ORDER BY lower(name),id`, userID, recordType)
	if err != nil {
		return models.Breakdown{}, err
	}
	defer rows.Close()
	categories := map[int64]breakdownCategory{}
	for rows.Next() {
		var category breakdownCategory
		if err := rows.Scan(&category.id, &category.parent, &category.name); err != nil {
			return models.Breakdown{}, err
		}
		categories[category.id] = category
	}
	if err := rows.Err(); err != nil {
		return models.Breakdown{}, err
	}
	for _, category := range categories {
		if category.parent != nil {
			parent := categories[*category.parent]
			parent.hasChildren = true
			categories[*category.parent] = parent
		}
	}
	if rootID != nil {
		if _, ok := categories[*rootID]; !ok {
			return models.Breakdown{}, pgx.ErrNoRows
		}
	}

	recordRows, err := r.pool.Query(ctx, `SELECT category_id,COALESCE(SUM(amount_minor),0) FROM records WHERE user_id=$1 AND record_type=$2 AND ($3='' OR occurred_on >= $3::date) AND ($4='' OR occurred_on <= $4::date) GROUP BY category_id`, userID, recordType, from, to)
	if err != nil {
		return models.Breakdown{}, err
	}
	defer recordRows.Close()
	directAmounts := map[int64]models.Money{}
	for recordRows.Next() {
		var categoryID int64
		var amount models.Money
		if err := recordRows.Scan(&categoryID, &amount); err != nil {
			return models.Breakdown{}, err
		}
		directAmounts[categoryID] += amount
	}
	if err := recordRows.Err(); err != nil {
		return models.Breakdown{}, err
	}

	return aggregateBreakdown(categories, directAmounts, rootID, level), nil
}

type breakdownKey struct {
	id         int64
	unassigned bool
}

func aggregateBreakdown(categories map[int64]breakdownCategory, directAmounts map[int64]models.Money, rootID *int64, level int) models.Breakdown {
	buckets := map[breakdownKey]models.Money{}
	for id, amount := range directAmounts {
		bucket, include, unassigned := breakdownBucket(categories, id, rootID, level)
		if include {
			buckets[breakdownKey{id: bucket, unassigned: unassigned}] += amount
		}
	}
	breakdown := models.Breakdown{Items: make([]models.BreakdownItem, 0)}
	for key, amount := range buckets {
		if amount <= 0 {
			continue
		}
		category := categories[key.id]
		breakdown.Total += amount
		item := models.BreakdownItem{Category: models.CategorySummary{ID: key.id, Name: category.name}, Amount: amount}
		if key.unassigned {
			item.Kind = "unassigned"
		}
		breakdown.Items = append(breakdown.Items, item)
	}
	sort.Slice(breakdown.Items, func(i, j int) bool { return breakdown.Items[i].Amount > breakdown.Items[j].Amount })
	for index := range breakdown.Items {
		breakdown.Items[index].Percentage = float64(breakdown.Items[index].Amount) * 100 / float64(breakdown.Total)
	}
	return breakdown
}

func breakdownBucket(categories map[int64]breakdownCategory, categoryID int64, rootID *int64, level int) (int64, bool, bool) {
	if rootID == nil {
		lineage := make([]int64, 0, 5)
		for current := categoryID; ; {
			category, ok := categories[current]
			if !ok {
				return 0, false, false
			}
			lineage = append(lineage, current)
			if category.parent == nil {
				break
			}
			current = *category.parent
		}
		index := len(lineage) - level
		if index < 0 {
			index = 0
			return lineage[index], true, categories[categoryID].hasChildren
		}
		return lineage[index], true, false
	}
	current := categoryID
	for {
		category, ok := categories[current]
		if !ok {
			return 0, false, false
		}
		if current == *rootID {
			return current, true, false
		}
		if category.parent == nil {
			return 0, false, false
		}
		if *category.parent == *rootID {
			return current, true, false
		}
		current = *category.parent
	}
}

func (r *Repository) Series(ctx context.Context, userID int64, from, to, interval string) (models.Series, error) {
	periodExpression := map[string]string{
		"day":       "date_trunc('day', r.occurred_on)::date",
		"week":      "date_trunc('week', r.occurred_on)::date",
		"fortnight": "(date_trunc('week', r.occurred_on)::date - (((extract(week from r.occurred_on)::int - 1) % 2) * interval '7 days'))::date",
		"month":     "date_trunc('month', r.occurred_on)::date",
		"quarter":   "date_trunc('quarter', r.occurred_on)::date",
		"year":      "date_trunc('year', r.occurred_on)::date",
	}[interval]
	if periodExpression == "" {
		return models.Series{}, fmt.Errorf("invalid interval")
	}
	query := `SELECT ` + periodExpression + `,COALESCE(SUM(r.amount_minor) FILTER(WHERE r.record_type='income'),0),COALESCE(SUM(r.amount_minor) FILTER(WHERE r.record_type='expense'),0) FROM records r WHERE r.user_id=$1 AND ($2='' OR r.occurred_on>=$2::date) AND ($3='' OR r.occurred_on<=$3::date) GROUP BY 1 ORDER BY 1`
	rows, err := r.pool.Query(ctx, query, userID, from, to)
	if err != nil {
		return models.Series{}, err
	}
	defer rows.Close()

	series := models.Series{Interval: interval, Items: make([]models.SeriesItem, 0)}
	for rows.Next() {
		var item models.SeriesItem
		var periodStart time.Time
		if err := rows.Scan(&periodStart, &item.Income, &item.Expense); err != nil {
			return series, err
		}
		item.PeriodStart = periodStart.Format("2006-01-02")
		item.Balance = item.Income - item.Expense
		series.Items = append(series.Items, item)
	}
	return series, rows.Err()
}
