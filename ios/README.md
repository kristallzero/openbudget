# OpenBudget for iOS

The native SwiftUI app opens a device-local guest budget on first launch.
Transactions, category branches, reports, preferences, and CSV, TSV and
XLSX workflows work locally. A user can sign in or register to link an
OpenBudget account. The linked budget stays available during an outage.

## Run the app

Install Xcode and one iOS Simulator runtime from Xcode Settings under
Components. Open `OpenBudget.xcodeproj`, select the OpenBudget scheme and an
iPhone Simulator, then run. The minimum app deployment target is iOS 17.
Simulator builds use the local Swift package and need no external packages.

Run the core tests and compile the SwiftUI preview with a Swift 6 toolchain.

```sh
swift test --package-path ios --disable-xctest
swift build --package-path ios --product OpenBudgetPreview
```

The preview builds against the macOS SDK. Use the iPhone Simulator to verify
iOS-specific navigation, layout, input, and storage behavior.

Sign-in accepts an HTTPS OpenBudget origin. Debug builds also accept plain
HTTP on loopback for a development server. Start the API with the current
database migrations before testing a linked budget.

## Storage and synchronization

The app encrypts its locally stored workspaces with an installation key
in Keychain. A linked workspace owns its snapshot, refresh cookie, cursor
and queued edits. These stay separate by server origin and account. First
sign-in downloads a complete snapshot and offers a guest merge review when
there is local data. Later pulls request changes by cursor. The app replays
saved edits with their idempotency keys and revision preconditions. Use
**Sync now** to run a check immediately. The app also syncs in the foreground.
The status sheet displays waiting changes and lets the user resolve conflicts.
See the [shared synchronization rules](../docs/desktop-sync.md).

Journal and category sorting are profile preferences. The journal includes
date, amount, currency, and category filters. In manual order, drag an item
onto a destination row or use its **Move** action to choose the destination
date or parent and placement. Pending moves preserve revision preconditions.
An applied report period is stored separately for each workspace on the
device. Changing the main currency presents transaction-level conversions,
including approval for previous manual rates and explicit missing-rate consent.
The installed version appears in **Settings → About**.

Import and export start from the Transactions screen. The system document
picker selects or saves local files. Import handles column mapping, row
validation, possible duplicates, and explicit partial confirmation. Import
drafts are encrypted and scoped to the active workspace.

## Simulator acceptance

Use a clean simulator and an isolated OpenBudget deployment. Verify that
the guest journal survives a cold restart with the API unavailable. Export
an XLSX file locally, delete a test transaction, and recover it by importing
the saved workbook through Files. Sign in, disconnect the mobile API, edit
the ledger, and restart. Reconnect after changing the same account in the web
UI. Confirm that the web edit appears and the queued mobile write is sent
exactly once. Check the server request trace for an initial snapshot followed
by incremental pulls.

The shared OpenBudget Xcode scheme includes UI tests for the guest workflow.
Run the suite on an isolated simulator. Enable the optional Files round trip
with `OPENBUDGET_TEST_LOCAL_FILES=1`. The live synchronization test uses
`OPENBUDGET_TEST_CONTROL` for an isolated fixture controller with
`fixture`, `offline`, `online`, `web-edit-ready` and `web-edited` routes.

### Verified on iPhone 17 with iOS 27.2

- With the mobile API unreachable, the guest created a category and a
  transaction. The journal still showed the transaction after a cold restart.
- With the isolated server stopped, the guest saved an XLSX workbook under
  On My iPhone. After deleting the test transaction from the journal, the
  guest imported the workbook through Files. The preview recognized an
  existing row and offered to restore the deleted transaction.
- The linked budget reopened offline and showed its previously downloaded
  report. A USD 5.50 operation survived another cold restart and reached the
  test server once after reconnection. A USD 11.25 web edit arrived through
  the change feed and the local expense total changed to USD 16.75. The
  mobile proxy recorded one journal snapshot followed by cursor-based pulls.
  Signing out returned to the guest budget.
- The 0.1.0 Swift Testing run passed 27 tests covering the offline ledger,
  refresh rotation, durable writes, conflicts, incremental pulls, all
  three file codecs, and encrypted drafts. Regression cases cover retained
  conversion rates, anchored moves, currency-change confirmation, and report
  period persistence.
- The 0.1.0 simulator run passed the guest restart and Files navigation
  scenario, and the category and activity report drill-through scenario
  after applying the All time period.

Representative 393 pt Figma references cover [Overview](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=39-4135),
[Transactions](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=39-4321),
[Sign in](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=39-5456),
[Custom server](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=122-18930),
[Settings](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=39-5323),
[import review](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=39-5644),
and [export options](https://www.figma.com/design/5cilR5vI8MZCorZqIPdPMp?node-id=39-5769).
The 402 pt simulator comparison led to changes to the sign-in button,
journal search contrast, and file form labels. The app uses native iOS
navigation bars, tabs, sheets and the Files picker.
