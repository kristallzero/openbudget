package handlers

import (
	"encoding/json"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
	"net/http"
)

func (a *API) createImport(c *gin.Context) {
	select {
	case a.importUpload <- struct{}{}:
		defer func() { <-a.importUpload }()
	default:
		c.Header("Retry-After", "5")
		fail(c, http.StatusTooManyRequests, "RATE_LIMITED", "Another upload is being processed. Try again shortly.")
		return
	}

	key, tag, body, ok := mutationInput(c, false)
	if !ok {
		return
	}
	format := portability.Format(c.Query("format"))
	if format != portability.CSV && format != portability.TSV && format != portability.XLSX {
		fail(c, 400, "VALIDATION_ERROR", "Choose csv, tsv or xlsx.")
		return
	}
	table, err := portability.ReadBytes(c.Request.Context(), format, body, portability.Options{
		Limits: portability.Limits{MaxBytes: a.ImportMaxBytes, MaxRows: a.ImportMaxRows, MaxUnzipBytes: 32 << 20},
		Sheet:  c.Query("sheet"),
	})
	if err != nil {
		if len(table.Sheets) > 1 && c.Query("sheet") == "" {
			c.JSON(400, gin.H{"error": gin.H{"code": "SHEET_SELECTION_REQUIRED", "message": "Select a worksheet before importing."}, "sheets": table.Sheets})
			return
		}
		if errors.Is(err, portability.ErrSize) {
			fail(c, 413, "REQUEST_TOO_LARGE", "Import exceeds the configured size limit.")
			return
		}
		fail(c, 400, "VALIDATION_ERROR", err.Error())
		return
	}
	// Decode portable text encoding before mapping, preserving values and row numbers.
	hasPortableVersion := false
	for _, name := range table.Columns {
		if name == "schema_version" {
			hasPortableVersion = true
			break
		}
	}
	if hasPortableVersion {
		empty := table
		empty.Rows = nil
		if _, e := portability.DecodePortable(empty); e != nil {
			fail(c, 400, "VALIDATION_ERROR", "Invalid portable headers: "+e.Error())
			return
		}
		index := map[string]int{}
		for i, name := range table.Columns {
			index[name] = i
		}
		const errorColumn = "__openbudget_portable_error"
		if _, exists := index[errorColumn]; exists {
			fail(c, 400, "VALIDATION_ERROR", "Reserved import column.")
			return
		}
		errorIndex := len(table.Columns)
		table.Columns = append(table.Columns, errorColumn)
		for i := range table.Rows {
			if len(table.Rows[i].Values) < len(table.Columns) {
				table.Rows[i].Values = append(table.Rows[i].Values, make([]string, len(table.Columns)-len(table.Rows[i].Values))...)
			}
			single := table
			single.Rows = []portability.Row{table.Rows[i]}
			decoded, e := portability.DecodePortable(single)
			if e != nil {
				table.Rows[i].Values[errorIndex] = e.Error()
				continue
			}
			r := decoded[0]
			path, _ := json.Marshal(r.CategoryPath)
			values := map[string]string{"source": r.Source, "source_account": r.SourceAccount, "source_id": r.SourceID, "record_type": r.RecordType, "category_path": string(path), "amount": r.Amount, "currency": r.Currency, "occurred_on": r.OccurredOn, "description": r.Description, "conversion": string(r.Conversion)}
			for name, value := range values {
				table.Rows[i].Values[index[name]] = value
			}
		}
	}

	fp := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	job, err := a.service.ImportMutation(c.Request.Context(), userID(c), key, fp, models.ImportAction{Operation: "create", Format: string(format), Table: table})
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(http.StatusCreated, job)
}
func (a *API) getImport(c *gin.Context) {
	id, ok := validJobID(c)
	if !ok {
		return
	}
	job, err := a.service.ImportJob(c.Request.Context(), userID(c), id)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(200, job)
}
func (a *API) importWrite(c *gin.Context, operation string) {
	id, ok := validJobID(c)
	if !ok {
		return
	}
	key, tag, body, ok := mutationInput(c, true)
	if !ok {
		return
	}
	action := models.ImportAction{Operation: operation, ID: id, ETag: tag}
	switch operation {
	case "configure":
		var req models.ImportConfig
		if !bindJSON(c, &req, "Invalid import mapping.") {
			return
		}
		action.Configuration = &req
	case "commit":
		var req struct {
			ConfirmPartial bool `json:"confirm_partial"`
		}
		if !bindJSON(c, &req, "Invalid import confirmation.") {
			return
		}
		action.ConfirmPartial = req.ConfirmPartial
	case "cancel":
		if len(body) > 0 {
			fail(c, 400, "VALIDATION_ERROR", "Request body is not accepted.")
			return
		}
	}
	fp := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	job, err := a.service.ImportMutation(c.Request.Context(), userID(c), key, fp, action)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(200, job)
}
func (a *API) configureImport(c *gin.Context) { a.importWrite(c, "configure") }
func (a *API) commitImport(c *gin.Context)    { a.importWrite(c, "commit") }
func (a *API) cancelImport(c *gin.Context)    { a.importWrite(c, "cancel") }
func (a *API) importStatus(c *gin.Context) {
	key := c.Query("key")
	if key == "" || len(key) > 128 {
		fail(c, 400, "VALIDATION_ERROR", "Import idempotency key is required.")
		return
	}
	job, err := a.service.ImportByKey(c.Request.Context(), userID(c), key)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("ETag", job.ETag)
	c.JSON(200, job)
}
