package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (a *API) records(c *gin.Context) {
	recordType, ok := typeQuery(c)
	if !ok {
		return
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "100"))
	if limit < 1 || limit > 1000 {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 1000.")
		return
	}
	filters, err := recordFilters(c)
	if err != nil {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
		return
	}
	records, err := a.service.Records(c, userID(c), recordType, limit, filters)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, records)
}

func (a *API) createRecord(c *gin.Context) {
	var request models.RecordRequest
	if !bindJSON(c, &request, "Invalid record.") {
		return
	}
	record, err := a.service.CreateRecord(c, userID(c), request)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusCreated, record)
}

func (a *API) record(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	record, err := a.service.Record(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, record)
}

func (a *API) updateRecord(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	var raw map[string]json.RawMessage
	if !bindJSON(c, &raw, "Invalid record update.") {
		return
	}
	patch := models.RecordPatch{}
	for field := range raw {
		switch field {
		case "category_id", "occurred_on", "amount", "description":
		default:
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Unknown field: "+field+".")
			return
		}
	}
	if value, exists := raw["category_id"]; exists {
		var categoryID int64
		if err := json.Unmarshal(value, &categoryID); err != nil || categoryID < 1 {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "category_id must be a positive integer.")
			return
		}
		patch.CategoryID = &categoryID
	}
	if value, exists := raw["occurred_on"]; exists {
		var occurredOn string
		if err := json.Unmarshal(value, &occurredOn); err != nil || !validDate(occurredOn) {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "occurred_on must be YYYY-MM-DD.")
			return
		}
		patch.OccurredOn = &occurredOn
	}
	if value, exists := raw["amount"]; exists {
		var amount models.Money
		if err := json.Unmarshal(value, &amount); err != nil {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
			return
		}
		patch.Amount = &amount
	}
	if value, exists := raw["description"]; exists {
		if string(value) == "null" {
			patch.ClearDescription = true
		} else {
			var description string
			if err := json.Unmarshal(value, &description); err != nil || utf8.RuneCountInString(description) > 128 {
				fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "description must be at most 128 characters or null.")
				return
			}
			patch.Description = &description
		}
	}
	if len(raw) == 0 {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "At least one field is required.")
		return
	}
	record, err := a.service.UpdateRecord(c, userID(c), id, patch)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, record)
}

func (a *API) deleteRecord(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	if err := a.service.DeleteRecord(c, userID(c), id); err != nil {
		failError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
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
