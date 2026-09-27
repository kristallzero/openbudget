package config

import "testing"

func setRequiredEnvironment(t *testing.T) {
	t.Helper()
	t.Setenv("HTTP_PORT", "8080")
	t.Setenv("DATABASE_URL", "postgres://openbudget:openbudget@localhost/openbudget")
	t.Setenv("WEB_ORIGIN", "http://localhost:5173")
}

func TestLoadRejectsDevelopmentSecretInProduction(t *testing.T) {
	setRequiredEnvironment(t)
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET", "change-this-development-secret-to-at-least-32-characters")
	if _, err := Load(); err == nil {
		t.Fatal("development secret was accepted in production")
	}
}

func TestLoadRejectsUnknownEnvironment(t *testing.T) {
	setRequiredEnvironment(t)
	t.Setenv("APP_ENV", "prod")
	t.Setenv("JWT_SECRET", "a-secret-that-is-long-enough-for-tests")
	if _, err := Load(); err == nil {
		t.Fatal("unknown environment was accepted")
	}
}

func TestLoadRejectsInvalidTrustedProxy(t *testing.T) {
	setRequiredEnvironment(t)
	t.Setenv("APP_ENV", "development")
	t.Setenv("JWT_SECRET", "a-secret-that-is-long-enough-for-tests")
	t.Setenv("TRUSTED_PROXIES", "not-a-network")
	if _, err := Load(); err == nil {
		t.Fatal("invalid trusted proxy was accepted")
	}
}
