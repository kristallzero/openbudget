package config

import "testing"

func acceptedEnvironment(t *testing.T) {
	t.Helper()
	for key, value := range map[string]string{"APP_ENV": "test", "JWT_SECRET": "isolated-config-test-secret-at-least-32-characters", "DATABASE_URL": "postgres://test@127.0.0.1/isolated", "HTTP_PORT": "8080", "HTTP_HOST": "127.0.0.1", "WEB_ORIGIN": "http://localhost:5173", "COOKIE_SAME_SITE": "lax", "IMPORT_MAX_BYTES": "5242880", "IMPORT_MAX_ROWS": "5000", "TRUSTED_PROXIES": ""} {
		t.Setenv(key, value)
	}
}

func TestCrossSiteCookiePolicyRequiresSecureProduction(t *testing.T) {
	acceptedEnvironment(t)
	t.Setenv("COOKIE_SAME_SITE", "none")
	if _, err := Load(); err == nil {
		t.Fatal("cross-site cookies accepted without secure production cookies")
	}
	t.Setenv("APP_ENV", "production")
	t.Setenv("WEB_ORIGIN", "https://budget.example.test")
	cfg, err := Load()
	if err != nil || cfg.CookieSameSite != "none" {
		t.Fatalf("secure opt-in rejected: %v", err)
	}
	t.Setenv("COOKIE_SAME_SITE", "strict")
	if _, err := Load(); err == nil {
		t.Fatal("unsupported cookie policy accepted")
	}
}

func TestImportLimitsAndHTTPOriginsAreValidated(t *testing.T) {
	for _, invalid := range []struct{ key, value string }{
		{"IMPORT_MAX_BYTES", "0"}, {"IMPORT_MAX_BYTES", "5242881"}, {"IMPORT_MAX_BYTES", "ten"},
		{"IMPORT_MAX_ROWS", "0"}, {"IMPORT_MAX_ROWS", "5001"}, {"IMPORT_MAX_ROWS", "ten"},
		{"HTTP_PORT", "0"}, {"HTTP_PORT", "65536"}, {"HTTP_PORT", "eight"},
		{"JWT_SECRET", "short"}, {"DATABASE_URL", " "},
		{"WEB_ORIGIN", "ftp://example.test"}, {"WEB_ORIGIN", "https://example.test/path"}, {"WEB_ORIGIN", "https://user@example.test"}, {"WEB_ORIGIN", "https://example.test?q=1"}, {"WEB_ORIGIN", "https://example.test#fragment"}, {"WEB_ORIGIN", "http://"},
	} {
		t.Run(invalid.key+"/"+invalid.value, func(t *testing.T) {
			acceptedEnvironment(t)
			t.Setenv(invalid.key, invalid.value)
			if _, err := Load(); err == nil {
				t.Fatalf("accepted invalid %s", invalid.key)
			}
		})
	}
	acceptedEnvironment(t)
	t.Setenv("TRUSTED_PROXIES", "127.0.0.1, ,10.0.0.0/8,::1")
	cfg, err := Load()
	if err != nil || len(cfg.TrustedProxies) != 3 || cfg.ImportMaxBytes != MaxImportBytes || cfg.ImportMaxRows != MaxImportRows || cfg.HTTPAddress() != "127.0.0.1:8080" {
		t.Fatalf("validated configuration: %+v %v", cfg, err)
	}
}
