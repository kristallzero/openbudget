# Backend guide

- Follow handlers → services → repositories → database. Keep HTTP concerns in
  `internal/handlers`, business rules in `internal/services`, and PostgreSQL
  queries in `internal/repositories`. Register routes and wire dependencies in
  `cmd/api/main.go`. Use native `pgx/v5` and `pgxpool`, `context.Context` for
  I/O, and `log/slog` for structured logging.
- Use golang-migrate-compatible SQL pairs in `migrations/`. Verify schema and
  data changes against an isolated PostgreSQL database.
- Preserve account scoping and authoritative integer minor-unit calculations.
  Match request validation and response/error behavior to `api/openapi.yaml`.
- Run affected Go tests during development. Use `go test ./...` from
  `backend/` for the backend suite. Repository integration tests require
  `TEST_DATABASE_URL` pointing at a disposable PostgreSQL database.
