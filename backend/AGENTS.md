# Backend guide

- Follow the dependency direction: handlers -> services -> repositories -> database.
- Use `context.Context` for I/O and `log/slog` for structured logging.
- Keep transport-specific code in `internal/handlers` and business rules in `internal/services`.
- Register routes and construct dependencies manually in `cmd/api/main.go`.
- New migrations must be golang-migrate-compatible SQL files in `migrations`.
