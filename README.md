# OpenBudget

OpenBudget is a self-hosted personal budgeting application. Copyright (C) 2026
OpenBudget contributors. It is licensed under the GNU Affero General Public
License v3.0 or later.

This checkout targets the first stable release, `0.1.0`. The responsive web app uses
React Aria Components and an owned Material 3 Expressive UI kit. It supports
English and Russian, light/dark themes, transactions, category trees,
reporting, historical currency conversion and CSV/TSV/XLSX portability.
See [verification results](docs/verification.md) for checks and remaining
verification limits, and [ROADMAP.md](ROADMAP.md) for the delivery boundary.
Account recovery and device management are deferred.

## Quick start

Prerequisites: Go 1.27.4, Node.js 22 or newer, and npm.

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
in to sync with the same OpenBudget account across clients. See the [Android
build and run instructions](android/README.md) and the [delivery plan](docs/android-plan.md).

### iOS app

The native SwiftUI app supports an offline budget and account sync. See the
[iOS build and run instructions](ios/README.md).

Use clients and the server from the same `0.1.0` release for the supported
baseline. Stable `/api/v1` updates retain compatibility with released v1
clients. Breaking API changes require a new API major. Apply the versioned
database migrations when updating the server.

### Server and file settings

The browser uses the same-origin API by default. `VITE_API_BASE_URL` supplies a
different build-time default; the sign-in screen also lets a user explicitly
apply a custom server. Its `WEB_ORIGIN` must match the browser origin.
Refresh cookies default to `COOKIE_SAME_SITE=lax`. For a cross-site browser
installation, the explicit `none` option requires production mode and secure
cookies.

The server accepts files up to 5 MiB and 5,000 data rows, with a 32 MiB
uncompressed limit for XLSX and one concurrent upload per API process. Set
`IMPORT_MAX_BYTES` and `IMPORT_MAX_ROWS` to lower limits as needed. CSV, TSV and
XLSX are supported. Imports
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

### Private VPS

On a host with Docker Compose, OpenSSL, and curl, run
`./deployments/start-vps.sh` from the checkout. It creates local secrets,
builds the images, runs migrations as the database owner, and starts the
application. The API uses a separate PostgreSQL role, and the only published
application port is the server's loopback port 8088. Back up the database
volume and keep `.env.vps.local` private.

Forward the port from a trusted computer with
`ssh -N -L 127.0.0.1:8088:127.0.0.1:8088 user@server`, then open
`http://localhost:8088`.

For direct HTTPS access, use a domain that resolves to the host and run
`./deployments/start-vps.sh budget.example.com`. Caddy publishes ports 80 and
443, redirects HTTP to HTTPS, and obtains and renews the TLS certificate.
Run the script with that domain again when updating the deployment.

Nginx limits API traffic to 15 requests per second per client IP and 100 per
second across the service, with bursts of 45 and 100 respectively. Excess
requests return HTTP 429 with `Retry-After`. At sign-in, five invalid
credentials responses from one IP within ten minutes pause sign-in from
that IP for fifteen minutes. The API tracks those failures in memory and
clears them on a successful sign-in.

## Project layout

- `api/` — OpenAPI contract and its generated JSON copy
- `backend/` — Go HTTP service
- `web/` — React application
- `desktop/` — Electron app with encrypted local workspaces
- `android/` — Kotlin and Jetpack Compose client
- `ios/` — SwiftUI client and Swift budgeting and sync code
- `deployments/` — deployment configuration starting points
- `docs/decisions/` — architectural decisions
- `scripts/` — repository utility scripts

See [ARCHITECTURE.md](ARCHITECTURE.md), [ROADMAP.md](ROADMAP.md), and [CONTRIBUTING.md](CONTRIBUTING.md).
See [Releasing OpenBudget](docs/releasing.md) for update checks and release assets.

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
