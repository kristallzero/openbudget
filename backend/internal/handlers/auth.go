package handlers

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func (a *API) tokens(c *gin.Context, status int, access, refresh string) {
	c.SetSameSite(a.cookieSameSite)
	c.SetCookie("refresh_token", refresh, 30*24*3600, "/api/v1/auth", "", a.secureCookies, true)
	c.JSON(status, gin.H{"access_token": access, "token_type": "Bearer", "expires_in": 900})
}

func (a *API) register(c *gin.Context) {
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		fail(c, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "Request body exceeds 1 MiB.")
		return
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(body, &raw) == nil {
		for name := range raw {
			switch name {
			case "email", "password", "timezone":
			default:
				fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Unknown registration property.")
				return
			}
		}
		if value, ok := raw["timezone"]; ok && bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Timezone must be a string.")
			return
		}
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	var request models.RegisterRequest
	if !bindJSON(c, &request, "Invalid registration request.") {
		return
	}
	_, access, refresh, err := a.service.Register(c.Request.Context(), request)
	if err != nil {
		failError(c, err)
		return
	}
	a.tokens(c, http.StatusCreated, access, refresh)
}

func (a *API) login(c *gin.Context) {
	var request models.LoginRequest
	if !bindJSON(c, &request, "Invalid login request.") {
		return
	}
	_, access, refresh, err := a.service.Login(c.Request.Context(), request)
	if err != nil {
		failError(c, err)
		return
	}
	a.tokens(c, http.StatusOK, access, refresh)
}

func (a *API) refresh(c *gin.Context) {
	token, err := c.Cookie("refresh_token")
	if err != nil {
		fail(c, http.StatusUnauthorized, "UNAUTHORIZED", "Refresh token is missing.")
		return
	}
	access, next, err := a.service.Refresh(c.Request.Context(), token)
	if err != nil {
		failError(c, err)
		return
	}
	a.tokens(c, http.StatusOK, access, next)
}

func (a *API) clearRefreshCookie(c *gin.Context) {
	c.SetSameSite(a.cookieSameSite)
	c.SetCookie("refresh_token", "", -1, "/api/v1/auth", "", a.secureCookies, true)
}

func (a *API) logout(c *gin.Context) {
	if token, err := c.Cookie("refresh_token"); err == nil {
		if err := a.service.Logout(c.Request.Context(), token); err != nil {
			a.logger.WarnContext(c.Request.Context(), "could not revoke refresh session", "error", err)
			failError(c, err)
			return
		}
	}
	a.clearRefreshCookie(c)
	c.Status(http.StatusNoContent)
}
