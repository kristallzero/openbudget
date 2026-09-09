# OpenBudget contributor guide

- Keep the project as a monorepo: `backend`, `web`, and the contract in `api`.
- Treat `api/openapi.yaml` as the API source of truth. Regenerate `api/openapi.json` with `scripts/generate-openapi.sh` after changing it.
- Keep API and documentation text in English.
- Backend dependencies flow from HTTP handlers to services to repositories. Construct them in `cmd/api/main.go`; do not create dependencies inside handlers.
- Use native `pgx/v5` and `pgxpool`, not `database/sql`.
- Do not add Android, iOS, Electron, landing-page, CI, or CD projects in this task.
- Preserve the intentionally feature-free 0.1.0-dev scaffold unless a later task expands the scope.
