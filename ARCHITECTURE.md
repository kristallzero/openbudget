# Architecture

## Overview

OpenBudget is a monorepo with a Go API and a React web client. The public API is defined by `api/openapi.yaml`; all versioned application endpoints will use the `/api/v1` prefix.

```
Web (React) -> HTTP API (Gin) -> services -> repositories -> PostgreSQL
```

Operational endpoints are unversioned (`GET /health/live` and `GET /health/ready`); the product API is implemented under `/api/v1`.

## Backend

The backend targets Go 1.27.1, Gin, and native `pgx/v5` with `pgxpool`. It is layer-oriented:

- `internal/handlers` owns HTTP concerns.
- `internal/services` owns use cases, password/token handling, and business rules.
- `internal/repositories` owns PostgreSQL queries.
- `internal/database` owns database connectivity.

Dependencies are wired manually in `cmd/api/main.go`. Configuration comes from environment variables, logs use `log/slog`, and the process handles graceful shutdown.

## Data and future API direction

Persistent identifiers are sequential `BIGINT` values. Amounts are stored as `BIGINT amount_minor`, while the API exposes decimal number amounts. The backend converts JSON decimal tokens directly to minor units without `float64` arithmetic, allows at most two fractional digits, and caps a record at `999,999,999,999.99`.

Records use an `occurred_on` `DATE`, distinct from their creation time. There is one records resource for income and expense. Its required list filter is `record_type`; creation infers the type from the selected immutable category, and responses include the category but omit a redundant record type.

Category names will be case-insensitively unique per user and record type, category nesting is limited to five levels, and category type is immutable. The same name may be used once for income and once for expense. Parents and children must share a type. Categories are alphabetically ordered, have no manual ordering field, and are returned as a tree assembled in Go. No default categories are created.

Authentication uses Argon2id, a password of 8–128 characters containing both letters and digits, 15-minute in-memory access tokens, and rotated 30-day refresh tokens. JWT validation requires the expected algorithm, issuer, audience, and expiry. Refresh-token hashes and current sessions live in PostgreSQL; browsers receive refresh tokens in HTTP-only SameSite=Lax cookies (marked `Secure` in production). Account deletion, recovery, and device management are later features.

## Web

The web app uses Vite, React, TypeScript, React Router, MUI, TanStack Query, React Hook Form, and Zod. It starts in a dark theme and provides the essential account, category, record, and analytics flow. `openapi-typescript` generates the checked-in API types from the contract, while a typed `openapi-fetch` wrapper owns access-token attachment, refresh rotation, and one-time retry after an expired access token.
