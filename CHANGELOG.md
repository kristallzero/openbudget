# Changelog

All notable changes to OpenBudget are documented here.

## 0.1.0 (unreleased)

- Added English and Russian budgeting, reporting, historical currency
  conversion, and CSV, TSV, and XLSX data portability.
- Added local budgeting and account synchronization for Electron, Android,
  and iOS, with durable offline changes and review of conflicting edits.
- Added deliberate update actions for web, desktop, and Android. The web app
  reloads the installation's latest build. Desktop and Android open the
  matching GitHub release.
- Defined the first stable `/api/v1` compatibility baseline.

## Development baseline

- Implemented the base product: account authentication and settings, category
  trees, record CRUD, PostgreSQL migrations, and server-side analytics data.
- Added the dark React budgeting workflow and development/production-shaped
  Docker Compose paths.
