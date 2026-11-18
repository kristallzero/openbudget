package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/kristallzero/openbudget/backend/internal/config"
	"github.com/kristallzero/openbudget/backend/internal/database"
	"github.com/kristallzero/openbudget/backend/internal/exchange"
	"github.com/kristallzero/openbudget/backend/internal/handlers"
	"github.com/kristallzero/openbudget/backend/internal/repositories"
	"github.com/kristallzero/openbudget/backend/internal/services"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "%v\n", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return fmt.Errorf("load configuration: %w", err)
	}

	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: config.ParseLogLevel(cfg.LogLevel),
	}))
	slog.SetDefault(logger)

	connectContext, cancelConnect := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelConnect()
	pool, err := database.NewPool(connectContext, cfg.DatabaseURL)
	if err != nil {
		return fmt.Errorf("configure PostgreSQL pool: %w", err)
	}
	defer pool.Close()
	if err = pool.Ping(connectContext); err != nil {
		return fmt.Errorf("connect to PostgreSQL: %w", err)
	}

	repository := repositories.New(pool)
	healthService := services.NewHealthService(repository)
	healthHandler := handlers.NewHealthHandler(healthService)
	apiService := services.NewWithExchange(repository, cfg.JWTSecret, exchange.New(cfg.ExchangeBaseURL, nil))
	apiHandler := handlers.NewAPI(apiService, cfg.Environment == "production", cfg.CookieSameSite, logger)
	apiHandler.ImportMaxBytes = cfg.ImportMaxBytes
	apiHandler.ImportMaxRows = cfg.ImportMaxRows
	router, err := newRouter(cfg, healthHandler, apiHandler)
	if err != nil {
		return fmt.Errorf("configure HTTP router: %w", err)
	}

	server := &http.Server{
		Addr:              cfg.HTTPAddress(),
		Handler:           router,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	serverErrors := make(chan error, 1)
	go func() {
		logger.Info("HTTP server starting", "address", server.Addr, "environment", cfg.Environment)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErrors <- err
		}
	}()

	signalContext, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()
	select {
	case err := <-serverErrors:
		return fmt.Errorf("HTTP server failed: %w", err)
	case <-signalContext.Done():
	}

	shutdownContext, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	logger.Info("HTTP server shutting down")
	if err := server.Shutdown(shutdownContext); err != nil {
		return fmt.Errorf("graceful shutdown failed: %w", err)
	}
	return nil
}
