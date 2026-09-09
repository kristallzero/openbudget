# OpenBudget

OpenBudget is a self-hosted personal budgeting application. Copyright (C) 2026
OpenBudget contributors. It is licensed under the GNU Affero General Public
License v3.0 or later.

This repository is the `0.1.0-dev` foundation. It intentionally contains only a runnable Go health service and a minimal React application shell. Authentication, accounts, categories, records, charts, and database schema migrations are out of scope for this task.

## Quick start

Prerequisites: Go 1.27.1, Node.js 22 or newer, and npm.

```sh
cp .env.example .env
cd backend && go run ./cmd/api
```

The backend listens on `http://localhost:8080` and exposes `/health/live` and `/health/ready`.

In another terminal:

```sh
cd web
npm install
npm run dev
```

The web app is served by Vite, normally at `http://localhost:5173`.

### Helper scripts

After installing the web dependencies once with `cd web && npm install`, the
same development servers can be started from the repository root:

```sh
./scripts/dev-backend.sh
./scripts/dev-web.sh
```

Run each command in a separate terminal. The scripts deliberately do not start
PostgreSQL because the initial health-only backend does not yet connect to it.

For development PostgreSQL only:

```sh
docker compose up -d postgres
```

The database is stored in the named `openbudget-postgres-data` volume. Stop the
container with `docker compose stop postgres`; this keeps the data volume.

## Contract

`api/openapi.yaml` is authoritative. After changing it, regenerate the
checked-in `api/openapi.json` from the repository root:

```sh
cd web && npm install
cd ..
./scripts/generate-openapi.sh
```

The generator uses the web workspace's locked development dependencies.

The contract documents `/api/v1`, authentication, account settings, category and
record CRUD, filtering and cursor pagination, decimal API amounts backed by
`BIGINT amount_minor`, nested categories limited to depth five, and analytics.
None of those product routes are implemented yet.

## Project layout

- `api/` — OpenAPI contract and its generated JSON copy
- `backend/` — Go HTTP service
- `web/` — React application
- `deployments/` — deployment configuration starting points
- `docs/decisions/` — architectural decisions
- `scripts/` — repository utility scripts

See [ARCHITECTURE.md](ARCHITECTURE.md), [ROADMAP.md](ROADMAP.md), and [CONTRIBUTING.md](CONTRIBUTING.md).
