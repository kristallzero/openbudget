package models

type SyncCurrencyChange struct {
	SourceCurrency string             `json:"source_currency"`
	TargetCurrency string             `json:"target_currency"`
	RecordRevision string             `json:"record_revision"`
	Rates          []SyncCurrencyRate `json:"rates"`
}

type SyncCurrencyRate struct {
	ID                 int64               `json:"id"`
	ManualRate         *string             `json:"manual_rate,omitempty"`
	DeferredConversion *DeferredConversion `json:"deferred_conversion,omitempty"`
}
