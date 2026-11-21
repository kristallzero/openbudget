package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/models"
)

func accountTagPrefix(id int64) string { return fmt.Sprintf("\"account-%d-", id) }

func accountTag(u models.User) string {
	return accountTagPrefix(u.ID) + strconv.FormatInt(u.Version, 10) + "\""
}

// If-None-Match uses weak comparison and can contain multiple quoted tags.
func matchesIfNoneMatch(value, current string) bool {
	if strings.Trim(value, " \t") == "*" {
		return true
	}
	for {
		value = strings.TrimPrefix(strings.TrimLeft(value, " \t,"), "W/")
		if !strings.HasPrefix(value, "\"") {
			return false
		}
		opaque, rest, ok := strings.Cut(value[1:], "\"")
		value = strings.TrimLeft(rest, " \t")
		if !ok || value != "" && value[0] != ',' {
			return false
		}
		if "\""+opaque+"\"" == current {
			return true
		}
	}
}

func (a *API) account(c *gin.Context) {
	u, err := a.service.Account(c, userID(c))
	if err != nil {
		failError(c, err)
		return
	}
	tag := accountTag(u)
	c.Header("ETag", tag)
	c.Header("Cache-Control", "private, no-cache")
	c.Writer.Header().Add("Vary", "Authorization")
	if matchesIfNoneMatch(strings.Join(c.Request.Header.Values("If-None-Match"), ","), tag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.JSON(http.StatusOK, u)
}
func (a *API) updateAccount(c *gin.Context) {
	tag := c.GetHeader("If-Match")
	if tag == "" {
		fail(c, http.StatusPreconditionRequired, "PRECONDITION_REQUIRED", "If-Match is required.")
		return
	}
	id := userID(c)
	rawVersion, scoped := strings.CutPrefix(tag, accountTagPrefix(id))
	if !scoped {
		// Accept the old write validator for drafts and retries started before the tag format changed.
		rawVersion = strings.TrimPrefix(tag, "\"account-")
	}
	rawVersion, quoted := strings.CutSuffix(rawVersion, "\"")
	version, err := strconv.ParseInt(rawVersion, 10, 64)
	if !quoted || err != nil || version < 1 || !strings.HasPrefix(tag, "\"account-") {
		fail(c, http.StatusPreconditionFailed, "PRECONDITION_FAILED", "If-Match is invalid.")
		return
	}
	key := c.GetHeader("Idempotency-Key")
	if len(key) < 1 || len(key) > 128 || strings.TrimSpace(key) != key {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Idempotency-Key must contain 1 to 128 characters.")
		return
	}
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		fail(c, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "Request body exceeds 1 MiB.")
		return
	}
	var envelope map[string]json.RawMessage
	if json.Unmarshal(body, &envelope) == nil {
		for name := range envelope {
			switch name {
			case "email", "current_password", "new_password", "preferences":
			default:
				fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Unknown account property.")
				return
			}
		}
		if raw, ok := envelope["preferences"]; ok {
			if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
				fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "preferences must be an object.")
				return
			}
			var fields map[string]json.RawMessage
			if json.Unmarshal(raw, &fields) == nil {
				for name, value := range fields {
					switch name {
					case "theme", "language", "date_format", "timezone", "record_sort", "record_sort_direction", "category_sort", "category_sort_direction":
					default:
						fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Unknown preference property.")
						return
					}
					if bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
						fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Preference values cannot be null.")
						return
					}
				}
			}
		}
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	var request models.UpdateAccountRequest
	if !bindJSON(c, &request, "Invalid account update.") {
		return
	}
	fingerprint := a.service.RequestFingerprint(c.Request.Method, c.Request.URL.RequestURI(), tag, body)
	u, err := a.service.UpdateAccount(c.Request.Context(), id, request, key, fingerprint, version)
	if err != nil {
		failError(c, err)
		return
	}
	if u.SessionsRevoked {
		c.Header("X-Session-Revoked", "true")
		a.clearRefreshCookie(c)
	}
	c.Header("ETag", accountTag(u))
	c.JSON(http.StatusOK, u)
}
