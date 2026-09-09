package config

import (
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"

	"github.com/joho/godotenv"
)

type Config struct {
	Environment string
	HTTPHost    string
	HTTPPort    int
	LogLevel    string
	DatabaseURL string
}

func Load() (Config, error) {
	// A missing .env is fine: deployment configuration is normally injected by
	// the environment. A local .env, if present, supplements it.
	if err := godotenv.Load("../.env", ".env"); err != nil && !os.IsNotExist(err) {
		return Config{}, fmt.Errorf("read .env: %w", err)
	}

	port, err := strconv.Atoi(envOrDefault("HTTP_PORT", "8080"))
	if err != nil || port < 1 || port > 65535 {
		return Config{}, fmt.Errorf("HTTP_PORT must be a valid port")
	}

	return Config{
		Environment: envOrDefault("APP_ENV", "development"),
		HTTPHost:    envOrDefault("HTTP_HOST", "0.0.0.0"),
		HTTPPort:    port,
		LogLevel:    envOrDefault("LOG_LEVEL", "info"),
		DatabaseURL: os.Getenv("DATABASE_URL"),
	}, nil
}

func (c Config) HTTPAddress() string {
	return fmt.Sprintf("%s:%d", c.HTTPHost, c.HTTPPort)
}

func ParseLogLevel(value string) slog.Level {
	switch strings.ToLower(value) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

func envOrDefault(key, fallback string) string {
	if value, exists := os.LookupEnv(key); exists && value != "" {
		return value
	}
	return fallback
}
