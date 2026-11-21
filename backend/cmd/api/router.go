package main

import (
	"fmt"
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"

	"github.com/kristallzero/openbudget/backend/internal/config"
	"github.com/kristallzero/openbudget/backend/internal/handlers"
)

func newRouter(cfg config.Config, healthHandler *handlers.HealthHandler, apiHandler *handlers.API) (*gin.Engine, error) {
	if cfg.Environment == "production" {
		gin.SetMode(gin.ReleaseMode)
	} else {
		gin.SetMode(gin.DebugMode)
	}

	router := gin.New()
	if err := router.SetTrustedProxies(cfg.TrustedProxies); err != nil {
		return nil, err
	}
	binding.EnableDecoderDisallowUnknownFields = true
	router.Use(gin.LoggerWithConfig(gin.LoggerConfig{
		Output: os.Stdout,
		Formatter: func(p gin.LogFormatterParams) string {
			return fmt.Sprintf("%s %s %d %s\n", p.Method, p.Request.URL.EscapedPath(), p.StatusCode, p.Latency)
		},
	}), gin.Recovery(), cors(cfg.WebOrigin), requestBodyLimitWithImports(1<<20, cfg.ImportMaxBytes), authOrigin(cfg.WebOrigin))
	router.GET("/health/live", healthHandler.Live)
	router.GET("/health/ready", healthHandler.Ready)
	apiHandler.Register(router.Group("/api/v1"))
	return router, nil
}

func requestBodyLimit(bytes int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, bytes)
		c.Next()
	}
}

func cors(origin string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Access-Control-Allow-Origin", origin)
		c.Header("Access-Control-Allow-Credentials", "true")
		c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, If-Match, If-None-Match, Idempotency-Key")
		c.Header("Access-Control-Expose-Headers", "ETag, Content-Disposition, Retry-After, X-Session-Revoked")
		c.Header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
		if c.Request.Method == http.MethodOptions {
			c.Status(http.StatusNoContent)
			c.Abort()
			return
		}
		c.Next()
	}
}

func authOrigin(allowed string) gin.HandlerFunc {
	return func(c *gin.Context) {
		path := c.Request.URL.Path
		if c.Request.Method == http.MethodPost && (path == "/api/v1/auth/refresh" || path == "/api/v1/auth/logout") {
			origin := c.GetHeader("Origin")
			if origin != "" && origin != allowed {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"code": "FORBIDDEN", "message": "Origin is not allowed."}})
				return
			}
		}
		c.Next()
	}
}

func requestBodyLimitWithImports(defaultBytes, importBytes int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		limit := defaultBytes
		if c.Request.Method == http.MethodPost && c.Request.URL.Path == "/api/v1/imports" {
			limit = importBytes
			if c.Request.ContentLength > limit {
				c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, gin.H{
					"error": gin.H{"code": "REQUEST_TOO_LARGE", "message": "Import exceeds the configured size limit."},
				})
				return
			}
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
		c.Next()
	}
}
