package handlers

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"io"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"
)

func typeQuery(c *gin.Context) (models.RecordType, bool) {
	typ := models.RecordType(c.Query("record_type"))
	if typ != models.Income && typ != models.Expense {
		fail(c, 400, "VALIDATION_ERROR", "record_type must be income or expense.")
		return "", false
	}
	return typ, true
}
func (a *API) categories(c *gin.Context) {
	typ, ok := typeQuery(c)
	if !ok {
		return
	}
	list, err := a.service.CategoryList(c, userID(c), typ, c.DefaultQuery("sort", "manual"), c.DefaultQuery("direction", "asc"))
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(200, list)
}
func (a *API) category(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	v, err := a.service.CategoryDetail(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", v.ETag)
	c.JSON(200, v)
}
func mutationInput(c *gin.Context, requiresTag bool) (string, string, []byte, bool) {
	tag := c.GetHeader("If-Match")
	if requiresTag && tag == "" {
		fail(c, 428, "PRECONDITION_REQUIRED", "If-Match is required.")
		return "", "", nil, false
	}
	key := c.GetHeader("Idempotency-Key")
	if len(key) < 1 || len(key) > 128 || strings.TrimSpace(key) != key {
		fail(c, 400, "VALIDATION_ERROR", "Idempotency-Key must contain 1 to 128 characters.")
		return "", "", nil, false
	}
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		fail(c, 413, "REQUEST_TOO_LARGE", "Request body exceeds the configured limit.")
		return "", "", nil, false
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	return key, tag, body, true
}
func (a *API) executeCategory(c *gin.Context, key, tag string, body []byte, action models.CategoryAction, status int) {
	action.ETag = tag
	fp := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	out, err := a.service.CategoryMutation(c, userID(c), key, fp, action)
	if err != nil {
		failError(c, err)
		return
	}
	if out.Category != nil {
		c.Header("ETag", out.Category.ETag)
	}
	if status == 204 {
		c.Status(status)
	} else if action.Operation == "move" {
		c.JSON(status, out)
	} else {
		c.JSON(status, out.Category)
	}
}
func (a *API) createCategory(c *gin.Context) {
	key, tag, body, ok := mutationInput(c, false)
	if !ok {
		return
	}
	var req models.CategoryRequest
	if !bindJSON(c, &req, "Invalid category.") {
		return
	}
	a.executeCategory(c, key, tag, body, models.CategoryAction{Operation: "create", Create: req}, 201)
}
func (a *API) updateCategory(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	key, tag, body, ok := mutationInput(c, true)
	if !ok {
		return
	}
	var raw map[string]json.RawMessage
	if !bindJSON(c, &raw, "Invalid category update.") {
		return
	}
	value, exists := raw["name"]
	if len(raw) != 1 || !exists || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
		fail(c, 400, "VALIDATION_ERROR", "A category name is required.")
		return
	}
	var name string
	if err := json.Unmarshal(value, &name); err != nil || strings.TrimSpace(name) == "" || utf8.RuneCountInString(name) > 128 {
		fail(c, 400, "VALIDATION_ERROR", "Invalid category name.")
		return
	}
	a.executeCategory(c, key, tag, body, models.CategoryAction{Operation: "update", ID: id, Patch: models.CategoryPatch{Name: &name}}, 200)
}
func (a *API) moveCategory(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	key, tag, body, ok := mutationInput(c, true)
	if !ok {
		return
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(body, &raw) != nil || raw["parent_id"] == nil || raw["order_revision"] == nil {
		fail(c, 400, "VALIDATION_ERROR", "parent_id and order_revision are required.")
		return
	}
	var move models.CategoryMove
	if !bindJSON(c, &move, "Invalid category move.") {
		return
	}
	if move.ParentID != nil && *move.ParentID < 1 || move.BeforeID != nil && *move.BeforeID < 1 || move.AfterID != nil && *move.AfterID < 1 || move.OrderRevision == "" {
		fail(c, 400, "VALIDATION_ERROR", "Invalid category move.")
		return
	}
	a.executeCategory(c, key, tag, body, models.CategoryAction{Operation: "move", ID: id, Move: move}, 200)
}
func (a *API) deleteCategory(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	key, tag, body, ok := mutationInput(c, true)
	if !ok {
		return
	}
	cc, ce := strconv.ParseInt(c.Query("expected_category_count"), 10, 64)
	rc, re := strconv.ParseInt(c.Query("expected_record_count"), 10, 64)
	snapshot := c.Query("expected_snapshot")
	if ce != nil || re != nil || cc < 1 || rc < 0 || len(snapshot) != 64 || snapshot != strings.ToLower(snapshot) {
		fail(c, 400, "VALIDATION_ERROR", "Expected deletion preview is required.")
		return
	}
	if _, err := hex.DecodeString(snapshot); err != nil {
		fail(c, 400, "VALIDATION_ERROR", "Expected deletion preview is required.")
		return
	}
	a.executeCategory(c, key, tag, body, models.CategoryAction{Operation: "delete", ID: id, Expected: models.CategoryDeletionPreview{CategoryCount: cc, RecordCount: rc, Snapshot: snapshot}}, 204)
}
func (a *API) categoryDeletionPreview(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	v, err := a.service.CategoryDeletionPreview(c, userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, v)
}
