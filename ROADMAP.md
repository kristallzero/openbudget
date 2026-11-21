# Roadmap

OpenBudget is developing its first stable `0.1.0` release. The current version
remains `0.1.0-dev` until implementation and runtime acceptance are complete.
This roadmap describes delivery requirements, not proof of completed features.
Completed checks and their limits are recorded in [verification](docs/verification.md).

## Current delivery: responsive web

- React Aria Components with an OpenBudget-owned Material 3 Expressive UI kit;
  replace the MUI presentation layer and its dependencies.
- Overview, Transactions, and Settings, with nested category management,
  responsive wide/rail/phone navigation, English and Russian, System/Light/Dark
  themes, configurable dates, and accessible keyboard/touch interactions.
- Complete transaction and category workflows, mixed income/expense journal,
  filters, search, server pagination and sorting, persisted manual order,
  date moves and atomic category-subtree moves with a depth limit of five.
- Server-calculated reporting periods, summaries, chart details, accessible
  tables and contributing-record navigation across the entire matching set.
- Currency-specific exact money, retained historical rate snapshots,
  automatic Frankfurter v2 observations and per-operation manual corrections.
- Whole-history main-currency changes with reviewed previews, atomic apply,
  conflict detection and outcome recovery.
- CSV, TSV and XLSX import/export, explicit mapping and duplicate decisions,
  opt-in partial imports, reports and idempotent operations.
- Existing-resource preconditions, safe retries, preserved drafts, explicit
  update notices and refresh after local changes or application reactivation.
- PostgreSQL integration/concurrency checks, browser acceptance and measured
  code coverage of at least 75% before release.

The Go API, PostgreSQL schema, OpenAPI contract and generated web types evolve
with these vertical slices. Existing API CRUD, filters, cursor pagination,
server analytics and secure session mechanisms are reused where applicable.

During `0.1.0-dev`, breaking changes may be made within `/api/v1`. API
backward compatibility support begins with the completed `0.1.0` release.
Database schema changes use numbered migrations.

## Desktop delivery

- Electron for Windows, macOS and Linux reuses the web interface and shared API.
- Local journal and reports from first launch, optional account sync,
  deferred currency reconciliation, and user-reviewed conflicts.
  See [desktop synchronization](docs/desktop-sync.md).

## Android delivery

- Native Kotlin and Jetpack Compose Material 3 use the shared OpenBudget API.
- The guest and linked budgets support local editing, reports, imports,
  exports and incremental account sync. See the [Android delivery and
  acceptance plan](docs/android-plan.md).

## Later clients and capabilities

- iOS: SwiftUI and an owned UI kit using the shared design tokens.
- Password recovery, account deletion, connected-device management and
  recurring transactions require separate implementation scope.
- iOS offline editing and server-pushed updates remain deferred.

CI/CD, deployment work and server-managed announcements require separate
implementation scope.
