package handlers

import (
	"encoding/json"
	"fmt"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (a *API) quote(c *gin.Context) {
	v, err := a.service.Quote(c, userID(c), c.Query("currency"), c.Query("date"))
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(200, v)
}
func (a *API) records(c *gin.Context) {
	limit, err := strconv.Atoi(c.DefaultQuery("limit", "100"))
	if err != nil {
		fail(c, 400, "VALIDATION_ERROR", "Invalid limit.")
		return
	}
	f := models.JournalFilters{Type: c.DefaultQuery("record_type", "all"), Sort: c.DefaultQuery("sort", "occurred_on"), Direction: c.DefaultQuery("direction", "desc"), DateFrom: c.Query("date_from"), DateTo: c.Query("date_to"), CreatedFrom: c.Query("created_from"), CreatedTo: c.Query("created_to"), AmountMin: c.Query("amount_min"), AmountMax: c.Query("amount_max"), Currency: c.Query("currency"), Description: c.Query("description")}
	if id := c.Query("category_id"); id != "" {
		v, e := strconv.ParseInt(id, 10, 64)
		if e != nil || v < 1 {
			fail(c, 400, "VALIDATION_ERROR", "Invalid category.")
			return
		}
		f.CategoryID = &v
	}
	if raw := c.Query("subtree"); raw != "" {
		v, e := strconv.ParseBool(raw)
		if e != nil {
			fail(c, 400, "VALIDATION_ERROR", "Invalid subtree filter.")
			return
		}
		f.Subtree = v
	}
	page, err := a.service.JournalList(c, userID(c), f, limit, c.Query("cursor"))
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(200, page)
}
func (a *API) journalWrite(c *gin.Context, operation string, id int64, status int) {
	key, tag, body, ok := mutationInput(c, operation != "create")
	if !ok {
		return
	}
	var input models.JournalInput
	if operation != "delete" {
		var raw map[string]json.RawMessage
		if json.Unmarshal(body, &raw) != nil || len(raw) == 0 {
			fail(c, 400, "VALIDATION_ERROR", "Invalid record.")
			return
		}
		for name, value := range raw {
			switch name {
			case "category_id", "occurred_on", "amount", "currency", "manual_rate", "quote_token", "currency_change_confirmed":
				if string(value) == "null" {
					fail(c, 400, "VALIDATION_ERROR", "Record fields cannot be null.")
					return
				}
			case "deferred_conversion":
				var fields map[string]json.RawMessage
				if json.Unmarshal(value, &fields) != nil || fields == nil || string(fields["rate"]) == "null" || string(fields["effective_date"]) == "null" {
					fail(c, 400, "VALIDATION_ERROR", "Deferred conversion must be an object without null fields.")
					return
				}
			case "description":
				if string(value) == "null" {
					input.ClearDescription = true
				}
			default:
				fail(c, 400, "VALIDATION_ERROR", "Unknown record field.")
				return
			}
		}
		if !bindJSON(c, &input, "Invalid record.") {
			return
		}
	}
	fp := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	out, err := a.service.JournalMutation(c, userID(c), key, fp, models.JournalAction{Operation: operation, ID: id, ETag: tag, Input: input})
	if err != nil {
		failError(c, err)
		return
	}
	if status == 204 {
		c.Status(status)
		return
	}
	c.Header("ETag", out.Record.ETag)
	c.JSON(status, out.Record)
}
func (a *API) createRecord(c *gin.Context) { a.journalWrite(c, "create", 0, 201) }
func (a *API) record(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	v, err := a.service.JournalDetail(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", v.ETag)
	c.JSON(200, v)
}
func (a *API) updateRecord(c *gin.Context) {
	id, ok := parseID(c)
	if ok {
		a.journalWrite(c, "update", id, 200)
	}
}
func (a *API) deleteRecord(c *gin.Context) {
	id, ok := parseID(c)
	if ok {
		a.journalWrite(c, "delete", id, 204)
	}
}

func (a *API) reconcileRecordRate(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	tag := c.GetHeader("If-Match")
	if tag == "" {
		fail(c, 428, "PRECONDITION_REQUIRED", "If-Match is required.")
		return
	}
	record, err := a.service.ReconcileJournalRate(c, userID(c), id, tag)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", record.ETag)
	c.JSON(200, record)
}

func (a *API) moveRecord(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	key, tag, body, ok := mutationInput(c, true)
	if !ok {
		return
	}
	var move models.JournalMove
	if !bindJSON(c, &move, "Invalid record move.") {
		return
	}
	if !validDate(move.OccurredOn) || move.OrderRevision == "" || move.BeforeID != nil && *move.BeforeID < 1 || move.AfterID != nil && *move.AfterID < 1 {
		fail(c, 400, "VALIDATION_ERROR", "Invalid record move.")
		return
	}
	fp := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	out, err := a.service.JournalMutation(c, userID(c), key, fp, models.JournalAction{Operation: "move", ID: id, ETag: tag, Move: move})
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", out.Record.ETag)
	c.JSON(200, out)
}

func validDate(value string) bool {
	_, err := time.Parse("2006-01-02", value)
	return err == nil
}

func recordFilters(c *gin.Context) (models.RecordFilters, error) {
	filters := models.RecordFilters{
		DateFrom:    c.Query("date_from"),
		DateTo:      c.Query("date_to"),
		CreatedFrom: c.Query("created_from"),
		CreatedTo:   c.Query("created_to"),
		Description: c.Query("description"),
		Cursor:      c.Query("cursor"),
	}
	for _, value := range []string{filters.DateFrom, filters.DateTo} {
		if value != "" && !validDate(value) {
			return filters, fmt.Errorf("dates must use YYYY-MM-DD")
		}
	}
	for _, value := range []string{filters.CreatedFrom, filters.CreatedTo} {
		if value != "" {
			if _, err := time.Parse(time.RFC3339, value); err != nil {
				return filters, fmt.Errorf("creation dates must use RFC 3339")
			}
		}
	}
	if utf8.RuneCountInString(filters.Description) > 128 {
		return filters, fmt.Errorf("description must be at most 128 characters")
	}
	if value := c.Query("amount_min"); value != "" {
		amount, err := models.ParseMoney(value)
		if err != nil {
			return filters, err
		}
		filters.AmountMin = &amount
	}
	if value := c.Query("amount_max"); value != "" {
		amount, err := models.ParseMoney(value)
		if err != nil {
			return filters, err
		}
		filters.AmountMax = &amount
	}
	if filters.AmountMin != nil && filters.AmountMax != nil && *filters.AmountMin > *filters.AmountMax {
		return filters, fmt.Errorf("amount_min cannot exceed amount_max")
	}
	if value := c.Query("category_id"); value != "" {
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id < 1 {
			return filters, fmt.Errorf("category_id must be a positive integer")
		}
		filters.CategoryID = &id
	}
	return filters, nil
}
