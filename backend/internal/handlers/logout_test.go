package handlers

import (
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/services"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type failingLogoutStore struct{ services.Store }

func (failingLogoutStore) RevokeSession(context.Context, string) error {
	return errors.New("database unavailable")
}
func TestLogoutFailurePreservesCookieForRetry(t *testing.T) {
	gin.SetMode(gin.TestMode)
	api := NewAPI(services.New(failingLogoutStore{}, "test-secret"), true, "none", slog.New(slog.NewTextHandler(io.Discard, nil)))
	r := gin.New()
	r.POST("/logout", api.logout)
	request := httptest.NewRequest(http.MethodPost, "/logout", nil)
	request.AddCookie(&http.Cookie{Name: "refresh_token", Value: "token"})
	response := httptest.NewRecorder()
	r.ServeHTTP(response, request)
	if response.Code != 500 || response.Header().Get("Set-Cookie") != "" {
		t.Fatalf("response %d cookies %q", response.Code, response.Header().Get("Set-Cookie"))
	}
}

type successfulLogoutStore struct{ services.Store }

func (successfulLogoutStore) RevokeSession(context.Context, string) error { return nil }
func TestLogoutClearCookieUsesConfiguredSameSite(t *testing.T) {
	gin.SetMode(gin.TestMode)
	api := NewAPI(services.New(successfulLogoutStore{}, "test-secret"), true, "none", slog.New(slog.NewTextHandler(io.Discard, nil)))
	r := gin.New()
	r.POST("/logout", api.logout)
	req := httptest.NewRequest(http.MethodPost, "/logout", nil)
	req.AddCookie(&http.Cookie{Name: "refresh_token", Value: "token"})
	out := httptest.NewRecorder()
	r.ServeHTTP(out, req)
	cookie := out.Header().Get("Set-Cookie")
	if out.Code != 204 || !strings.Contains(cookie, "SameSite=None") || !strings.Contains(cookie, "Secure") {
		t.Fatalf("response %d cookie %s", out.Code, cookie)
	}
}
