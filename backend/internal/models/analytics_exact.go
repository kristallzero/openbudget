package models

type ExactBreakdownItem struct {
	Category   CategorySummary `json:"category"`
	Amount     string          `json:"amount"`
	Percentage float64         `json:"percentage"`
	Kind       string          `json:"kind,omitempty"`
}
type ExactBreakdown struct {
	Total string               `json:"total"`
	Items []ExactBreakdownItem `json:"items"`
}
type ExactSeriesItem struct {
	PeriodStart string `json:"period_start"`
	Income      string `json:"income"`
	Expense     string `json:"expense"`
	Balance     string `json:"balance"`
}
type ExactSeries struct {
	Interval string            `json:"interval"`
	Items    []ExactSeriesItem `json:"items"`
}
