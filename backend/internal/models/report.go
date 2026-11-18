package models

type ReportFilter struct {
	Level      int    `json:"level"`
	DateFrom   string `json:"date_from"`
	DateTo     string `json:"date_to"`
	CategoryID *int64 `json:"category_id"`
	Subtree    bool   `json:"subtree"`
	Currency   string `json:"currency"`
}
type ReportSummary struct {
	Income  string `json:"income"`
	Expense string `json:"expense"`
	Net     string `json:"net"`
}
type ReportBucket struct {
	Start   string `json:"start"`
	End     string `json:"end"`
	Income  string `json:"income"`
	Expense string `json:"expense"`
	Net     string `json:"net"`
}
type OriginalCurrencyTotal struct {
	Currency string `json:"currency"`
	Income   string `json:"income"`
	Expense  string `json:"expense"`
	Net      string `json:"net"`
}
type Report struct {
	Currency          string                  `json:"currency"`
	DateFrom          *string                 `json:"date_from"`
	DateTo            *string                 `json:"date_to"`
	Summary           ReportSummary           `json:"summary"`
	Buckets           []ReportBucket          `json:"buckets"`
	Originals         []OriginalCurrencyTotal `json:"originals"`
	IncomeCategories  ExactBreakdown          `json:"income_categories"`
	ExpenseCategories ExactBreakdown          `json:"expense_categories"`
	MissingCount      int                     `json:"missing_count,omitempty"`
	ProvisionalCount  int                     `json:"provisional_count,omitempty"`
}
