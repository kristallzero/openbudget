// Package exchange resolves historical Frankfurter observations without floating point.
package exchange

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/kristallzero/openbudget/backend/internal/money"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

type Quote struct {
	Base      string          `json:"base"`
	Quote     string          `json:"quote"`
	Rate      json.Number     `json:"rate"`
	Date      string          `json:"date"`
	Providers json.RawMessage `json:"providers"`
}
type Observation struct {
	Rate          string          `json:"rate"`
	RequestedDate string          `json:"requested_date"`
	EffectiveDate string          `json:"effective_date"`
	Source        string          `json:"source"`
	Provenance    json.RawMessage `json:"provenance,omitempty"`
}
type Client struct {
	BaseURL string
	HTTP    *http.Client
	mu      sync.Mutex
	cache   map[string]Observation
}

func New(baseURL string, client *http.Client) *Client {
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &Client{BaseURL: strings.TrimRight(baseURL, "/"), HTTP: client, cache: map[string]Observation{}}
}

// Resolve accepts only observations within the inclusive seven-day lookback and never looks ahead.
func (c *Client) Resolve(ctx context.Context, base, target, requested, today string) (Observation, error) {
	return c.resolve(ctx, base, target, requested, today, false)
}

// ResolveForReconciliation avoids freezing a fallback before the requested date has passed.
func (c *Client) ResolveForReconciliation(ctx context.Context, base, target, requested, today string) (Observation, error) {
	return c.resolve(ctx, base, target, requested, today, true)
}

func (c *Client) resolve(ctx context.Context, base, target, requested, today string, reconcile bool) (Observation, error) {
	date, err := time.Parse("2006-01-02", requested)
	if err != nil {
		return Observation{}, fmt.Errorf("invalid requested date")
	}
	now, err := time.Parse("2006-01-02", today)
	if err != nil {
		return Observation{}, fmt.Errorf("invalid current date")
	}
	if _, ok := money.Precision(base); !ok {
		return Observation{}, fmt.Errorf("unsupported base currency")
	}
	if _, ok := money.Precision(target); !ok {
		return Observation{}, fmt.Errorf("unsupported target currency")
	}
	if base == target {
		return Observation{Rate: "1", RequestedDate: requested, EffectiveDate: requested, Source: "identity"}, nil
	}
	if reconcile && date.After(now) {
		return Observation{}, fmt.Errorf("published rate unavailable for future date")
	}
	if now.Before(date.AddDate(0, 0, -7)) {
		return Observation{}, fmt.Errorf("no published rate within seven days")
	}
	key := base + "/" + target + "/" + requested + "/" + today
	c.mu.Lock()
	cached, ok := c.cache[key]
	c.mu.Unlock()
	if ok && (!reconcile || cached.EffectiveDate == requested) {
		return cached, nil
	}
	endDate := requested
	if date.After(now) {
		endDate = today
	}
	q := url.Values{"base": {base}, "quotes": {target}, "from": {date.AddDate(0, 0, -7).Format("2006-01-02")}, "to": {endDate}, "expand": {"providers"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/v2/rates?"+q.Encode(), nil)
	if err != nil {
		return Observation{}, err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return Observation{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Observation{}, fmt.Errorf("rate provider returned status %d", resp.StatusCode)
	}
	var rows []Quote
	dec := json.NewDecoder(io.LimitReader(resp.Body, 1<<20))
	dec.UseNumber()
	if err = dec.Decode(&rows); err != nil {
		return Observation{}, err
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Date > rows[j].Date })
	for _, row := range rows {
		d, e := time.Parse("2006-01-02", row.Date)
		if e != nil || d.After(date) || d.After(now) || d.Before(date.AddDate(0, 0, -7)) || row.Base != base || row.Quote != target {
			continue
		}
		if reconcile && !date.Before(now) && !d.Equal(date) {
			continue
		}
		rate, e := money.NormalizeRate(row.Rate.String())
		if e != nil {
			continue
		}
		obs := Observation{Rate: rate, RequestedDate: requested, EffectiveDate: row.Date, Source: "frankfurter", Provenance: row.Providers}
		c.mu.Lock()
		c.cache[key] = obs
		c.mu.Unlock()
		return obs, nil
	}
	return Observation{}, fmt.Errorf("no historical rate within seven days")
}
