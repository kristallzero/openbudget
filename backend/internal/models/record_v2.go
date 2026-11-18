package models

import (
	"encoding/json"
	"time"
)

const (
	ConversionProvisional = "provisional"
	ConversionMissing     = "missing"
)

type ConversionSnapshot struct {
	SourceAmount    string          `json:"source_amount"`
	SourcePrecision int             `json:"source_precision"`
	SourceCurrency  string          `json:"source_currency"`
	TargetCurrency  string          `json:"target_currency"`
	Rate            string          `json:"rate"`
	RequestedDate   string          `json:"requested_date"`
	EffectiveDate   string          `json:"effective_date"`
	Source          string          `json:"source"`
	Status          string          `json:"status,omitempty"`
	Provenance      json.RawMessage `json:"provenance,omitempty"`
	ConvertedAmount string          `json:"converted_amount"`
}
type DeferredConversion struct {
	Rate          *string `json:"rate,omitempty"`
	EffectiveDate *string `json:"effective_date,omitempty"`
}
type JournalRecord struct {
	ID          int64              `json:"id"`
	Category    CategorySummary    `json:"category"`
	Type        RecordType         `json:"record_type"`
	OccurredOn  string             `json:"occurred_on"`
	Amount      string             `json:"amount"`
	Currency    string             `json:"currency"`
	Description *string            `json:"description"`
	Conversion  ConversionSnapshot `json:"conversion"`
	CreatedAt   time.Time          `json:"created_at"`
	UpdatedAt   time.Time          `json:"updated_at"`
	ETag        string             `json:"etag"`
	Version     int64              `json:"-"`
	Position    int64              `json:"position,string"`
}
type JournalInput struct {
	CategoryID              *int64              `json:"category_id"`
	OccurredOn              *string             `json:"occurred_on"`
	Amount                  *string             `json:"amount"`
	Currency                *string             `json:"currency"`
	Description             *string             `json:"description"`
	ClearDescription        bool                `json:"-"`
	ManualRate              *string             `json:"manual_rate"`
	QuoteToken              *string             `json:"quote_token"`
	DeferredConversion      *DeferredConversion `json:"deferred_conversion"`
	CurrencyChangeConfirmed bool                `json:"currency_change_confirmed"`
}
type JournalMove struct {
	OccurredOn    string `json:"occurred_on"`
	BeforeID      *int64 `json:"before_id"`
	AfterID       *int64 `json:"after_id"`
	OrderRevision string `json:"order_revision"`
}
type JournalAction struct {
	Operation string
	ID        int64
	ETag      string
	Move      JournalMove
	Input     JournalInput
}
type JournalOutcome struct {
	OrderRevision string         `json:"order_revision,omitempty"`
	Record        *JournalRecord `json:"record,omitempty"`
	Deleted       bool           `json:"deleted,omitempty"`
}
type JournalPrepared struct {
	Record          JournalRecord
	SnapshotChanged bool
}

type JournalFilters struct {
	Type        string `json:"type"`
	Sort        string `json:"sort"`
	Direction   string `json:"direction"`
	DateFrom    string `json:"date_from"`
	DateTo      string `json:"date_to"`
	CreatedFrom string `json:"created_from"`
	CreatedTo   string `json:"created_to"`
	AmountMin   string `json:"amount_min"`
	AmountMax   string `json:"amount_max"`
	Currency    string `json:"currency"`
	CategoryID  *int64 `json:"category_id"`
	Subtree     bool   `json:"subtree"`
	Description string `json:"description"`
}
type JournalPage struct {
	Items            []JournalRecord `json:"items"`
	NextCursor       *string         `json:"next_cursor"`
	OrderRevision    string          `json:"order_revision"`
	SnapshotRevision string          `json:"-"`
}
