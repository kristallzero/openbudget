package handlers

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

func (a *API) breakdown(c *gin.Context) {
	recordType, ok := typeQuery(c)
	if !ok {
		return
	}
	from, to := c.Query("date_from"), c.Query("date_to")
	if (from != "" && !validDate(from)) || (to != "" && !validDate(to)) {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "date_from and date_to must use YYYY-MM-DD.")
		return
	}
	var rootID *int64
	if raw := c.Query("root_category_id"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "root_category_id must be a positive integer.")
			return
		}
		rootID = &id
	}
	level := 1
	if raw, exists := c.GetQuery("level"); exists {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 5 {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "level must be between 1 and 5.")
			return
		}
		level = parsed
		if rootID != nil {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "level cannot be combined with root_category_id.")
			return
		}
	}
	breakdown, err := a.service.BreakdownExact(c, userID(c), recordType, from, to, rootID, level)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, breakdown)
}

func (a *API) series(c *gin.Context) {
	interval := c.DefaultQuery("interval", "month")
	series, err := a.service.SeriesExact(c, userID(c), c.Query("date_from"), c.Query("date_to"), interval)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, series)
}
