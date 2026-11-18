package models

import (
	"encoding/json"
	"github.com/kristallzero/openbudget/backend/internal/portability"
	"time"
)

type ImportCategoryMapping struct {
	RecordType RecordType `json:"record_type"`
	SourcePath string     `json:"source_path"`
	TargetID   *int64     `json:"target_id"`
	CreatePath []string   `json:"create_path"`
}
type ImportConfig struct {
	Columns     map[string]string       `json:"columns"`
	Currencies  map[string]string       `json:"currencies"`
	Categories  []ImportCategoryMapping `json:"categories"`
	Decisions   map[string]string       `json:"decisions"`
	ManualRates map[string]string       `json:"manual_rates"`
}
type ImportRowPreview struct {
	Number           int                 `json:"number"`
	Status           string              `json:"status"`
	Message          string              `json:"message,omitempty"`
	RecordType       RecordType          `json:"record_type,omitempty"`
	CategoryPath     string              `json:"category_path,omitempty"`
	Amount           string              `json:"amount,omitempty"`
	Currency         string              `json:"currency,omitempty"`
	OccurredOn       string              `json:"occurred_on,omitempty"`
	Description      string              `json:"description,omitempty"`
	Conversion       *ConversionSnapshot `json:"conversion,omitempty"`
	Source           string              `json:"source,omitempty"`
	SourceAccount    string              `json:"source_account,omitempty"`
	SourceConversion json.RawMessage     `json:"-"`
	SourceID         string              `json:"source_id,omitempty"`
	TargetCategoryID *int64              `json:"target_category_id,omitempty"`
	CreatePath       []string            `json:"create_path,omitempty"`
}
type ImportResult struct {
	Added    int `json:"added"`
	Skipped  int `json:"skipped"`
	Rejected int `json:"rejected"`
}
type ImportJob struct {
	ID                string             `json:"id"`
	Stale             bool               `json:"stale"`
	HistoryRevision   int64              `json:"-"`
	CategoryRevision  int64              `json:"-"`
	ReportingRevision int64              `json:"-"`
	Status            string             `json:"status"`
	ETag              string             `json:"etag"`
	Version           int64              `json:"-"`
	SourceFormat      string             `json:"source_format"`
	Table             portability.Table  `json:"table"`
	Configuration     *ImportConfig      `json:"configuration"`
	Rows              []ImportRowPreview `json:"rows"`
	ValidCount        int                `json:"valid_count"`
	InvalidCount      int                `json:"invalid_count"`
	CandidateCount    int                `json:"candidate_count"`
	KnownCount        int                `json:"known_count"`
	Result            *ImportResult      `json:"result"`
	CreatedAt         time.Time          `json:"created_at"`
	UpdatedAt         time.Time          `json:"updated_at"`
}
type ImportAction struct {
	Operation      string
	ID             string
	ETag           string
	Format         string
	Table          portability.Table
	Configuration  *ImportConfig
	ConfirmPartial bool
}
