package handlers

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/kristallzero/openbudget/backend/internal/apperrors"
)

func (a *API) auth() gin.HandlerFunc {
	return func(c *gin.Context) {
		token := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
		id, err := a.service.UserID(token)
		if err != nil {
			fail(c, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication is required.")
			c.Abort()
			return
		}
		c.Set("user_id", id)
		c.Next()
	}
}

func userID(c *gin.Context) int64 { return c.MustGet("user_id").(int64) }

func fail(c *gin.Context, status int, code, message string) {
	c.JSON(status, gin.H{"error": gin.H{"code": code, "message": message}})
}

func bindJSON(c *gin.Context, destination any, invalidMessage string) bool {
	if err := c.ShouldBindJSON(destination); err != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(err, &maxBytesError) {
			fail(c, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "Request body exceeds 1 MiB.")
		} else {
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", invalidMessage)
		}
		return false
	}
	return true
}

func failError(c *gin.Context, err error) {
	if kind, message, ok := apperrors.Details(err); ok {
		switch kind {
		case apperrors.PreconditionFailed:
			fail(c, http.StatusPreconditionFailed, "PRECONDITION_FAILED", message)
		case apperrors.IdempotencyConflict:
			fail(c, http.StatusConflict, "IDEMPOTENCY_CONFLICT", message)
		case apperrors.Validation:
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", message)
		case apperrors.NotFound:
			fail(c, http.StatusNotFound, "NOT_FOUND", message)
		case apperrors.Conflict:
			fail(c, http.StatusConflict, "CONFLICT", message)
		case apperrors.Unauthorized:
			fail(c, http.StatusUnauthorized, "UNAUTHORIZED", message)
		default:
			slog.ErrorContext(c.Request.Context(), "request failed", "error", apperrors.Cause(err))
			fail(c, http.StatusInternalServerError, "INTERNAL_ERROR", "The request could not be completed.")
		}
		return
	}
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "The requested resource was not found.")
		return
	}
	var pgError *pgconn.PgError
	if errors.As(err, &pgError) {
		switch pgError.Code {
		case "23505":
			fail(c, http.StatusConflict, "CONFLICT", "A resource with those values already exists.")
			return
		case "23503":
			fail(c, http.StatusConflict, "CONFLICT", "The resource is still in use or references an invalid resource.")
			return
		case "23514", "22P02", "22007":
			fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "The supplied values are invalid.")
			return
		}
	}
	slog.ErrorContext(c.Request.Context(), "request failed", "error", err)
	fail(c, http.StatusInternalServerError, "INTERNAL_ERROR", "The request could not be completed.")
}

func parseID(c *gin.Context) (int64, bool) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id < 1 {
		fail(c, http.StatusBadRequest, "VALIDATION_ERROR", "Invalid identifier.")
		return 0, false
	}
	return id, true
}
