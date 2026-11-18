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

type reportSum struct{ income, expense *big.Int }

func newReportSum() *reportSum { return &reportSum{new(big.Int), new(big.Int)} }
func addReport(s *reportSum, typ models.RecordType, n *big.Int) {
	if typ == models.Income {
		s.income.Add(s.income, n)
	} else {
		s.expense.Add(s.expense, n)
	}
}
func renderReport(s *reportSum, p int) models.ReportSummary {
	return models.ReportSummary{Income: money.FormatUnits(s.income, p), Expense: money.FormatUnits(s.expense, p), Net: money.FormatUnits(new(big.Int).Sub(s.income, s.expense), p)}
}
func reportBounds(day time.Time, interval string) (time.Time, time.Time) {
	y, m, _ := day.Date()
	start := time.Date(y, m, day.Day(), 0, 0, 0, 0, time.UTC)
	switch interval {
	case "week":
		offset := (int(start.Weekday()) + 6) % 7
		start = start.AddDate(0, 0, -offset)
	case "fortnight":
		anchor := time.Date(1970, 1, 5, 0, 0, 0, 0, time.UTC)
		days := int((start.Unix() - anchor.Unix()) / 86400)
		offset := ((days % 14) + 14) % 14
		start = start.AddDate(0, 0, -offset)
	case "month":
		start = time.Date(y, m, 1, 0, 0, 0, 0, time.UTC)
	case "quarter":
		start = time.Date(y, time.Month((int(m)-1)/3*3+1), 1, 0, 0, 0, 0, time.UTC)
	case "year":
		start = time.Date(y, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	end := start
	switch interval {
	case "day":
		end = start
	case "week":
		end = start.AddDate(0, 0, 6)
	case "fortnight":
		end = start.AddDate(0, 0, 13)
	case "month":
		end = start.AddDate(0, 1, -1)
	case "quarter":
		end = start.AddDate(0, 3, -1)
	case "year":
		end = start.AddDate(1, 0, -1)
	}
	return start, end
}
func (r *Repository) Report(ctx context.Context, userID int64, f models.ReportFilter, interval string) (models.Report, error) {
	if f.Level < 1 {
		f.Level = 1
	}
	out := models.Report{Buckets: []models.ReportBucket{}, Originals: []models.OriginalCurrencyTotal{}, IncomeCategories: models.ExactBreakdown{Items: []models.ExactBreakdownItem{}}, ExpenseCategories: models.ExactBreakdown{Items: []models.ExactBreakdownItem{}}}
	if f.DateFrom != "" {
		out.DateFrom = &f.DateFrom
	}
	if f.DateTo != "" {
		out.DateTo = &f.DateTo
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	if err = tx.QueryRow(ctx, `SELECT main_currency FROM users WHERE id=$1`, userID).Scan(&out.Currency); err != nil {
		return out, err
	}
	p, ok := money.Precision(out.Currency)
	if !ok {
		return out, fmt.Errorf("invalid currency")
	}
	rows, err := tx.Query(ctx, `SELECT id,parent_id,name FROM categories WHERE user_id=$1`, userID)
	if err != nil {
		return out, err
	}
	cats := map[int64]breakdownCategory{}
	for rows.Next() {
		var c breakdownCategory
		if err = rows.Scan(&c.id, &c.parent, &c.name); err != nil {
			rows.Close()
			return out, err
		}
		cats[c.id] = c
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return out, err
	}
	for _, c := range cats {
		if c.parent != nil {
			parent := cats[*c.parent]
			parent.hasChildren = true
			cats[*c.parent] = parent
		}
	}
	if f.CategoryID != nil {
		if _, ok := cats[*f.CategoryID]; !ok {
			return out, pgx.ErrNoRows
		}
	}
	query := `SELECT r.category_id,r.record_type,r.occurred_on,r.currency,r.amount_minor::text,s.converted_minor::text,s.status FROM records r JOIN LATERAL (SELECT converted_minor,status FROM record_conversion_snapshots WHERE record_id=r.id ORDER BY id DESC LIMIT 1) s ON true WHERE r.user_id=$1 AND ($2='' OR r.occurred_on >= $2::date) AND ($3='' OR r.occurred_on <= $3::date) AND ($4='' OR r.currency=$4)`
	rows, err = tx.Query(ctx, query, userID, f.DateFrom, f.DateTo, f.Currency)
	if err != nil {
		return out, err
	}
	summary := newReportSum()
	buckets := map[string]*reportSum{}
	originals := map[string]*reportSum{}
	breakdowns := map[models.RecordType]map[breakdownKey]*big.Int{models.Income: {}, models.Expense: {}}
	for rows.Next() {
		var cat int64
		var typ models.RecordType
		var day time.Time
		var currency, original, converted, status string
		if err = rows.Scan(&cat, &typ, &day, &currency, &original, &converted, &status); err != nil {
			rows.Close()
			return out, err
		}
		if f.CategoryID != nil {
			if !f.Subtree && cat != *f.CategoryID {
				continue
			}
			if f.Subtree {
				_, include, _ := breakdownBucket(cats, cat, f.CategoryID, 1)
				if !include {
					continue
				}
			}
		}
		orig, ok := new(big.Int).SetString(original, 10)
		if !ok {
			rows.Close()
			return out, fmt.Errorf("invalid original")
		}
		if originals[currency] == nil {
			originals[currency] = newReportSum()
		}
		addReport(originals[currency], typ, orig)
		if status == models.ConversionMissing {
			out.MissingCount++
			continue
		}
		if status == models.ConversionProvisional {
			out.ProvisionalCount++
		}
		conv, ok := new(big.Int).SetString(converted, 10)
		if !ok {
			rows.Close()
			return out, fmt.Errorf("invalid converted")
		}
		addReport(summary, typ, conv)
		start, _ := reportBounds(day, interval)
		key := start.Format("2006-01-02")
		if buckets[key] == nil {
			buckets[key] = newReportSum()
		}
		addReport(buckets[key], typ, conv)
		id, include, unassigned := reportCategoryBucket(cats, cat, f.CategoryID, f.Level)
		if include {
			k := breakdownKey{id: id, unassigned: unassigned}
			if breakdowns[typ][k] == nil {
				breakdowns[typ][k] = new(big.Int)
			}
			breakdowns[typ][k].Add(breakdowns[typ][k], conv)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return out, err
	}
	out.Summary = renderReport(summary, p)
	keys := make([]string, 0, len(buckets))
	for k := range buckets {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		d, _ := time.Parse("2006-01-02", k)
		_, end := reportBounds(d, interval)
		v := renderReport(buckets[k], p)
		out.Buckets = append(out.Buckets, models.ReportBucket{Start: k, End: end.Format("2006-01-02"), Income: v.Income, Expense: v.Expense, Net: v.Net})
	}
	keys = keys[:0]
	for k := range originals {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		precision, ok := money.Precision(k)
		if !ok {
			return out, fmt.Errorf("invalid currency")
		}
		v := renderReport(originals[k], precision)
		out.Originals = append(out.Originals, models.OriginalCurrencyTotal{Currency: k, Income: v.Income, Expense: v.Expense, Net: v.Net})
	}
	renderCategories := func(typ models.RecordType, total *big.Int) models.ExactBreakdown {
		result := models.ExactBreakdown{Total: money.FormatUnits(total, p), Items: []models.ExactBreakdownItem{}}
		type pair struct {
			k breakdownKey
			n *big.Int
		}
		arr := []pair{}
		for k, n := range breakdowns[typ] {
			if n.Sign() > 0 {
				arr = append(arr, pair{k, n})
			}
		}
		sort.Slice(arr, func(i, j int) bool {
			cmp := arr[i].n.Cmp(arr[j].n)
			if cmp == 0 {
				return arr[i].k.id < arr[j].k.id
			}
			return cmp > 0
		})
		for _, v := range arr {
			percent, _ := new(big.Rat).SetFrac(new(big.Int).Mul(v.n, big.NewInt(100)), total).Float64()
			item := models.ExactBreakdownItem{Category: models.CategorySummary{ID: v.k.id, Name: cats[v.k.id].name}, Amount: money.FormatUnits(v.n, p), Percentage: percent}
			if v.k.unassigned {
				item.Kind = "unassigned"
			}
			result.Items = append(result.Items, item)
		}
		return result
	}
	out.IncomeCategories = renderCategories(models.Income, summary.income)
	out.ExpenseCategories = renderCategories(models.Expense, summary.expense)
	err = tx.Commit(ctx)
	return out, err
}

func reportCategoryBucket(categories map[int64]breakdownCategory, id int64, root *int64, level int) (int64, bool, bool) {
	if root == nil {
		return breakdownBucket(categories, id, nil, level)
	}
	lineage := []int64{}
	current := id
	for {
		c, ok := categories[current]
		if !ok {
			return 0, false, false
		}
		lineage = append(lineage, current)
		if current == *root {
			break
		}
		if c.parent == nil {
			return 0, false, false
		}
		current = *c.parent
	}
	if len(lineage) == 1 {
		return id, true, categories[id].hasChildren
	}
	index := len(lineage) - 1 - level
	if index < 0 {
		index = 0
	}
	return lineage[index], true, false
}
