package handlers

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

func (a *API) desktopSyncChanges(c *gin.Context) {
	limit, err := strconv.Atoi(c.DefaultQuery("limit", "1000"))
	if err != nil {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Invalid sync page size.")
		return
	}
	var cursor *string
	if value, exists := c.GetQuery("after"); exists {
		cursor = &value
	}
	page, err := a.service.DesktopSyncChanges(c, userID(c), cursor, limit)
	if err != nil {
		failError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.JSON(http.StatusOK, page)
}
