# OpenBudget

OpenBudget is a self-hosted personal budgeting application. Copyright (C) 2026
OpenBudget contributors. It is licensed under the GNU Affero General Public
License v3.0 or later.

This repository is the in-progress `0.1.0-dev` release. It provides accounts,
category and record CRUD, server-side analytics data, and a small web interface
for the main budgeting flow. CSV/XLSX import/export, account deletion, device
management, native clients, and other later work remain out of scope.

## Quick start

Prerequisites: Go 1.27.1, Node.js 22 or newer, and npm.

```sh
cp .env.example .env
docker compose up -d postgres
docker compose --profile tools run --rm migrate
cd backend && go run ./cmd/api
```

The backend listens on `http://localhost:8080`; health endpoints are
`/health/live` and `/health/ready`, and the versioned API is under `/api/v1`.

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

Run each command in a separate terminal. Before starting the backend, start
PostgreSQL and apply migrations as shown above.

For development PostgreSQL only:

```sh
docker compose up -d postgres
docker compose --profile tools run --rm migrate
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
It is implemented by the backend and consumed by an `openapi-fetch` client typed
from the checked-in `openapi-typescript` output. Regenerate both contract JSON
and web types after editing the YAML:

```sh
./scripts/generate-openapi.sh
npm --prefix web run generate:api
```

Run `npm --prefix web run check:api` to verify that the generated types are current.

### Containerized application

For a production-shaped local run, set a non-default `JWT_SECRET` in `.env`,
then start the database, apply its migrations, and start the app profile:

```sh
docker compose up -d postgres
docker compose --profile tools run --rm migrate
docker compose --profile app up --build
```

The web container is available at `http://localhost:8088` and the API at
`http://localhost:8080`. The supplied Nginx deployment configuration is a
separate reverse-proxy starting point.

## Project layout

- `api/` — OpenAPI contract and its generated JSON copy
- `backend/` — Go HTTP service
- `web/` — React application
- `deployments/` — deployment configuration starting points
- `docs/decisions/` — architectural decisions
- `scripts/` — repository utility scripts

See [ARCHITECTURE.md](ARCHITECTURE.md), [ROADMAP.md](ROADMAP.md), and [CONTRIBUTING.md](CONTRIBUTING.md).

## Verification

```sh
cd backend && go test ./...
cd ../web && npm run lint && npm test && npm run build
```

Repository integration tests run when `TEST_DATABASE_URL` is set. With the
Compose PostgreSQL service running, use the local database URL from `.env`.
After starting the app profile, `node scripts/e2e-api.mjs` exercises health,
authentication, empty collections, records, analytics, refresh rotation, and
strict request validation through the Nginx proxy.
