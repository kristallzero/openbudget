package models

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type RecordType string

const (
	Income  RecordType = "income"
	Expense RecordType = "expense"
)

type Preferences struct {
	Theme                 string `json:"theme"`
	Language              string `json:"language"`
	DateFormat            string `json:"date_format"`
	Timezone              string `json:"timezone"`
	MainCurrency          string `json:"main_currency"`
	RecordSort            string `json:"record_sort"`
	RecordSortDirection   string `json:"record_sort_direction"`
	CategorySort          string `json:"category_sort"`
	CategorySortDirection string `json:"category_sort_direction"`
}
type User struct {
	ID                int64       `json:"id"`
	Preferences       Preferences `json:"preferences"`
	Version           int64       `json:"-"`
	ReportingRevision int64       `json:"-"`
	SessionsRevoked   bool        `json:"-"`
	Email             string      `json:"email"`
	CreatedAt         time.Time   `json:"created_at"`
	UpdatedAt         time.Time   `json:"updated_at"`
}
type Category struct {
	ID        int64       `json:"id"`
	ParentID  *int64      `json:"parent_id"`
	Name      string      `json:"name"`
	Children  []*Category `json:"children"`
	Type      RecordType  `json:"record_type"`
	CreatedAt time.Time   `json:"created_at"`
	UpdatedAt time.Time   `json:"updated_at"`
	ETag      string      `json:"etag"`
	Version   int64       `json:"-"`
	Position  int64       `json:"position,string"`
}
type CategorySummary struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}
type CategoryDeletionPreview struct {
	CategoryCount int64  `json:"category_count"`
	RecordCount   int64  `json:"record_count"`
	Snapshot      string `json:"snapshot"`
}
type Record struct {
	ID          int64           `json:"id"`
	Category    CategorySummary `json:"category"`
	OccurredOn  string          `json:"occurred_on"`
	Amount      Money           `json:"amount"`
	Description *string         `json:"description"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
	Type        RecordType      `json:"-"`
}

type Money int64

func (m Money) MarshalJSON() ([]byte, error) {
	minor := int64(m)
	whole := minor / 100
	fraction := minor % 100
	if fraction < 0 {
		fraction = -fraction
	}
	wholeText := strconv.FormatInt(whole, 10)
	if minor < 0 && whole == 0 {
		wholeText = "-0"
	}
	s := wholeText + "." + fmt.Sprintf("%02d", fraction)
	return []byte(s), nil
}
func (m *Money) UnmarshalJSON(raw []byte) error {
	s := string(raw)
	if strings.HasPrefix(s, "\"") {
		return fmt.Errorf("amount must be a JSON number")
	}
	return m.parseDecimal(s, true)
}

func (m *Money) parseDecimal(s string, requirePositive bool) error {
	if s == "" || strings.ContainsAny(s, "eE+-") {
		return fmt.Errorf("amount must be a positive decimal")
	}
	parts := strings.Split(s, ".")
	if len(parts) > 2 || len(parts[0]) == 0 || (len(parts) == 2 && (len(parts[1]) == 0 || len(parts[1]) > 2)) {
		return fmt.Errorf("amount must have at most two decimal places")
	}
	if !allDigits(parts[0]) {
		return fmt.Errorf("invalid amount")
	}
	whole, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		return fmt.Errorf("invalid amount")
	}
	fraction := int64(0)
	if len(parts) == 2 && parts[1] != "" {
		if !allDigits(parts[1]) {
			return fmt.Errorf("invalid amount")
		}
		fraction, _ = strconv.ParseInt(parts[1], 10, 64)
		if len(parts[1]) == 1 {
			fraction *= 10
		}
	}
	const maximum = int64(99999999999999)
	if whole > maximum/100 || (whole == maximum/100 && fraction > maximum%100) {
		return fmt.Errorf("amount must be between 0.01 and 999999999999.99")
	}
	value := whole*100 + fraction
	if value < 0 || (requirePositive && value == 0) {
		return fmt.Errorf("amount must be between 0.01 and 999999999999.99")
	}
	*m = Money(value)
	return nil
}
func ParseMoney(v string) (Money, error) {
	var amount Money
	if err := amount.parseDecimal(v, false); err != nil {
		return 0, err
	}
	return amount, nil
}
func allDigits(v string) bool {
	for _, r := range v {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}
func (m Money) String() string { raw, _ := json.Marshal(m); return string(raw) }
