package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"testing"

	"github.com/kristallzero/openbudget/backend/internal/models"
)

type syncTestEntry struct {
	Kind     string
	ID       int64
	Position *string
	Item     json.RawMessage
}

type syncTestPage struct {
	Cursor                string
	HasMore               bool   `json:"has_more"`
	RecordOrderRevision   string `json:"record_order_revision"`
	CategoryOrderRevision string `json:"category_order_revision"`
	Changes               []syncTestEntry
}

func TestDesktopSyncPagerReplaysOnlyChangedResources(t *testing.T) {
	const feed = "/api/v1/sync/changes"
	h := newProductHTTP(t)
	read := func(query string) (page syncTestPage) {
		t.Helper()
		decodeHTTP(t, h.request("GET", feed+query, nil, nil, 200), &page)
		return page
	}
	createCategory := func(name string, parentID *int64) (category models.Category) {
		t.Helper()
		decodeHTTP(t, h.request("POST", "/api/v1/categories", map[string]any{
			"name": name, "record_type": "expense", "parent_id": parentID,
		}, nil, 201), &category)
		return category
	}
	createRecord := func(category models.Category, amount string) (record models.JournalRecord) {
		t.Helper()
		decodeHTTP(t, h.request("POST", "/api/v1/records", map[string]any{
			"category_id": category.ID, "occurred_on": "2026-01-12", "amount": amount, "currency": "USD",
		}, nil, 201), &record)
		return record
	}
	root := createCategory("Root", nil)
	child := createCategory("Child", &root.ID)
	first := createRecord(root, "8.10")
	second := createRecord(child, "3.00")
	third := createRecord(child, "4.00")
	before := read("")
	if before.Cursor == "0" || before.HasMore || len(before.Changes) != 0 {
		t.Fatalf("head should establish the bootstrap cursor: %#v", before)
	}
	same := read("?after=" + before.Cursor)
	if same.HasMore || same.Cursor != before.Cursor || len(same.Changes) != 0 {
		t.Fatalf("unchanged state should return an empty page: %#v", same)
	}
	categoryPath := fmt.Sprintf("/api/v1/categories/%d", child.ID)
	recordPath := fmt.Sprintf("/api/v1/records/%d", third.ID)
	tag := func(value string) map[string]string { return map[string]string{"If-Match": value} }
	decodeHTTP(t, h.request("PATCH", categoryPath, map[string]any{"name": "Updated child"}, tag(child.ETag), 200), &child)
	var move struct {
		Record models.JournalRecord
	}
	decodeHTTP(t, h.request("POST", recordPath+"/move", map[string]any{
		"occurred_on": third.OccurredOn, "before_id": first.ID, "order_revision": before.RecordOrderRevision,
	}, tag(third.ETag), 200), &move)
	h.request("DELETE", fmt.Sprintf("/api/v1/records/%d", second.ID), nil, tag(second.ETag), 204)

	seen := make(map[string]map[int64]syncTestEntry)
	next := before.Cursor
	for i := 0; i < 6; i++ {
		page := read("?after=" + next + "&limit=1")
		a, _ := strconv.ParseInt(next, 10, 64)
		b, _ := strconv.ParseInt(page.Cursor, 10, 64)
		if len(page.Changes) != 1 || b <= a {
			t.Fatalf("page cannot be resumed: %#v", page)
		}
		change := page.Changes[0]
		if seen[change.Kind] == nil {
			seen[change.Kind] = make(map[int64]syncTestEntry)
		}
		if _, duplicate := seen[change.Kind][change.ID]; duplicate {
			t.Fatalf("duplicate change for %s %d", change.Kind, change.ID)
		}
		seen[change.Kind][change.ID] = change
		next = page.Cursor
		if !page.HasMore {
			if page.RecordOrderRevision == before.RecordOrderRevision {
				t.Fatalf("record order revision did not move: %#v", page)
			}
			break
		}
	}

	categoryChange := seen["categories"][child.ID]
	var updated models.Category
	if err := json.Unmarshal(categoryChange.Item, &updated); err != nil || updated.Name != child.Name || updated.ETag != child.ETag {
		t.Fatalf("category edit was not delivered: %#v, %v", categoryChange, err)
	}
	movedChange := seen["records"][third.ID]
	var moved models.JournalRecord
	if err := json.Unmarshal(movedChange.Item, &moved); err != nil || movedChange.Position == nil ||
		*movedChange.Position != strconv.FormatInt(move.Record.Position, 10) || moved.Category.Name != child.Name {
		t.Fatalf("record move was not delivered: %#v, %v", movedChange, err)
	}
	deleted := seen["records"][second.ID]
	if string(deleted.Item) != "null" || deleted.Position != nil {
		t.Fatalf("expected tombstone: %#v", deleted)
	}
	if _, found := seen["categories"][root.ID]; found {
		t.Fatal("unrelated category was sent")
	}
	if after := read("?after=" + next); len(after.Changes) != 0 || after.Cursor != next {
		t.Fatalf("terminal cursor was not stable: %#v", after)
	}
	h.request("GET", feed+"?after=-1", nil, nil, 409)
	h.request("GET", feed+"?after=9223372036854775807", nil, nil, 409)
	h.request("GET", feed+"?after=0&limit=1001", nil, nil, 400)
	h.request("GET", feed, nil, map[string]string{"Authorization": ""}, 401)

	other := newProductHTTP(t)
	var isolated syncTestPage
	decodeHTTP(t, other.request("GET", feed+"?after=0", nil, nil, 200), &isolated)
	if isolated.Cursor != "0" || len(isolated.Changes) != 0 {
		t.Fatalf("feed leaked across accounts: %#v", isolated)
	}
}
