# Architecture

## Overview

OpenBudget is a monorepo with a Go API, a React web app, an Electron desktop app, a Kotlin/Compose Android app, and a SwiftUI iOS app. The public API is defined by `api/openapi.yaml`. Product endpoints use the `/api/v1` prefix. Compatibility support starts with `0.1.0`.

```
Web (React), Electron, Android, iOS -> HTTP API (Gin) -> services -> repositories -> PostgreSQL
```

Operational endpoints are unversioned (`GET /health/live` and `GET /health/ready`); the product API is implemented under `/api/v1`.

## Backend

The backend targets Go 1.27.4, Gin, and native `pgx/v5` with `pgxpool`. It is layer-oriented:

- `internal/handlers` owns HTTP concerns.
- `internal/services` owns use cases, password/token handling, and business rules.
- `internal/repositories` owns PostgreSQL queries.
- `internal/database` owns database connectivity.

Dependencies are wired manually in `cmd/api/main.go`. Configuration comes from environment variables, logs use `log/slog`, and the process handles graceful shutdown.

## Data and concurrency

Persistent identifiers are sequential `BIGINT` values. The database limits account, category and record IDs to 1–9,007,199,254,740,991 so JSON clients can represent them exactly. Authoritative amounts are `NUMERIC(38,0)` minor units, exposed as decimal strings. Currency precision determines their scale. Rates allow 18 fractional digits; integer/rational arithmetic converts each operation with round-half-even before reports aggregate stored equivalents. Conversion snapshots retain the source amount and precision, currency pair, applied rate, requested/actual dates and provenance. They are never revalued by an ordinary refresh.

Records use an `occurred_on` `DATE`, distinct from creation and modification timestamps. The journal can mix income and expense or filter either type. Creation infers type from the selected immutable category; responses explicitly identify it. Default ordering is occurrence day descending and persisted manual position within each day. Keyset cursors bind filters, sort and account revisions; stale traversals are rejected. Amount bounds compare stored equivalents in the active main currency.

Category names are case-insensitively unique per user and record type, nesting is limited to five levels, and type is immutable. The same name may be used once for income and once for expense. Parents and children share a type and account. Categories are returned as trees with persisted sibling order; other sorts include name, creation and modification. Subtree moves are atomic. No default categories are created.

Product mutations use idempotency keys; existing-resource changes require ETag/If-Match. Content versions, manual-order revisions, history revisions and reporting revisions serve separate purposes. No-op saves and pure reorders retain modification timestamps. Whole-history main-currency changes use a durable preview with per-record decisions and atomic application; ordinary profile edits cannot change the reporting currency.

Authentication uses Argon2id, passwords of 8–128 characters containing a Latin letter and a digit, 15-minute in-memory access tokens, and rotated 30-day refresh tokens. JWT validation requires the expected algorithm, issuer, audience, and expiry. Refresh-token hashes and current sessions live in PostgreSQL; browsers receive refresh tokens in HTTP-only SameSite=Lax cookies (marked `Secure` in production). Explicit cross-site mode uses SameSite=None only with secure production cookies. Refresh and logout validate Origin. Account deletion, recovery, and device management are later features.

Native HTTP clients can use the same authentication endpoints over HTTPS with a persistent cookie store scoped to the selected server. Serialize refresh requests within each session, persist the rotated cookie, and clear it on logout. A packaged Electron client can use its main-process HTTP session. Requests from a renderer with an Origin header follow the browser origin policy.

## Web

The web app uses Vite, React, TypeScript, React Router, TanStack Query, React Hook Form, and Zod. Its presentation uses React Aria Components and an OpenBudget-owned Material 3 Expressive UI kit. Navigation is Overview, Transactions and Settings, with category management nested in Transactions. The first-launch theme is System, with Light/Dark overrides; English is the source/fallback language and Russian is fully localized. `openapi-typescript` generates the checked-in API types from the contract, while a typed `openapi-fetch` wrapper owns access-token attachment, refresh rotation, and one-time retry after an expired access token.

## Local workspaces and distribution

Desktop, Android, and iOS keep guest and account workspaces encrypted on the
device. The first account link downloads a snapshot. Reconnection submits
durable queued edits with their original retry keys and revision preconditions,
then pulls complete change-feed batches by cursor. A stale edit remains
available for explicit conflict review.

The web application checks its own installed-build manifest. Electron and
Android check a public GitHub Releases manifest independently of the budget's
server. Opening the release page is an explicit user action. See
[release preparation](docs/releasing.md).

## Accepted data evolution

The web/API delivery has automated and browser verification recorded in
[the verification report](docs/verification.md), including remaining manual
device and container checks.
CSV/TSV/XLSX adapters retain exact strings and stored conversion context, with
spreadsheet-safe text encoding. Durable import jobs separate mapping, row
validation, duplicate decisions and explicit partial confirmation from atomic
commit. Reliable source identities are account-scoped; possible duplicates need
a user decision. Export traverses every matching page in the selected order and
rejects concurrent changes rather than returning a partial file.

Apply committed database migrations in order. Add a numbered migration for
schema changes and test both fresh installation and upgrade against
isolated data. Whole-history main-currency changes run through the product
workflow and retain the original transaction amounts.
