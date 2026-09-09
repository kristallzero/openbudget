# ADR 0002: OpenAPI is authoritative

## Status

Accepted

## Decision

Maintain the source contract in `api/openapi.yaml`. The checked-in `api/openapi.json` is generated from it. Versioned product endpoints use the `/api/v1` prefix.

## Consequences

The web API client and backend routes will be aligned to this contract as features are added.
