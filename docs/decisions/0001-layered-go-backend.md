# ADR 0001: Use a layer-oriented Go backend

## Status

Accepted

## Decision

Use manual dependency injection with the direction HTTP handlers -> services -> repositories -> database. Dependencies are constructed in the application entry point.

## Consequences

The design is explicit, straightforward to test, and does not require a dependency-injection framework.
