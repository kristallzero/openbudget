package handlers

import (
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func typeQuery(c *gin.Context) (models.RecordType, bool) {
	recordType := models.RecordType(c.Query("record_type"))
	if recordType != models.Income && recordType != models.Expense {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "record_type must be income or expense.")
		return "", false
	}
	return recordType, true
}

func (a *API) categories(c *gin.Context) {
	recordType, ok := typeQuery(c)
	if !ok {
		return
	}
	categories, err := a.service.Categories(c, userID(c), recordType)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, categories)
}

func (a *API) createCategory(c *gin.Context) {
	var request models.CategoryRequest
	if !bindJSON(c, &request, "Invalid category.") {
		return
	}
	category, err := a.service.CreateCategory(c, userID(c), request)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusCreated, category)
}

func (a *API) category(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	category, err := a.service.Category(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, category)
}

func (a *API) updateCategory(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	var raw map[string]json.RawMessage
	if !bindJSON(c, &raw, "Invalid category update.") {
		return
	}
	patch := models.CategoryPatch{}
	for field := range raw {
		if field != "name" && field != "parent_id" {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Unknown field: "+field+".")
			return
		}
	}
	if len(raw) == 0 {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "At least one field is required.")
		return
	}
	if value, exists := raw["name"]; exists {
		var name string
		if err := json.Unmarshal(value, &name); err != nil || strings.TrimSpace(name) == "" || utf8.RuneCountInString(name) > 128 {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "name must be a non-empty string of at most 128 characters.")
			return
		}
		patch.Name = &name
	}
	if value, exists := raw["parent_id"]; exists {
		if string(value) == "null" {
			patch.ClearParent = true
		} else {
			var parentID int64
			if err := json.Unmarshal(value, &parentID); err != nil || parentID < 1 {
				fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "parent_id must be an integer or null.")
				return
			}
			patch.ParentID = &parentID
		}
	}
	category, err := a.service.UpdateCategory(c, userID(c), id, patch)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, category)
}

func (a *API) deleteCategory(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	categoryCount, categoryErr := strconv.ParseInt(c.Query("expected_category_count"), 10, 64)
	recordCount, recordErr := strconv.ParseInt(c.Query("expected_record_count"), 10, 64)
	snapshot := c.Query("expected_snapshot")
	if categoryErr != nil || recordErr != nil || categoryCount < 1 || recordCount < 0 || len(snapshot) != 64 || snapshot != strings.ToLower(snapshot) {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Expected deletion preview is required.")
		return
	}
	if _, err := hex.DecodeString(snapshot); err != nil {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Expected deletion preview is required.")
		return
	}
	expected := models.CategoryDeletionPreview{CategoryCount: categoryCount, RecordCount: recordCount, Snapshot: snapshot}
	if err := a.service.DeleteCategory(c, userID(c), id, expected); err != nil {
		failError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (a *API) categoryDeletionPreview(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	preview, err := a.service.CategoryDeletionPreview(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, preview)
}
