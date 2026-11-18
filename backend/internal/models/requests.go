package models

type RegisterRequest struct {
	Timezone string `json:"timezone"`
	Email    string `json:"email" binding:"required,email"`
	Password string `json:"password" binding:"required"`
}
type LoginRequest struct {
	Email    string `json:"email" binding:"required,email"`
	Password string `json:"password" binding:"required"`
}
type PreferencesPatch struct {
	Theme                 *string `json:"theme"`
	Language              *string `json:"language"`
	DateFormat            *string `json:"date_format"`
	Timezone              *string `json:"timezone"`
	RecordSort            *string `json:"record_sort"`
	RecordSortDirection   *string `json:"record_sort_direction"`
	CategorySort          *string `json:"category_sort"`
	CategorySortDirection *string `json:"category_sort_direction"`
}
type UpdateAccountRequest struct {
	Preferences     *PreferencesPatch `json:"preferences"`
	Email           *string           `json:"email"`
	CurrentPassword *string           `json:"current_password"`
	NewPassword     *string           `json:"new_password"`
}
type CategoryRequest struct {
	Name       string     `json:"name" binding:"required,max=128"`
	RecordType RecordType `json:"record_type"`
	ParentID   *int64     `json:"parent_id"`
}
type CategoryPatch struct {
	Name        *string `json:"name"`
	ParentID    *int64  `json:"parent_id"`
	ClearParent bool    `json:"-"`
}
type RecordRequest struct {
	CategoryID  int64   `json:"category_id" binding:"required"`
	OccurredOn  string  `json:"occurred_on" binding:"required"`
	Amount      Money   `json:"amount" binding:"required"`
	Description *string `json:"description" binding:"omitempty,max=128"`
}
type RecordPatch struct {
	CategoryID       *int64  `json:"category_id"`
	OccurredOn       *string `json:"occurred_on"`
	Amount           *Money  `json:"amount"`
	Description      *string `json:"description"`
	ClearDescription bool    `json:"-"`
}
type RecordFilters struct {
	DateFrom    string
	DateTo      string
	CreatedFrom string
	CreatedTo   string
	AmountMin   *Money
	AmountMax   *Money
	CategoryID  *int64
	Description string
	Cursor      string
}
type RecordsPage struct {
	Items      []Record `json:"items"`
	NextCursor *string  `json:"next_cursor"`
}
type BreakdownItem struct {
	Category   CategorySummary `json:"category"`
	Amount     Money           `json:"amount"`
	Percentage float64         `json:"percentage"`
	Kind       string          `json:"kind,omitempty"`
}
type Breakdown struct {
	Total Money           `json:"total"`
	Items []BreakdownItem `json:"items"`
}
type SeriesItem struct {
	PeriodStart string `json:"period_start"`
	Income      Money  `json:"income"`
	Expense     Money  `json:"expense"`
	Balance     Money  `json:"balance"`
}
type Series struct {
	Interval string       `json:"interval"`
	Items    []SeriesItem `json:"items"`
}

type CategoryList struct {
	Items         []*Category `json:"items"`
	OrderRevision string      `json:"order_revision"`
}
type CategoryMove struct {
	ParentID      *int64 `json:"parent_id"`
	BeforeID      *int64 `json:"before_id"`
	AfterID       *int64 `json:"after_id"`
	OrderRevision string `json:"order_revision"`
}
type CategoryAction struct {
	Operation string
	ID        int64
	Create    CategoryRequest
	Patch     CategoryPatch
	Move      CategoryMove
	Expected  CategoryDeletionPreview
	ETag      string
}
type CategoryOutcome struct {
	Category      *Category `json:"category,omitempty"`
	OrderRevision string    `json:"order_revision,omitempty"`
	Deleted       bool      `json:"deleted,omitempty"`
}
