package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (a *API) account(c *gin.Context) {
	account, err := a.service.Account(c, userID(c))
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, account)
}

func (a *API) updateAccount(c *gin.Context) {
	var request models.UpdateAccountRequest
	if !bindJSON(c, &request, "Invalid account update.") {
		return
	}
	account, err := a.service.UpdateAccount(c, userID(c), request)
	if err != nil {
		failError(c, err)
		return
	}
	c.JSON(http.StatusOK, account)
}
