# Desktop local budget and synchronization acceptance

Use an isolated OpenBudget API and database, two Electron data directories,
one test account, and a separate network switch for each client. Run the
first profile with its server and exchange provider unreachable. Seed a known
rate at the exchange fixture only after the initial offline assertions.

| Step | Desktop A | Desktop B and expected result |
| --- | --- | --- |
| First launch | Open with an empty data directory. Create a category and a main-currency record. | A opens the dashboard with a Sign in action. Summary, chart, category detail and journal reflect the local record. |
| Foreign currency | Save a foreign-currency operation without a rate. Update its original amount, close and reopen A. | The updated amount survives. The original-currency total includes it and the main-currency total shows the missing-rate count. |
| First link | Create an operation matching a seeded server record, then sign in once. Review both rows and choose whether they represent one purchase. | A downloads the account's entire journal. The preview lists the candidate, and the selection controls how many copies reach the server. |
| Exchange reconciliation | Sync while the fixture is empty, then enable an exact dated quote and sync again. | Originals remain intact. Both clients receive the confirmed converted amount and recompute the report. |
| Independent writes | Disconnect A, create or edit a record, then reconnect. | B changes a different record. Both changes appear on both clients exactly once. Repeating Sync now is safe. |
| Concurrent edits | Disconnect A and edit an existing record. | Edit the same record from B. Reconnect A and verify the conflict dialog shows both versions. B's accepted edit remains visible during review. |
| Logout | Open the sync status dialog and sign out. | A returns to the guest budget. Its linked data and pending edits are available again on return to the same account. |

Verify against the API between steps when the UI displays a cached value.
Restart A with the same data directory to test durability. Use a fresh data
directory for B to exercise the complete initial download. Confirm that
reference rates never overwrite manual rates and that a reconnect interrupted
after the server commits can retry without inserting another transaction.

## macOS ARM64 result

Two independently packaged Electron apps used one account on an isolated
Docker API behind Nginx. Each app had its own encrypted data directory and
network switch. A controlled exchange service began with no quotes.

- A opened the overview while its server and direct exchange host were
  unreachable. **Sign in** matched the shape, dimensions and color of **New
  transaction** in the sidebar. Created USD 10.00 and EUR 8.00, edited the
  original EUR amount to 10.00, and reopened A with the same data directory.
  The journal and graph retained the edits. The report total was USD 10.00
  and one conversion was missing.
- The first link showed the local and server copies of the matching USD
  purchase. Choosing **Treat as one transaction** left one copy. B's initial
  snapshot and next sync showed the server purchase and the uploaded EUR
  operation. Enabling a 1.25 quote brought both clients' totals and chart to
  USD 22.50 while retaining EUR 10.00 as the original amount.
- While A was disconnected, A edited both records and B edited the same USD
  record. On reconnect, A displayed both versions and B received the
  independent EUR edit. **Use local changes** applied A's reviewed USD edit.
  Both clients showed the same two transactions with no pending changes.
  Signing out of A reopened its guest budget and B stayed signed in.
- A copy whose macOS bundle identifier had been edited after packaging
  failed inside Electron at launch. Both apps opened when built with their
  QA identifiers through electron-builder.

The automated suites cover ambiguous network failure and replay, a second
server edit during conflict review, and manual-rate precedence. Current
desktop packages were checked on macOS ARM64. Windows and Linux runtime
verification remain open.

On isolated PostgreSQL 18 databases, golang-migrate installed the schema
from scratch and upgraded a seeded version 1 database to version 2. A
down/up round trip preserved the existing rate and converted amount. The
down SQL refused to remove a missing-rate snapshot and left both rows
intact. Go integration tests passed on freshly migrated databases.

The consolidated offline sync migration also passed up/down/up against a
restored backup of a populated local database. Before and after checks
matched for accounts, categories, transactions, and existing conversions.

## Incremental sync and advanced offline workflows

On macOS ARM64, two Electron instances used one account and separate profiles
and network switches. Both downloaded the initial journal. With A
disconnected, changed its theme, moved a transaction before another,
reparented a category, opened a deletion preview showing one affected
transaction, and applied a USD-to-EUR reporting change with three missing
rates. After reconnection B showed the new order, category path and EUR
report. A second, conflicting move showed a pending change on A while B
retained the order the server had accepted.

A two-client API run recorded the bootstrap and follow-up requests. B
received changes through the cursor feed with no repeated record or category
list downloads. The run also covered restarting the disconnected client,
applying a branch deletion, and rejecting a stale deletion after B added a
child to the branch. An interrupted multi-page feed and a late database
commit are covered by automated tests.
