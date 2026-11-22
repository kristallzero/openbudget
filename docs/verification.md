# OpenBudget verification

## 0.1.0 release candidate

On 2026-11-22, the complete Go suite ran with separate disposable PostgreSQL
18 repository and HTTP databases. Both migrations applied from scratch.
The full up/down/up migration sequence passed. Aggregate Go statement
coverage was **77.1%**.

The web suite ran 137 tests. Coverage was **80.86%** statements,
**76.27%** branches, **75.00%** functions, and **83.81%** lines.
TypeScript, the production web and desktop renderer builds, both generated
contract checks, and the agent adapter check passed. The Electron suite
passed 43 tests, including the offline currency date-edit replay and
GitHub manifest acceptance.

Chromium exercised two built web bundles against synthetic test data.
The detection and reload flow passed, including retaining a draft after
canceling reload. The banner fit under the Overview heading at 1440 px,
1024 px, and 360 px. These were browser viewport checks.

The packaged ARM64 macOS app opened a guest budget with an isolated profile
and showed version 0.1.0 and the manual update-check failure state offline.
The DMG checksum verified. Windows x64 and Linux x64 packages were built for
distribution. This run covers macOS desktop runtime.

Android passed 6 JVM tests, lint and 15 instrumented tests on a clean API 35
emulator, including the guest workflow, persisted report period, update
checks with synthetic releases, and touch drag onto a category. The iOS Swift
package passed 27 tests. The ARM64 iOS Simulator release build was signed and
verified. Two XCUITests passed on an isolated iPhone 17 simulator running
iOS 27.2. They cover the expanded reports and filtered journal, and the
guest workflow across a cold restart with import/export screen navigation.
Physical device acceptance and public distribution signing are separate steps.

## Earlier web and API delivery

Verification date: 2026-11-15. Version: `0.1.0-dev`.
These results describe the implemented web/API delivery, not a published release.

## Automated checks

The complete Go suite passed against two fresh, isolated PostgreSQL 18
databases. The initial migration applied to both; an up/down/up round trip
left zero public tables after down and recreated the schema successfully.
Both database variables were supplied, and the suite ran without `-short`.
No database tests were skipped.

Set `TEST_DATABASE_URL` and `TEST_HTTP_DATABASE_URL` to separate disposable
databases with the current schema before running:

```sh
cd backend
go test ./... -p 1 -count=1 -coverpkg=./... -coverprofile=coverage.out
go tool cover -func=coverage.out
```

Aggregate backend statement coverage was **75.8%**, with all application
packages included. The HTTP suite exercises exact money, conditional writes,
idempotent replay, reporting intervals, account isolation, currency-history
approval/application, imports and exports.

The web suite passed **113 tests in 17 files**, plus TypeScript and the
production build:

```sh
npm --prefix web run lint
npm --prefix web run test:coverage
npm --prefix web run build
npm --prefix web run check:api
node scripts/check-openapi.mjs
node scripts/setup-agents.mjs --check
git diff --check
```

| Web metric | Coverage |
| --- | ---: |
| Statements | 82.76% |
| Branches | 77.09% |
| Functions | 76.32% |
| Lines | 91.02% |

Web coverage includes handwritten source; only tests and generated contract
types are excluded. All four metrics exceed the 75% target. Generated OpenAPI
JSON and TypeScript types were current; agent adapters were current. MUI and
Emotion imports, dependencies and generated style residue were absent.

## Financial and file boundaries

- Exact conversion fixtures cover zero-, two- and three-decimal currencies,
  18-digit rates, half-even ties and aggregation of rounded operation totals.
- Import HTTP tests cover CSV, TSV and XLSX, exactly 10 MiB and one byte over,
  and 10,000 versus 10,001 data rows. An integration test commits 10,000 rows.
- The 120-row fixture requires explicit duplicate and partial-import decisions.
  With a seeded known ID and possible duplicate, Skip adds 115, skips two and
  rejects three; Add as new adds 116, skips one and rejects three.
- Transaction receipts, import rollback, stale previews, manual-rate approval,
  proposed category-path conflicts and case-insensitive duplicates have
  regression checks. Committed validation reports retain the reviewed rows and
  reasons through status recovery rather than reclassifying inserted records.
- Export tests traverse 1,001 records in all three formats, preserving exact
  strings, paths and source identities. Concurrent snapshot/provenance changes
  reject the export before file headers are sent.

## Browser checks

The built web application was checked against an isolated API/database.
Earlier functional checks also exercised the development server.

- Custom-server selection, registration, login and reload restoration; explicit
  pre-auth language/theme/date choices and account preference persistence.
- Category creation, edits, subtree moves, keyboard sibling reordering,
  deletion-preview cancellation and persistence after reload.
- Transaction creation/editing, inline category creation preserving a draft,
  exact decimal-comma entry, retained rates after amount/date changes and
  keyboard ordering. Reordering persisted without changing the modification
  timestamp; drag announcements included localized record details.
- A 12.34 USD operation was previewed as 19 JPY at a manual rate of 1.5.
  Application was disabled until approval. Apply/reload recovery, return to USD
  and preservation of the original amount were checked.
- A 120-row browser import added 116, skipped one possible duplicate and
  rejected three invalid rows. This browser account had no seeded known ID.
  After reload, its downloaded validation report still contained all 120 rows
  and the three rejection reasons.
- Browser export contained all 117 matching records while only the first
  100 records were loaded in the journal.
- Reporting totals matched the journal. Applied periods, direct-category versus
  subtree scope, contributing-record links, return position and journal search
  restoration were checked. Scroll restoration also has a Strict Mode
  regression test.
- English/dark and Russian/light screens, 1440 px desktop and 360 px phone
  layouts, bottom navigation and localized calendars were inspected. The phone
  view had no page-level horizontal overflow; calendar cells measured 44 × 44 px.

## Verification limits

Physical touch devices and a native screen-reader session were not exercised;
keyboard interaction, accessible names and live announcements were checked.
The production build passed with a non-fatal bundle-size warning.

## Docker and client compatibility follow-up

Verification date: 2026-11-18. The Docker Compose build and startup passed
against a separate PostgreSQL 18 instance. Nginx served a JSON build manifest
with `Cache-Control: no-store`. An import of exactly 10 MiB returned 201
through Nginx. A payload one byte larger returned the API's 413 JSON response.

The consolidated initial migration applied, rolled back and reapplied using
the Compose migration service. Applying the ID constraints to an existing
version-1 database preserved the rows and the clean migration state. The
repository test verifies that the maximum public
resource ID survives an idempotent replay and that an out-of-range ID
violates the database constraint. The full Go suite passed against two
isolated databases with 76.1% aggregate statement coverage. Web TypeScript,
121 tests, the production build and both generated-contract checks passed.

`scripts/e2e-api.mjs` passed through Nginx with two sessions for the same
account. The second session observed the first session's changes and received
412 for a stale write. Replaying the original operation with the same
idempotency key returned the original response, and logging out the second
session left the first session usable.

Android's emulator HTTP client, Electron's main-process session on macOS
and macOS Foundation URLSession passed HTTPS sign-in, session restoration
across process restarts, refresh rotation and logout using the existing
cookie contract. These were transport prototypes. iOS and release packages
still require platform acceptance. Emulated Chromium touch passed sign-in,
journal navigation, opening a transaction draft, applying a date and opening
Settings at 390 CSS px. Physical touch remains unverified.

## Packaged desktop

Verification date: 2026-11-18. The macOS Apple Silicon app ran against an
isolated Docker Compose stack. Computer Use exercised sign-in, journal
navigation, category selection, transaction creation and editing, and opening
the synchronization dialog. The packaged app restarted while disconnected and
recovered both pending writes from encrypted storage.

After reconnecting, the new transaction appeared exactly once in a second
client. An edit to the same existing transaction from that client was kept
on the server. The desktop dialog displayed both versions and retained the
local change for review. The API smoke suite also passed through Nginx.
An Electron smoke check verified that an app-owned CSV download reaches
Electron's download handler and writes the expected file.

The 1440 px dark Overview and journal and the light Russian transaction form
were checked against their Figma references. The synchronization control
occupies the desktop account area. The Russian form heading differs between
the design and shared implementation (Данные операции and Детали операции).

The desktop unit suite covers protected storage, the IPC boundary, request
replay, account isolation, dependent operations, and conflicts. Web unit
tests cover conflict confirmation. Unsigned macOS ARM64, Windows x64 and
Linux x64 installers were built. Native GUI verification covered macOS.
