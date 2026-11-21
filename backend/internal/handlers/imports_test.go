package handlers

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestConcurrentUploadIsRejected(t *testing.T) {
	api := NewAPI(nil, false, "lax", slog.New(slog.NewTextHandler(io.Discard, nil)))
	api.importUpload <- struct{}{}
	router := gin.New()
	router.POST("/imports", api.createImport)

	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/imports?format=csv", nil))
	if response.Code != http.StatusTooManyRequests || response.Header().Get("Retry-After") == "" {
		t.Fatalf("concurrent upload returned %d: %s", response.Code, response.Body.String())
	}

	<-api.importUpload
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/imports?format=csv", nil))
	if response.Code != http.StatusBadRequest || len(api.importUpload) != 0 {
		t.Fatalf("invalid upload returned %d, active slots %d", response.Code, len(api.importUpload))
	}
}
