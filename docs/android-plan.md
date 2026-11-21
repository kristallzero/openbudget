# Android delivery plan

Implement the Android client in the monorepo using Kotlin and Jetpack
Compose Material 3. The existing OpenBudget mobile frames are the visual
reference for the Android layout, English and Russian, and both themes.
The shared OpenAPI contract and the desktop verification scenarios define
the data and synchronization behavior.

1. Build a native guest budget with encrypted, atomic storage. Transactions,
   category trees, preferences, reports, and file workflows must open on a
   clean installation with the network disabled.
2. Implement the journal and reports over the local data. Cover filters, sort,
   manual placement, date moves, category reparenting and confirmed subtree
   deletion. Keep currency amounts exact. Include original totals and mark
   missing or provisional conversions.
3. Add offline exchange-rate handling, reporting-currency review, and local
   import and export via the Android document picker. Preserve the original
   amounts and use explicit confirmation for missing rates, duplicate choices
   and partial imports.
4. Add optional account linking to an HTTPS OpenBudget server. Separate data
   by origin and account, protect the refresh cookie, download the initial
   snapshot, and offer a guest merge preview. Sign-out returns to the guest
   budget.
5. Synchronize through the existing cursor feed. Save pages and the cursor
   atomically, apply deletions, and replay the durable write queue with
   idempotency keys and revision preconditions. Surface the connection,
   pending work and conflicts in the Android UI. Retry on reconnection or
   explicit refresh.

The reporting currency and actual operations determine the exchange-rate
pairs cached on the device. Linked budgets receive server-reconciled rates
in the same change feed. The shared [conflict and conversion rules](desktop-sync.md)
also apply to Android.

The native overview and transaction editor use the [English dark overview](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=38-8381)
and [Russian light editor](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=19-7334)
as representative Android references.

## Acceptance

Use one Android emulator and an isolated OpenBudget deployment. First install
the package with the Android network disabled and no account. Create and edit
a foreign-currency operation, inspect reports, restart, and confirm the saved
data. Exercise the other local workflows and alternate language/theme.

Then sign in, wait for the complete initial snapshot, and disconnect Android.
Verify that the linked journal and reports survive a process restart and can
still be edited. Reconnect and verify that accepted writes reach the server
once. Create, edit and delete an operation through the web client on the same
account. Check that Android refreshes its journal and reports from the
incremental feed without another full download. Repeat with conflicting edits
and a temporarily unavailable exchange rate.

### Verified on Android API 35

- In airplane mode on a clean installation, the guest opened without an
  account, created a EUR transaction without a rate, reopened the budget,
  and edited the transaction. The local report showed the new EUR total and
  identified the missing conversion.
- The linked client used the same test account as the web UI. A cold restart
  during a disconnect preserved the journal and report. Android saved a USD
  5.50 operation offline. After reconnecting, the backend received it once
  and Android displayed a web edit from USD 7.00 to USD 11.25. Deleting the
  edited row through the test API subsequently removed it from the Android
  journal. The proxy recorded a single journal snapshot and subsequent
  cursor-based pulls during that session.
- The test API initially returned no settled rate for a linked EUR 8.00
  operation. After a controlled provider published the exact rate of 1.25,
  the backend kept the original EUR 8.00 and stored the USD 10.00 conversion.
  Android displayed the settled amount after synchronization.
- An offline Android edit collided with a newer server edit. The sync dialog
  showed both versions. After confirming the server version, the Android
  journal showed USD 6.75 and cleared the stale local edit.
- Linking a guest budget with a matching EUR operation showed the duplicate
  preview. Choosing to treat the pair as one left exactly one operation
  in the server ledger.
- Seven instrumented tests passed on one emulator in airplane mode. They
  also cover atomic import, portable file formats, category deletion guards,
  currency review, refresh session rotation, local ID remapping, and a change
  feed interrupted between pages. The JVM report test and Android Lint passed.

## Later iOS delivery

Build a SwiftUI shell using the existing iOS frames and shared design tokens.
Implement the encrypted guest and linked workspaces, local reporting and the
iOS document picker before connecting authentication and the change feed. Use
the same snapshot, currency and conflict rules, then repeat the offline and
web-to-device acceptance on an iOS runtime.
