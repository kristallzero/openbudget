package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestRequestBodyLimit(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(requestBodyLimit(4))
	router.POST("/", func(c *gin.Context) {
		var body map[string]any
		if err := c.ShouldBindJSON(&body); err != nil {
			c.Status(http.StatusRequestEntityTooLarge)
			return
		}
		c.Status(http.StatusNoContent)
	})
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"too":"large"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d", response.Code)
	}
}

func TestAccountConditionalRequestPreflight(t *testing.T) {
	const origin = "https://app.example"
	router := gin.New()
	router.Use(cors(origin))
	request := httptest.NewRequest(http.MethodOptions, "/api/v1/account", nil)
	request.Header.Set("Origin", origin)
	request.Header.Set("Access-Control-Request-Method", http.MethodGet)
	request.Header.Set("Access-Control-Request-Headers", "authorization,if-none-match")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	allowed := strings.ToLower(response.Header().Get("Access-Control-Allow-Headers"))
	if response.Code != http.StatusNoContent || response.Header().Get("Access-Control-Allow-Origin") != origin ||
		!strings.Contains(allowed, "if-none-match") || !strings.Contains(allowed, "authorization") {
		t.Fatalf("unexpected preflight: status=%d headers=%v", response.Code, response.Header())
	}
}

func TestRefreshRejectsForeignOrigin(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(authOrigin("https://app.example"))
	router.POST("/api/v1/auth/refresh", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	for _, tc := range []struct {
		origin string
		status int
	}{{"https://evil.example", 403}, {"https://app.example", 204}, {"", 204}} {
		request := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", nil)
		if tc.origin != "" {
			request.Header.Set("Origin", tc.origin)
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != tc.status {
			t.Fatalf("origin %q status %d", tc.origin, response.Code)
		}
	}
}
