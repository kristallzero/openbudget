package config

import (
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/joho/godotenv"
)

const (
	MaxImportBytes = 5 << 20
	MaxImportRows  = 5000
)

type Config struct {
	Environment     string
	HTTPHost        string
	HTTPPort        int
	LogLevel        string
	DatabaseURL     string
	JWTSecret       string
	WebOrigin       string
	CookieSameSite  string
	ImportMaxBytes  int64
	ImportMaxRows   int
	TrustedProxies  []string
	ExchangeBaseURL string
}

func Load() (Config, error) {
	if err := godotenv.Load("../.env", ".env"); err != nil && !os.IsNotExist(err) {
		return Config{}, fmt.Errorf("read .env: %w", err)
	}
	port, err := strconv.Atoi(envOrDefault("HTTP_PORT", "8080"))
	if err != nil || port < 1 || port > 65535 {
		return Config{}, fmt.Errorf("HTTP_PORT must be a valid port")
	}
	secret := os.Getenv("JWT_SECRET")
	if len(secret) < 32 {
		return Config{}, fmt.Errorf("JWT_SECRET must contain at least 32 characters")
	}
	environment := envOrDefault("APP_ENV", "development")
	if environment != "development" && environment != "test" && environment != "production" {
		return Config{}, fmt.Errorf("APP_ENV must be development, test, or production")
	}
	if environment == "production" && secret == "change-this-development-secret-to-at-least-32-characters" {
		return Config{}, fmt.Errorf("JWT_SECRET must not use the documented development value in production")
	}
	databaseURL := os.Getenv("DATABASE_URL")
	if strings.TrimSpace(databaseURL) == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required")
	}
	webOrigin := envOrDefault("WEB_ORIGIN", "http://localhost:5173")
	parsedOrigin, err := url.Parse(webOrigin)
	if err != nil || (parsedOrigin.Scheme != "http" && parsedOrigin.Scheme != "https") || parsedOrigin.Host == "" || parsedOrigin.Path != "" || parsedOrigin.User != nil || parsedOrigin.RawQuery != "" || parsedOrigin.Fragment != "" {
		return Config{}, fmt.Errorf("WEB_ORIGIN must be an HTTP origin without a path")
	}
	cookieSameSite := envOrDefault("COOKIE_SAME_SITE", "lax")
	if cookieSameSite != "lax" && cookieSameSite != "none" {
		return Config{}, fmt.Errorf("COOKIE_SAME_SITE must be lax or none")
	}
	if cookieSameSite == "none" && environment != "production" {
		return Config{}, fmt.Errorf("COOKIE_SAME_SITE=none requires production and secure cookies")
	}
	importBytes, e := strconv.ParseInt(envOrDefault("IMPORT_MAX_BYTES", strconv.Itoa(MaxImportBytes)), 10, 64)
	if e != nil || importBytes < 1 || importBytes > MaxImportBytes {
		return Config{}, fmt.Errorf("IMPORT_MAX_BYTES must be between 1 and %d", MaxImportBytes)
	}
	importRows, e := strconv.Atoi(envOrDefault("IMPORT_MAX_ROWS", strconv.Itoa(MaxImportRows)))
	if e != nil || importRows < 1 || importRows > MaxImportRows {
		return Config{}, fmt.Errorf("IMPORT_MAX_ROWS must be between 1 and %d", MaxImportRows)
	}
	trustedProxies, err := parseTrustedProxies(os.Getenv("TRUSTED_PROXIES"))
	if err != nil {
		return Config{}, err
	}
	exchangeBaseURL := envOrDefault("EXCHANGE_BASE_URL", "https://api.frankfurter.dev")
	exchangeURL, err := url.Parse(exchangeBaseURL)
	if err != nil || (exchangeURL.Scheme != "http" && exchangeURL.Scheme != "https") || exchangeURL.Hostname() == "" || exchangeURL.User != nil || exchangeURL.RawQuery != "" || exchangeURL.Fragment != "" {
		return Config{}, fmt.Errorf("EXCHANGE_BASE_URL must be an HTTP URL without credentials, query parameters or fragment")
	}
	return Config{
		Environment:     environment,
		HTTPHost:        envOrDefault("HTTP_HOST", "0.0.0.0"),
		HTTPPort:        port,
		LogLevel:        envOrDefault("LOG_LEVEL", "info"),
		DatabaseURL:     databaseURL,
		JWTSecret:       secret,
		WebOrigin:       webOrigin,
		CookieSameSite:  cookieSameSite,
		ImportMaxBytes:  importBytes,
		ImportMaxRows:   importRows,
		TrustedProxies:  trustedProxies,
		ExchangeBaseURL: exchangeBaseURL,
	}, nil
}

func parseTrustedProxies(value string) ([]string, error) {
	if strings.TrimSpace(value) == "" {
		return nil, nil
	}
	proxies := make([]string, 0)
	for _, entry := range strings.Split(value, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if net.ParseIP(entry) == nil {
			if _, _, err := net.ParseCIDR(entry); err != nil {
				return nil, fmt.Errorf("TRUSTED_PROXIES contains invalid IP or CIDR %q", entry)
			}
		}
		proxies = append(proxies, entry)
	}
	return proxies, nil
}

func (c Config) HTTPAddress() string { return fmt.Sprintf("%s:%d", c.HTTPHost, c.HTTPPort) }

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
