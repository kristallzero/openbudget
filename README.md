# OpenBudget

OpenBudget is a self-hosted personal budgeting application. Copyright (C) 2026
OpenBudget contributors. It is licensed under the GNU Affero General Public
License v3.0 or later.

This repository is the `0.1.0-dev` implementation. The responsive web app uses
React Aria Components and an owned Material 3 Expressive UI kit. It supports
English and Russian, light/dark themes, transactions, category trees,
reporting, historical currency conversion and CSV/TSV/XLSX portability.
See [verification results](docs/verification.md) for checks and remaining
verification limits, and [ROADMAP.md](ROADMAP.md) for the delivery boundary. Native applications,
account recovery, and device management are deferred.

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
transaction CRUD, filtering and cursor pagination, nested categories limited to
depth five, reporting, currency-change previews and portable files. Transaction
amounts and report totals are decimal strings backed by exact `NUMERIC(38,0)`
minor units. Currency precision and stored conversion snapshots are authoritative.
It is implemented by the backend and consumed by an `openapi-fetch` client typed
from the checked-in `openapi-typescript` output. Regenerate both contract JSON
and web types after editing the YAML:

```sh
./scripts/generate-openapi.sh
npm --prefix web run generate:api
```

Run `npm --prefix web run check:api` to verify that the generated types are current.

### Desktop app

The Electron client reuses the web interface and supports local transactions
and reports from its first launch. See the [desktop build and run
instructions](desktop/README.md) and [synchronization rules](docs/desktop-sync.md).

### Android app

The native Kotlin and Compose app opens a local budget on first launch. It
supports transactions, categories, reports and portable files offline. Sign
in to sync with OpenBudget on the web and desktop. See the [Android build and
run instructions](android/README.md) and the [delivery plan](docs/android-plan.md).

During `0.1.0-dev`, the API contract may change incompatibly. Apply the
versioned database migrations when updating the server. API compatibility
support begins with completed `0.1.0`.

### Server and file settings

The browser uses the same-origin API by default. `VITE_API_BASE_URL` supplies a
different build-time default; the sign-in screen also lets a user explicitly
apply a custom server. Its `WEB_ORIGIN` must match the browser origin.
Refresh cookies default to `COOKIE_SAME_SITE=lax`. For a cross-site browser
installation, the explicit `none` option requires production mode and secure
cookies.

`IMPORT_MAX_BYTES` defaults to `10485760` (10 MiB), and `IMPORT_MAX_ROWS` to
`10000` data rows. CSV, TSV and XLSX are supported; XLS is deferred. Imports
preview mapping, rejected rows and duplicate decisions before an explicit
commit. Export can include the complete filtered collection or all transactions.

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

Repository integration tests run when `TEST_DATABASE_URL` is set. Use a
separate disposable PostgreSQL database with the schema applied; integration
tests mutate data. Do not point them at the normal development or production
database. HTTP acceptance tests run when `TEST_HTTP_DATABASE_URL` points at a
second isolated database with the same schema. Run the complete measured suite
with both variables set and `go test ./... -p 1 -coverpkg=./... -coverprofile=coverage.out`
from `backend/`; `go tool cover -func=coverage.out` reports aggregate statement
coverage. Web coverage uses `npm --prefix web run test:coverage`.
API smoke checks also require an isolated application database.
`node scripts/check-openapi.mjs` checks generated JSON without rewriting it.
After starting the isolated app, `node scripts/e2e-api.mjs` exercises health,
authentication, empty collections, records, analytics, refresh rotation, and
strict request validation through the Nginx proxy.
