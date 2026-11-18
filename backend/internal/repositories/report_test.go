package repositories

import (
	"testing"
	"time"
)

func TestReportCategoryDepthAndDirectParent(t *testing.T) {
	root, child, grand := int64(1), int64(2), int64(3)
	cats := map[int64]breakdownCategory{1: {id: 1, hasChildren: true}, 2: {id: 2, parent: &root, hasChildren: true}, 3: {id: 3, parent: &child}}
	for _, tc := range []struct {
		id         int64
		root       *int64
		level      int
		want       int64
		unassigned bool
	}{{grand, nil, 1, root, false}, {grand, nil, 2, child, false}, {grand, &root, 1, child, false}, {grand, &root, 2, grand, false}, {root, &root, 1, root, true}} {
		id, ok, unassigned := reportCategoryBucket(cats, tc.id, tc.root, tc.level)
		if !ok || id != tc.want || unassigned != tc.unassigned {
			t.Errorf("got %d,%v,%v want %d,%v", id, ok, unassigned, tc.want, tc.unassigned)
		}
	}
}
func TestReportBucketBounds(t *testing.T) {
	d := time.Date(2026, 11, 15, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct{ interval, start, end string }{{"day", "2026-11-15", "2026-11-15"}, {"week", "2026-11-09", "2026-11-15"}, {"month", "2026-11-01", "2026-11-30"}, {"quarter", "2026-10-01", "2026-12-31"}, {"year", "2026-01-01", "2026-12-31"}} {
		start, end := reportBounds(d, tc.interval)
		if start.Format("2006-01-02") != tc.start || end.Format("2006-01-02") != tc.end {
			t.Errorf("%s %s %s", tc.interval, start, end)
		}
	}
}
