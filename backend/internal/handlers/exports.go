package handlers

import (
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
	"github.com/kristallzero/openbudget/backend/internal/portability"
)

func (a *API) exportRecords(c *gin.Context) {
	f := models.JournalFilters{Type: c.DefaultQuery("record_type", "all"), Sort: c.DefaultQuery("sort", "occurred_on"), Direction: c.DefaultQuery("direction", "desc"), DateFrom: c.Query("date_from"), DateTo: c.Query("date_to"), CreatedFrom: c.Query("created_from"), CreatedTo: c.Query("created_to"), AmountMin: c.Query("amount_min"), AmountMax: c.Query("amount_max"), Currency: c.Query("currency"), Description: c.Query("description")}
	if raw := c.Query("category_id"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			fail(c, 400, "VALIDATION_ERROR", "Invalid category.")
			return
		}
		f.CategoryID = &id
	}
	if raw := c.Query("subtree"); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			fail(c, 400, "VALIDATION_ERROR", "Invalid subtree filter.")
			return
		}
		f.Subtree = value
	}
	format := portability.Format(c.DefaultQuery("format", "csv"))
	data, err := a.service.ExportJournal(c, userID(c), f, c.DefaultQuery("scope", "filtered"), format)
	if err != nil {
		failError(c, err)
		return
	}
	contentType := map[portability.Format]string{portability.CSV: "text/csv; charset=utf-8", portability.TSV: "text/tab-separated-values; charset=utf-8", portability.XLSX: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}[format]
	c.Header("Content-Disposition", `attachment; filename="openbudget-transactions.`+string(format)+`"`)
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(200, contentType, data)
}
