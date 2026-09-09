# Architecture

## Overview

OpenBudget is a monorepo with a Go API and a React web client. The public API is defined by `api/openapi.yaml`; all versioned application endpoints will use the `/api/v1` prefix.

```
Web (React) -> HTTP API (Gin) -> services -> repositories -> PostgreSQL
```

The current scaffold implements only unversioned operational endpoints: `GET /health/live` and `GET /health/ready`.

## Backend

The backend targets Go 1.27.1, Gin, and native `pgx/v5` with `pgxpool`. It is layer-oriented:

- `internal/handlers` owns HTTP concerns.
- `internal/services` will own use cases and business rules.
- `internal/repositories` will own PostgreSQL queries.
- `internal/database` will own database connectivity.

Dependencies are wired manually in `cmd/api/main.go`. Configuration comes from environment variables, logs use `log/slog`, and the process handles graceful shutdown.

## Data and future API direction

Persistent identifiers will be sequential `BIGINT` values. Amounts will be stored as `BIGINT amount_minor`, while the API exposes decimal number amounts. The backend will convert JSON decimal tokens directly to minor units without `float64` arithmetic, allow at most two fractional digits, and cap a record at `999,999,999,999.99`.

Records use an `occurred_on` `DATE`, distinct from their creation time. There is one records resource for income and expense. Its required list filter is `record_type`; creation infers the type from the selected immutable category, and responses include the category but omit a redundant record type.

Category names will be case-insensitively unique per user, category nesting is limited to five levels, and category type is immutable. Parents and children must share a type. Categories are alphabetically ordered, have no manual ordering field, and are returned as a tree assembled in Go. No default categories are created.

The initial authentication design uses Argon2id, a password of at least eight characters containing both letters and digits, 15-minute in-memory access tokens, and rotated 30-day refresh tokens. Refresh-token hashes and current sessions live in PostgreSQL; browsers receive refresh tokens in secure HTTP-only SameSite=Lax cookies. Account deletion, recovery, and device management are later features.

## Web

The web app uses Vite, React, TypeScript, React Router, MUI, TanStack Query, React Hook Form, and Zod. It starts in a dark theme and currently provides only an application shell. Generated API-client code will live in `web/src/api/generated`.
