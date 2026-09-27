# Roadmap

This roadmap separates the implemented `0.1.0-dev` base product from the
planned `0.1.0` release scope and later features.

## Implemented 0.1.0-dev base product

- Go API process with live and ready health endpoints
- Registration, login, refresh-token rotation, current-session logout, and account email/password editing
- Income and expense category trees and record CRUD
- Server-side category-breakdown and time-series analytics, with a small dark web interface
- Authoritative OpenAPI contract, PostgreSQL migrations, Docker development infrastructure, and project documentation

## Delivered initial product scope

### Authentication and account

- Registration, login, refresh-token rotation, and logout of the current session
- Account settings: read and edit email and password
- Argon2id password hashing; passwords require at least eight characters containing letters and digits
- 15-minute access tokens held only in web-app memory
- Rotated 30-day refresh tokens, stored only as hashes in PostgreSQL sessions and sent as secure HTTP-only SameSite=Lax cookies
- No automatic logout of all sessions after a password change in the first release

### Categories

- Separate income and expense category trees owned by each user
- No default or system categories
- Case-insensitively unique category names per user and record type; income and expense may share a name
- Maximum nesting depth of five; parent and child categories must have the same immutable type
- Alphabetical ordering only; no `sort_order` field and no manual reordering
- Nested tree responses with `children: []`; tree construction in Go after a PostgreSQL query
- Category CRUD using `PATCH` for changes, including moving to another parent or becoming a root category
- Records may be attached to both parent and leaf categories

### Records

- One CRUD `/records` resource for income and expense
- Required `record_type` filter when listing records; category queries use the same required filter
- Record type inferred from the selected category on creation and never changed independently
- Category data embedded in record responses; redundant record type omitted when the request already defines it
- Occurrence date in `YYYY-MM-DD`, distinct from the record creation date
- Decimal API amounts converted directly and safely to `BIGINT amount_minor`, without `float64` arithmetic
- At most two fractional digits and a maximum amount of `999,999,999,999.99`
- Optional description limited to 128 characters
- Filtering by occurrence date, creation date, amount range, description, and category
- Cursor pagination with opaque cursors, a default limit of 100, maximum limit of 1,000, and `next_cursor` rather than `has_more`

### Analytics and charts

- Category-breakdown data for pie charts and time-series data for bar charts
- Date-range filtering
- Day, week, fortnight, month, quarter, and year groupings
- Server-side PostgreSQL aggregation rather than calculating charts from paginated records in the web client
- Selected-root category breakdown: descendants roll into direct children, while records on the selected root form that root’s own slice

### Web application

- React, TypeScript, Vite, React Router, MUI, TanStack Query, React Hook Form, and Zod
- Dark theme as the default
- Income and expense category views as tabs on one route
- Shared, accessible form validation and error handling
- Generated API client from the authoritative OpenAPI contract

### API, database, and operations

- `/api/v1` API prefix and OpenAPI as the authoritative contract
- PostgreSQL migrations; native `pgx/v5` and `pgxpool`; manually written SQL and scanning
- Layer-oriented Go backend with manual dependency injection, `log/slog`, graceful shutdown, and `.env` configuration
- Sequential `BIGINT` identifiers
- Consistent API errors and appropriate HTTP semantics
- Docker deployment to a VPS, with Nginx as the web reverse-proxy starting point
- One root changelog and shared versioning across platforms; a platform-only hotfix version is skipped by other platforms

## Planned for release 0.1.0

- CSV export of records
- CSV import of records with user-selectable source-column mapping (as in Anki), validation, clear row-level errors, and an explicit policy for matching existing categories
- Multiple currencies and the related decimal, minor-unit, and analytics rules
- Dashboard
- Native Android and iOS clients for the core budgeting workflow, using the shared API
- A desktop client for the core budgeting workflow after the mobile clients
- Multilingual user interfaces across supported clients

## Planned after 0.1.0

### Data portability

- XLSX export
- XLSX import
- Apply the CSV import mapping and validation flow to XLSX files

### Account, security, and communication

- Delayed account deletion and a restoration action shown after a later login attempt
- Forgotten-password recovery
- Email integration and related account email flows
- Connected-device list and an option to log out all other sessions

### Product evolution

- Recurring data and other deferred budgeting improvements
- Automatic synchronization across open browser tabs of the same origin using the Broadcast Channel API
- White/light theme
- A shared design system and reusable components across supported clients
- Mobile-client compatibility and version-update controls once mobile clients exist

### Scale and delivery

- Performance profiling before adding caches, materialized views, or rollups for analytics
- Redis only if later measurement establishes a concrete need
- CI/CD after the initial development workflow is understood and chosen
- Additional deployment automation beyond the initial Docker-on-VPS approach

## Not part of the current 0.1.0-dev base

- Android, iOS, Electron, or landing-page directories
- Default categories
- Redis
- CI/CD
- CSV/XLSX import/export and the other planned product features above
