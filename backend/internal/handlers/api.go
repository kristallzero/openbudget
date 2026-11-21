package handlers

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/services"
)

type API struct {
	service        *services.Service
	secureCookies  bool
	cookieSameSite http.SameSite
	ImportMaxBytes int64
	ImportMaxRows  int
	logger         *slog.Logger
	authLimiter    gin.HandlerFunc
	loginGuard     *loginGuard
	importUpload   chan struct{}
}

func NewAPI(service *services.Service, production bool, sameSite string, logger *slog.Logger) *API {
	policy := http.SameSiteLaxMode
	if sameSite == "none" {
		policy = http.SameSiteNoneMode
	}
	return &API{
		service:        service,
		secureCookies:  production,
		cookieSameSite: policy,
		logger:         logger,
		authLimiter:    newRateLimiter(20, time.Minute),
		loginGuard:     newLoginGuard(),
		importUpload:   make(chan struct{}, 1),
	}
}
