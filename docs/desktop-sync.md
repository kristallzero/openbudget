# Desktop synchronization

The Electron app bundles the same React screens as the web app and talks to
the selected OpenBudget server over the shared `/api/v1` contract. A server
address can be set at packaging time or changed from the sign-in screen.

## Local work and reconnection

1. First launch opens a guest budget. Create and edit transactions in any
   supported currency, manage categories and manual ordering, save
   preferences, and open reports and charts from the locally stored journal.
   CSV, TSV and XLSX are available locally, including preview and
   confirmation for imports.
2. Signing in enables synchronization. The app saves a complete snapshot of
   transactions and both category trees for that account after all pages have
   loaded between two identical server cursor reads. For a guest budget with data, it
   offers a preview before combining budgets. A possible duplicate matches
   type, transaction date, original amount, original currency, category path
   and trimmed description. Keep both is the default. One server transaction
   can stand for one guest transaction.
3. Each supported write is saved before the app confirms it. Reports and the
   journal include pending edits. In a linked budget the sync indicator shows
   availability, queue size, conflicts and the last completed snapshot time.
4. The app attempts synchronization after changes, when its window regains
   focus, on reconnection or system resume, and periodically. **Sync now**
   starts an attempt immediately. After the initial snapshot, the desktop
   requests only changes after its saved cursor. The server sends current
   records and categories, including positions, and marks deleted IDs.
   The app persists the merged snapshot and cursor together after all pages
   arrive. If interrupted, it resumes from the last saved cursor. It reloads a
   full snapshot when the server rejects the cursor. Older servers without the
   change feed still use full snapshots.

## Server-dependent workflows

| Workflow | What requires an OpenBudget server |
| --- | --- |
| Account and synchronization | Registration, sign-in, session renewal, changing email or password, the first account download and merge preview, and sending or receiving changes across devices. A saved linked budget can reopen during an outage. Signing out locally works offline. Revoking the server session requires a connection. |
| Older import and currency drafts | A draft previously created on the server requires a connection to resume or complete. The desktop creates new drafts locally, including when online. |

Export, reports, filters, and writes supported by the local journal are
available without a server. The guest budget keeps changes on the device.
Linked workspaces queue preference changes, manual moves, category branch
deletions, and reporting-currency changes.

## Exchange rates

The desktop client requests recent rates for currency pairs used in the
workspace and keeps dated observations. An amount-only edit preserves the
rate of the existing transaction. For a new date, the desktop uses the
nearest cached observation for the same pair when a date-specific rate is
unavailable. A transaction can also be stored with its original amount
alone. Reports always include originals and identify missing and provisional
conversions in the combined totals.

When a linked budget synchronizes, the server resolves missing and
provisional conversions to the published rate and updates the transaction
revision. Other clients see the new conversion on their next sync.
Explicit manual rates take precedence.

Changing the main currency uses a local review of the whole journal. You can
explicitly apply the change with missing rates. This updates the local
currency and conversions together. For a linked workspace, the server applies
both atomically after checking the reviewed record revisions and previous
main currency. The original transaction amount and earlier conversions are
retained.

Migration `000002_offline_sync` adds deferred conversions and the change
feed to an existing version 1 database and preserves its stored rates. The down
migration rejects rollback when provisional or missing conversion snapshots
exist. A database that already served either state can use a pre-upgrade
backup to return to version 1.

## Conflict rules

| Situation | Result |
| --- | --- |
| The server still has the version the desktop app edited | The app sends the original conditional write. The server accepts it and the pending change clears. |
| The server response is lost | The app keeps the request and retries with the same idempotency key. |
| A queued edit depends on a local create or an earlier local edit | The app waits for that write to succeed, then substitutes the server-assigned ID and version. |
| Another client changed or deleted the same resource, or the server rejects the queued operation | The server keeps its authoritative value. The desktop app retains the local change for review and continues with independent writes. |
| The user explicitly chooses the server version | The selected local change and any queued writes that depend on it are removed after confirmation. The user can reapply their edits to the current data. |
| The user explicitly chooses to apply their local edit | The original edit is retried against the displayed server revision with a new idempotency key. A later server edit produces another conflict for review. |
| The server order changed, a deletion would affect a different set of rows, or the reviewed currency history changed | The server rejects the stale write. Review the current order, deletion preview, or currency preview and submit a new change. |
| The server cannot be reached or the session needs renewal | The queue stays on disk. Before replay the app verifies that the session belongs to the account that made the edits. A rejected session requires signing in again. |

Queues and snapshots are separated by server origin and account. The desktop
process stores them with platform-protected encryption and keeps refresh
cookies in a separate HTTP session for each server. Signing out returns to
the guest budget. A linked queue remains available when the same account
signs in again.

See the [two-client acceptance plan](desktop-sync-verification.md).
