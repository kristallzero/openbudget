package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (a *API) applySyncCurrency(c *gin.Context) {
	key, _, body, ok := mutationInput(c, false)
	if !ok {
		return
	}
	var change models.SyncCurrencyChange
	if !bindJSON(c, &change, "Invalid reporting currency change.") {
		return
	}
	fingerprint := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), "", body)
	if err := a.service.ApplySyncCurrency(c, userID(c), key, fingerprint, change); err != nil {
		failError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
