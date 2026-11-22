import CryptoKit
import Foundation
import Testing
@testable import OpenBudgetCore

@Test func anchoredMovesPersistPreconditionsAndDateEditsLeaveTheRateUntouched() throws {
    let decoder = JSONDecoder()
    let account = try decoder.decode(BudgetServer.Account.self, from: Data(Step.account(token: "test").response.utf8))
    let category = try decoder.decode(BudgetServer.Category.self, from: Data(Step.category(name: "Food", parent: 7).utf8))
    let original = try decoder.decode(BudgetServer.Record.self, from: Data(
        Step.record(id: 31, amount: "10.00")
            .replacingOccurrences(of: #""rate":"""#, with: #""rate":"1.25""#)
            .replacingOccurrences(of: #""effective_date":"""#, with: #""effective_date":"2026-11-20""#)
            .replacingOccurrences(of: #""source":"unavailable","converted_amount":"0.00", "status":"missing""#,
                                  with: #""source":"frankfurter","converted_amount":"12.50""#).utf8))
    let peer = try decoder.decode(BudgetServer.Record.self, from: Data(Step.record(id: 34, amount: "15.00", currency: "USD").utf8))
    let origin = try #require(URL(string: "https://budget.example.test"))
    let snapshot = BudgetServer.Snapshot(origin: origin, account: account, categories: [category.id: category],
                                         records: [original.id: original, peer.id: peer], cursor: "5",
                                         recordOrderRevision: #""record-order-6""#, categoryOrderRevision: #""category-order-3""#)
    var link = BudgetLink(session: nil, snapshot: snapshot)
    let source = link.projection()
    let local = try #require(source.transactions.first { $0.remoteID == 31 })
    let anchor = try #require(source.transactions.first { $0.remoteID == 34 })
    #expect(!local.isProvisionalRate(to: "USD"))

    var dateChange = local
    dateChange.date = "2026-11-23"
    var edited = source
    try edited.saveTransaction(dateChange)
    link.enqueue(from: source, to: edited)
    let dateEdit = try #require(link.readyEdit)
    let patch = try link.prepare(dateEdit)
    let patchBody = try #require(patch.body)
    let patchFields = try #require(JSONSerialization.jsonObject(with: patchBody) as? [String: Any])
    #expect(patchFields["occurred_on"] as? String == "2026-11-23")
    #expect(patchFields["manual_rate"] == nil && patchFields["deferred_conversion"] == nil)

    var placed = link.projection()
    try placed.moveTransaction(id: local.id, to: anchor.date, placement: .after(anchor.id))
    let moved = try #require(placed.transactions.first { $0.id == local.id })
    link.append(.moveRecord(moved, .after(anchor.id)))
    link = try decoder.decode(BudgetLink.self, from: JSONEncoder().encode(link))
    let placement = try #require(link.pending.last)
    #expect(placement.dependencies.contains(dateEdit.id))
    #expect(placement.orderRevision == #""record-order-7""#)
    #expect(link.projection().orderedTransactions().map(\.id) == [anchor.id, local.id])
    #expect(link.projection().report().expense == Decimal(string: "27.50"))
    try link.acknowledge(dateEdit, receipt: .record(original))
    let readyPlacement = try #require(link.readyEdit)
    let move = try link.prepare(readyPlacement)
    let moveBody = try #require(move.body)
    let moveFields = try #require(JSONSerialization.jsonObject(with: moveBody) as? [String: Any])
    #expect(move.path == "/records/31/move")
    #expect(moveFields["after_id"] as? Int == 34)
    #expect(moveFields["order_revision"] as? String == #""record-order-7""#)
    #expect(move.etag == original.etag)
}

@MainActor
@Test func reportPeriodPersistsInEncryptedGuestWorkspace() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = LedgerStore(fileURL: directory.appendingPathComponent("guest"), key: SymmetricKey(size: .bits256))
    func workspace() -> BudgetWorkspace { BudgetWorkspace(storage: store) { origin, _ in try BudgetServer(origin: origin) } }
    let guest = workspace()
    try guest.open()
    var period = BudgetReportPeriod.current(timezone: "UTC")
    period.mode = .month
    period.year = 2024
    period.month = 2
    try guest.setReportPeriod(period)
    let reopened = workspace()
    try reopened.open()
    #expect(reopened.reportPeriod == period)
    #expect(reopened.reportPeriod?.bounds == "2024-02-01"..."2024-02-29")
    period.mode = .custom
    period.from = "2024-03-02"
    period.through = "2024-03-01"
    #expect(throws: BudgetLedgerError.date) { try reopened.setReportPeriod(period) }
}

@MainActor
@Test func linkedWorkspaceReopensPendingAndUsesCursorAfterIdempotentReplay() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let storage = LedgerStore(fileURL: directory.appendingPathComponent("original-guest"), key: SymmetricKey(size: .bits256))
    let original = Step.record(id: 31, amount: "22.00", currency: "USD")
    let edited = Step.record(id: 31, amount: "25.25", currency: "USD", etag: "record-31-updated")
    let webRecord = Step.record(id: 34, amount: "44.00", currency: "USD", etag: "web-34")
    let newRecord = Step.record(id: 81, amount: "11.50", categoryID: 9, currency: "USD")
    let newCategory = #"""
        {"id":9,"parent_id":null,"name":"Local","record_type":"expense","children":[],"etag":"category-9",
         "position":"9","created_at":"2026-11-21T12:00:00Z","updated_at":"2026-11-21T12:00:00Z"}
        """#
    let delta = #"[{"kind":"records","id":34,"position":"2","item":\#(webRecord)}]"#
    let fixture = ServerFixture(
        [.login(), .account(token: "access.one")] +
        Step.snapshot(start: "5", end: "5", category: Step.category(name: "Parks", parent: 7),
                      records: [original, Step.record(id: 34, amount: "22.00", currency: "USD")]) +
        [
            .init(path: "/account", token: "access.one", disconnected: true),
            .init(path: "/auth/refresh", method: "POST", cookie: "refresh_token=first",
                  response: #"{"access_token":"access.two"}"#,
                  headers: ["Set-Cookie": "refresh_token=next; Path=/api/v1/auth; HttpOnly"]),
            .account(token: "access.two"),
            .init(path: "/categories", method: "POST", token: "access.two", json: #"{"name":"Local","record_type":"expense"}"#,
                  idempotency: "new-category", disconnected: true),
            .account(token: "access.two"),
            .init(path: "/categories", method: "POST", token: "access.two", json: #"{"name":"Local","record_type":"expense"}"#,
                  idempotency: "new-category", response: newCategory, status: 201),
            .init(path: "/records/31", method: "PATCH", token: "access.two", json: #"{"amount":"25.25"}"#,
                  etag: "record-31", idempotency: "edited", response: edited),
            .init(path: "/records", method: "POST", token: "access.two",
                  json: #"{"category_id":9,"occurred_on":"2026-11-21","amount":"11.50","currency":"USD","description":null}"#,
                  idempotency: "new-record", response: newRecord, status: 201),
            .feed(cursor: "9", after: "5", changes: delta, token: "access.two"),
            .account(token: "access.two"),
            .feed(cursor: "9", token: "access.two"),
            .init(path: "/auth/logout", method: "POST", cookie: "refresh_token=next", disconnected: true)
        ]
    )
    func workspace() -> BudgetWorkspace {
        BudgetWorkspace(storage: storage) { origin, _ in try BudgetServer(origin: origin) { try await fixture.next($0) } }
    }
    let device = workspace()
    try device.open()
    try device.apply { ledger in
        let food = BudgetCategory(name: "Guest", kind: .expense)
        try ledger.saveCategory(food)
        try ledger.saveTransaction(BudgetTransaction(categoryID: food.id, kind: .expense, amount: "3",
                                                     currency: "USD", date: "2026-11-21", note: "Guest only"))
    }
    try await device.signIn(origin: "https://budget.example.test", email: "fixture@example.test", password: "fixture-password")
    #expect(device.ledger?.report().expense == Decimal(44))
    #expect(device.mergePreview?.guestTransactionCount == 1)
    try device.dismissMerge()
    let category = BudgetCategory(name: "Local", kind: .expense)
    let local = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "11.50", currency: "USD", date: "2026-11-21")
    try device.apply { ledger in
        var pending = try #require(ledger.transactions.first { $0.amount == "22.00" && $0.portableIdentity?.id == "31" })
        pending.amount = "25.25"
        try ledger.saveTransaction(pending)
        try ledger.saveCategory(category)
        try ledger.saveTransaction(local)
    }
    #expect(device.pendingCount == 3)
    await device.sync()
    #expect(device.status == .offline)
    #expect(device.ledger?.report().expense == Decimal(string: "58.75"))

    let restarted = workspace()
    try restarted.open()
    #expect(restarted.status == .offline)
    #expect(restarted.account?.id == 446)
    #expect(restarted.pendingCount == 3)
    #expect(restarted.ledger?.transactions.contains(where: { $0.id == local.id }) == true)
    await restarted.sync()
    #expect(restarted.status == .offline)
    #expect(restarted.pendingCount == 3)

    await restarted.sync()
    #expect(restarted.pendingCount == 0)
    #expect(restarted.status == .synced)
    #expect(restarted.ledger?.report().expense == Decimal(string: "80.75"))
    #expect(restarted.ledger?.transactions.first { $0.id == local.id }?.categoryID == category.id)
    #expect(restarted.ledger?.transactions.count == 3)

    try await restarted.signOut()
    #expect(restarted.status == .guest)
    #expect(restarted.account == nil)
    #expect(restarted.ledger?.transactions.single?.note == "Guest only")
    #expect(await fixture.remaining == 0)
}

@MainActor
@Test func linkedWorkspaceRetainsAConflictAndCanChooseExplicitServerVersion() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let storage = LedgerStore(fileURL: directory.appendingPathComponent("guest"), key: SymmetricKey(size: .bits256))
    let first = Step.record(id: 31, amount: "10.00", currency: "USD")
    let new = Step.record(id: 31, amount: "44.00", currency: "USD", etag: "web-update")
    let delta = #"[{"kind":"records","id":31,"position":"1","item":\#(new)}]"#
    let fixture = ServerFixture(
        [.login(), .account(token: "access.one")] +
        Step.snapshot(start: "5", end: "5", category: Step.category(name: "Parks", parent: 7),
                      records: [first, Step.record(id: 34, amount: "12.00", currency: "USD")]) +
        [
            .account(token: "access.one"),
            .init(path: "/records/31", method: "PATCH", token: "access.one", json: #"{"amount":"20.07"}"#,
                  etag: "record-31", idempotency: "conflicted",
                  response: #"{"error":{"code":"conflict","message":"Server changed."}}"#, status: 412),
            .feed(cursor: "6", after: "5", changes: delta),
            .account(token: "access.one"),
            .feed(cursor: "6")
        ]
    )
    let device = BudgetWorkspace(storage: storage) { origin, _ in try BudgetServer(origin: origin) { try await fixture.next($0) } }
    try device.open()
    try await device.signIn(origin: "https://budget.example.test", email: "fixture@example.test", password: "fixture-password")
    try device.apply { ledger in
        var pending = try #require(ledger.transactions.first { $0.amount == "10.00" })
        pending.amount = "20.07"
        try ledger.saveTransaction(pending)
    }
    await device.sync()
    #expect(device.status == .conflict)
    #expect(device.pendingCount == 1)
    #expect(device.ledger?.report().expense == Decimal(56))
    let conflict = try #require(device.conflicts.first)
    #expect(conflict.message == "Server changed.")
    #expect(conflict.canUseLocal)
    try device.resolveConflict(conflict.id, useServer: true)
    #expect(device.pendingCount == 0)
    #expect(device.conflicts.isEmpty)
    #expect(device.ledger?.report().expense == Decimal(56))
    #expect(await fixture.remaining == 0)
}

private extension Array {
    var single: Element? { count == 1 ? first : nil }
}

@MainActor
@Test(arguments: [true, false])
func emailChangesRequireTheCurrentPasswordAndRespectTheSessionRevocationHeader(revoked: Bool) async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let storage = LedgerStore(fileURL: directory.appendingPathComponent("guest"), key: SymmetricKey(size: .bits256))
    let originalAccount = Step.account(token: "access.one")
    var patch = originalAccount
    patch.method = "PATCH"
    patch.body = ["email": "updated@example.test", "current_password": "fixture-password"]
    patch.etag = #""account-446-1""#
    patch.idempotency = "change-email"
    patch.response = patch.response.replacingOccurrences(of: "fixture@example.test", with: "updated@example.test")
    patch.headers["ETag"] = #""account-446-2""#
    if revoked { patch.headers["X-Session-Revoked"] = "true" }
    let records = [Step.record(id: 31, amount: "22.00", currency: "USD"), Step.record(id: 34, amount: "22.00", currency: "USD")]
    let fixture = ServerFixture(
        [.login(), originalAccount] +
        Step.snapshot(start: "5", end: "5", category: Step.category(name: "Parks", parent: 7), records: records) +
        [originalAccount, originalAccount, originalAccount, patch]
    )
    func workspace() -> BudgetWorkspace {
        BudgetWorkspace(storage: storage) { origin, _ in try BudgetServer(origin: origin) { try await fixture.next($0) } }
    }
    let device = workspace()
    try device.open()
    try await device.signIn(origin: "https://budget.example.test", email: "fixture@example.test", password: "fixture-password")
    try device.apply { ledger in
        let category = try #require(ledger.categories.first)
        try ledger.saveTransaction(BudgetTransaction(categoryID: category.id, kind: .expense,
                                                     amount: "7.00", currency: "USD", date: "2026-11-21"))
    }
    try await device.updateCredentials(email: " FIXTURE@example.test ", currentPassword: nil, newPassword: nil)
    await #expect(throws: BudgetWorkspaceFailure.self) {
        try await device.updateCredentials(email: "updated@example.test", currentPassword: nil, newPassword: nil)
    }
    try await device.updateCredentials(email: " UPDATED@example.test ", currentPassword: "fixture-password", newPassword: nil)
    #expect(device.status == (revoked ? .needsSignIn : .synced))
    #expect(device.account?.email == "updated@example.test")
    #expect(device.pendingCount == 1)

    let restarted = workspace()
    try restarted.open()
    #expect(restarted.status == (revoked ? .needsSignIn : .offline))
    #expect(restarted.account?.email == "updated@example.test")
    #expect(restarted.pendingCount == 1)
    #expect(restarted.ledger?.report().expense == Decimal(51))
    if revoked { await restarted.sync() }
    #expect(await fixture.remaining == 0)
}

@MainActor
@Test func expiredSessionLeavesTheLinkedBudgetAndPendingWritesOnDisk() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let storage = LedgerStore(fileURL: directory.appendingPathComponent("guest"), key: SymmetricKey(size: .bits256))
    let original = Step.record(id: 31, amount: "22.00", currency: "USD")
    let fixture = ServerFixture(
        [.login(), .account(token: "access.one")] +
        Step.snapshot(start: "5", end: "5", category: Step.category(name: "Parks", parent: 7),
                      records: [original, Step.record(id: 34, amount: "22.00", currency: "USD")]) +
        [
            .init(path: "/account", token: "access.one", status: 401),
            .init(path: "/auth/refresh", method: "POST", cookie: "refresh_token=first", status: 401),
        ]
    )
    func workspace() -> BudgetWorkspace {
        BudgetWorkspace(storage: storage) { origin, _ in try BudgetServer(origin: origin) { try await fixture.next($0) } }
    }
    let device = workspace()
    try device.open()
    try await device.signIn(origin: "https://budget.example.test", email: "fixture@example.test", password: "fixture-password")
    try device.apply { ledger in
        let category = try #require(ledger.categories.first)
        try ledger.saveTransaction(BudgetTransaction(categoryID: category.id, kind: .expense,
                                                     amount: "7.00", currency: "USD", date: "2026-11-21"))
    }
    await device.sync()
    #expect(device.status == .needsSignIn)
    #expect(device.pendingCount == 1)

    let restarted = workspace()
    try restarted.open()
    #expect(restarted.status == .needsSignIn)
    #expect(restarted.account?.id == 446)
    #expect(restarted.pendingCount == 1)
    #expect(restarted.ledger?.report().expense == Decimal(51))
    await restarted.sync()
    #expect(await fixture.remaining == 0)
}
