package handlers

import (
	"log/slog"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kristallzero/openbudget/backend/internal/services"
)

type API struct {
	service       *services.Service
	secureCookies bool
	logger        *slog.Logger
	authLimiter   gin.HandlerFunc
}

func NewAPI(service *services.Service, production bool, logger *slog.Logger) *API {
	return &API{
		service:       service,
		secureCookies: production,
		logger:        logger,
		authLimiter:   newRateLimiter(20, time.Minute),
	}
}
