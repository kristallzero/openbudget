package models

import "time"

type CurrencyJobRow struct {
	RecordID               int64               `json:"record_id"`
	SourceSnapshotID       int64               `json:"-"`
	Record                 JournalRecord       `json:"record"`
	Proposal               *ConversionSnapshot `json:"proposal"`
	ManualApprovalRequired bool                `json:"manual_approval_required"`
	Approved               bool                `json:"approved"`
}
type CurrencyJob struct {
	ID                string           `json:"id"`
	TargetCurrency    string           `json:"target_currency"`
	ETag              string           `json:"etag"`
	Version           int64            `json:"-"`
	Stale             bool             `json:"stale"`
	Status            string           `json:"status"`
	HistoryRevision   int64            `json:"-"`
	ReportingRevision int64            `json:"-"`
	Rows              []CurrencyJobRow `json:"rows"`
	MissingCount      int              `json:"missing_count"`
	ApprovalCount     int              `json:"approval_count"`
	Income            string           `json:"income"`
	Expense           string           `json:"expense"`
	Net               string           `json:"net"`
	CreatedAt         time.Time        `json:"created_at"`
	UpdatedAt         time.Time        `json:"updated_at"`
}
type CurrencyJobAction struct {
	Operation  string
	ETag       string
	ID         string
	Target     string
	RecordID   int64
	ManualRate *string
	Approve    *bool
}
