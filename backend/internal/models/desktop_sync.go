package models

// DesktopSyncChange carries the latest representation of a changed entity.
// A nil Item is a tombstone.
type DesktopSyncChange struct {
	Kind     string  `json:"kind"`
	ID       int64   `json:"id"`
	Position *string `json:"position"`
	Item     any     `json:"item"`
}

type DesktopSyncPage struct {
	Cursor                string              `json:"cursor"`
	HasMore               bool                `json:"has_more"`
	RecordOrderRevision   string              `json:"record_order_revision"`
	CategoryOrderRevision string              `json:"category_order_revision"`
	Changes               []DesktopSyncChange `json:"changes"`
}
