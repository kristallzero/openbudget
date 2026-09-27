package repositories

import (
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/models"
)

func TestBreakdownBucketAtSelectedLevel(t *testing.T) {
	root := int64(1)
	child := int64(2)
	categories := map[int64]breakdownCategory{
		1: {id: 1, name: "Food"},
		2: {id: 2, parent: &root, name: "Groceries"},
		3: {id: 3, parent: &child, name: "Produce"},
		4: {id: 4, name: "Housing"},
	}
	for _, test := range []struct {
		name       string
		categoryID int64
		level      int
		want       int64
	}{
		{name: "root level", categoryID: 3, level: 1, want: 1},
		{name: "child level", categoryID: 3, level: 2, want: 2},
		{name: "grandchild level", categoryID: 3, level: 3, want: 3},
		{name: "shallower leaf persists", categoryID: 4, level: 3, want: 4},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, ok, unassigned := breakdownBucket(categories, test.categoryID, nil, test.level)
			if !ok || got != test.want || unassigned {
				t.Fatalf("level %d category %d: bucket=%d included=%t unassigned=%t, want %d", test.level, test.categoryID, got, ok, unassigned, test.want)
			}
		})
	}
}

func TestBreakdownAtDeeperLevelKeepsDirectParentRecordsSeparate(t *testing.T) {
	root := int64(1)
	child := int64(2)
	categories := map[int64]breakdownCategory{
		1: {id: 1, name: "Food", hasChildren: true},
		2: {id: 2, parent: &root, name: "Groceries", hasChildren: true},
		3: {id: 3, parent: &child, name: "Produce"},
		4: {id: 4, name: "Housing"},
	}
	amounts := map[int64]models.Money{1: 20, 2: 30, 3: 50, 4: 40}

	breakdown := aggregateBreakdown(categories, amounts, nil, 3)
	if breakdown.Total != 140 || len(breakdown.Items) != 4 {
		t.Fatalf("total=%v items=%v, want 140 and 4 items", breakdown.Total, breakdown.Items)
	}
	for index, want := range []struct {
		id     int64
		amount models.Money
		kind   string
	}{
		{id: 3, amount: 50},
		{id: 4, amount: 40},
		{id: 2, amount: 30, kind: "unassigned"},
		{id: 1, amount: 20, kind: "unassigned"},
	} {
		item := breakdown.Items[index]
		if item.Category.ID != want.id || item.Amount != want.amount || item.Kind != want.kind {
			t.Fatalf("item %d = %+v, want id=%d amount=%v kind=%q", index, item, want.id, want.amount, want.kind)
		}
	}
}
