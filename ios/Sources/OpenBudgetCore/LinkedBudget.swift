import CryptoKit
import Foundation
import Observation

public enum BudgetSyncStatus: String, Sendable {
    case guest, offline, syncing, synced, needsSignIn, conflict
}

public struct BudgetSyncConflict: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let description: String
    public let message: String
    public let canUseLocal: Bool
    public let localSummary: String
    public let serverSummary: String?
}

public struct BudgetMergeDuplicate: Identifiable, Equatable, Sendable {
    public var id: UUID { guest.id }
    public let guest: BudgetTransaction
    public let matches: [BudgetTransaction]
}

public struct BudgetMergePreview: Equatable, Sendable {
    public let guestCategoryCount: Int
    public let guestTransactionCount: Int
    public let duplicates: [BudgetMergeDuplicate]
}

public enum BudgetWorkspaceFailure: LocalizedError, Sendable {
    case notLoaded, busy, missingDependency, staleMerge, signInRequired, missingPassword

    public var errorDescription: String? {
        switch self {
        case .notLoaded: "The local budget could not be opened."
        case .busy: "Wait for the current synchronization."
        case .missingDependency: "A related transaction or category has changed on the server."
        case .staleMerge: "The budget changed. Review the merge again."
        case .signInRequired: "Sign in to connect to your account."
        case .missingPassword: "Enter your current password."
        }
    }
}

@MainActor
@Observable
public final class BudgetWorkspace {
    public private(set) var ledger: BudgetLedger?
    public private(set) var status: BudgetSyncStatus = .guest
    public private(set) var isBusy = false
    public private(set) var lastError: String?
    private var state: BudgetWorkspaceState
    @ObservationIgnored private var storage: LedgerStore?
    @ObservationIgnored private let initialStorage: LedgerStore?
    @ObservationIgnored private let makeServer: (String, Bool) throws -> BudgetServer
    @ObservationIgnored private var connection: BudgetServer.Connection?
    @ObservationIgnored private var rateAttempts: [String: Date] = [:]
    @ObservationIgnored private var warmingGuest = false

    public init() {
        self.initialStorage = nil
        self.state = BudgetWorkspaceState()
        self.makeServer = { try BudgetServer(origin: $0, allowLoopbackHTTP: $1) }
    }

    init(storage: LedgerStore, makeServer: @escaping (String, Bool) throws -> BudgetServer) {
        self.initialStorage = storage
        self.state = BudgetWorkspaceState()
        self.makeServer = makeServer
    }

    public var account: BudgetServer.Account? { activeLink?.snapshot.account }
    public var origin: URL? { activeLink?.snapshot.origin }
    public var sourceIdentity: String { "ios:" + state.installationID.uuidString }
    public var pendingCount: Int { activeLink?.pending.count ?? 0 }
    public var lastSync: Date? { activeLink?.lastSync }
    public var reportPeriod: BudgetReportPeriod? { state.reportPeriods?[state.active ?? "guest"] }

    public func setReportPeriod(_ period: BudgetReportPeriod) throws {
        guard let ledger else { throw BudgetWorkspaceFailure.notLoaded }
        guard period.isValid else { throw BudgetLedgerError.date }
        var candidate = state
        var periods = candidate.reportPeriods ?? [:]
        periods[state.active ?? "guest"] = period
        candidate.reportPeriods = periods
        try commit(candidate, ledger: ledger)
    }

    public var conflicts: [BudgetSyncConflict] {
        guard let link = activeLink else { return [] }
        return link.pending.compactMap { edit in
            guard let issue = edit.issue else { return nil }
            let latest = link.etag(for: edit.change.primary)
            return BudgetSyncConflict(id: edit.id, description: edit.change.description, message: issue,
                                      canUseLocal: edit.change.mayRetry && latest != nil && latest != edit.etag,
                                      localSummary: edit.change.localSummary, serverSummary: link.serverSummary(edit.change.primary))
        }
    }

    public func open() throws {
        guard ledger == nil else { return }
        let guestStore = try initialStorage ?? LedgerStore.appStore()
        let storage = guestStore.companion("budget-workspaces-v1")
        if let saved = try storage.load(BudgetWorkspaceState.self) {
            state = saved
        } else {
            let guest = try guestStore.load()
            var candidate = BudgetWorkspaceState()
            candidate.guest = guest
            try storage.saveValue(candidate)
            state = candidate
        }
        self.storage = storage
        ledger = activeLink?.projection() ?? state.guest
        status = activeLink.map { $0.session == nil ? .needsSignIn : .offline } ?? .guest
    }

    public func apply(_ edit: (inout BudgetLedger) throws -> Void) throws {
        guard let ledger else { throw BudgetWorkspaceFailure.notLoaded }
        var draft = ledger
        try edit(&draft)
        guard ledger != draft else { return }
        if var link = activeLink {
            link.enqueue(from: ledger, to: draft)
            try store(link)
        } else {
            var candidate = state
            candidate.guest = draft
            try commit(candidate, ledger: draft)
        }
    }

    public func moveTransaction(id: UUID, to date: String, placement: BudgetPlacement) throws {
        try move({ try $0.moveTransaction(id: id, to: date, placement: placement) }) { updated in
            updated.transactions.first(where: { $0.id == id }).map { .moveRecord($0, placement) }
        }
    }

    public func moveCategory(id: UUID, under parent: UUID?, placement: BudgetPlacement) throws {
        try move({ try $0.moveCategory(id: id, under: parent, placement: placement) }) { updated in
            updated.categories.first(where: { $0.id == id }).map { .placeCategory($0, placement) }
        }
    }

    private func move(_ edit: (inout BudgetLedger) throws -> Void, change: (BudgetLedger) -> BudgetEdit?) throws {
        guard let ledger else { throw BudgetWorkspaceFailure.notLoaded }
        var updated = ledger
        try edit(&updated)
        guard updated != ledger, let change = change(updated) else { return }
        if var link = activeLink {
            link.append(change)
            try store(link)
        } else {
            var candidate = state
            candidate.guest = updated
            try commit(candidate, ledger: updated)
        }
    }

    public func signIn(origin: String, email: String, password: String, register: Bool = false,
                       allowLoopbackHTTP: Bool = false) async throws {
        guard storage != nil else { throw BudgetWorkspaceFailure.notLoaded }
        guard !isBusy else { throw BudgetWorkspaceFailure.busy }
        isBusy = true
        defer { isBusy = false }
        let server = try makeServer(origin, allowLoopbackHTTP)
        let authenticated = try await (register ? server.register(email: email, password: password) :
                                              server.login(email: email, password: password))
        let key = BudgetLink.key(origin: server.origin, account: authenticated.session.accountID)
        var link: BudgetLink
        if let previous = state.links[key] {
            // Recover any in-flight writes before pulling changed rows into the cache.
            link = previous
        } else {
            let snapshot = try await server.snapshot(using: authenticated)
            link = BudgetLink(session: authenticated.session, snapshot: snapshot)
            link.acceptSnapshot(snapshot)
        }
        link.session = authenticated.session
        var candidate = state
        candidate.active = key
        candidate.links[key] = link
        try commit(candidate, ledger: link.projection())
        connection = authenticated
        status = link.pending.contains(where: { $0.issue != nil }) ? .conflict : .synced
        lastError = nil
    }

    public func signOut() async throws {
        guard !isBusy else { throw BudgetWorkspaceFailure.busy }
        guard var link = activeLink else { return }
        let session = link.session
        link.session = nil
        var candidate = state
        candidate.links[link.key] = link
        candidate.active = nil
        try commit(candidate, ledger: candidate.guest)
        connection = nil
        status = .guest
        lastError = nil
        if let session {
            isBusy = true
            defer { isBusy = false }
            if let server = try? makeServer(session.origin.absoluteString, session.origin.scheme == "http") {
                try? await server.logout(session)
            }
        }
    }

    public func sync() async {
        guard !isBusy, ledger != nil else { return }
        guard let link = activeLink else {
            await warmGuestRates()
            return
        }
        guard link.session != nil else {
            status = .needsSignIn
            return
        }
        isBusy = true
        defer { isBusy = false }
        status = .syncing
        do {
            let server = try makeServer(link.snapshot.origin.absoluteString, link.snapshot.origin.scheme == "http")
            var authenticated = try await authenticatedConnection(server)
            do {
                try await synchronize(server, using: authenticated)
            } catch BudgetServer.Failure.http(let status, _, _) where status == 401 {
                authenticated = try await authenticatedConnection(server, forceRefresh: true)
                try await synchronize(server, using: authenticated)
            }
            status = conflicts.isEmpty ? .synced : .conflict
            lastError = nil
        } catch BudgetServer.Failure.http(let code, _, _) where code == 401 || code == 403 {
            rejectSession()
        } catch BudgetServer.Failure.wrongAccount {
            rejectSession()
        } catch {
            status = .offline
            lastError = error.localizedDescription
        }
    }

    public func resolveConflict(_ id: UUID, useServer: Bool) throws {
        guard !isBusy else { throw BudgetWorkspaceFailure.busy }
        guard var link = activeLink,
              let index = link.pending.firstIndex(where: { $0.id == id && $0.issue != nil }) else { return }
        if useServer {
            var erased: Set<UUID> = [id]
            for item in link.pending where !item.dependencies.isDisjoint(with: erased) { erased.insert(item.id) }
            link.pending.removeAll { erased.contains($0.id) }
        } else {
            guard conflicts.first(where: { $0.id == id })?.canUseLocal == true else {
                throw BudgetWorkspaceFailure.missingDependency
            }
            let new = UUID()
            link.pending[index].id = new
            link.pending[index].prepared = nil
            link.pending[index].etag = link.etag(for: link.pending[index].change.primary)
            link.pending[index].issue = nil
            for item in link.pending.indices where item != index {
                if link.pending[item].dependencies.remove(id) != nil { link.pending[item].dependencies.insert(new) }
                if link.pending[item].versionDependency == id { link.pending[item].versionDependency = new }
                if case let .currency(from, to, rows) = link.pending[item].change {
                    let revised = rows.map { value -> BudgetReviewRow in
                        guard value.versionDependency == id else { return value }
                        var value = value
                        value.versionDependency = new
                        return value
                    }
                    link.pending[item].change = .currency(from: from, to: to, rows: revised)
                }
            }
        }
        try store(link)
        if status != .offline { status = conflicts.isEmpty ? .synced : .conflict }
    }

    public var mergePreview: BudgetMergePreview? {
        guard let link = activeLink, !link.guestReviewed,
              !state.guest.transactions.isEmpty || !state.guest.categories.isEmpty, let ledger else { return nil }
        let synced = Dictionary(grouping: ledger.transactions) { Self.fingerprint($0, ledger: ledger) }
        let duplicate = state.guest.transactions.compactMap { row -> BudgetMergeDuplicate? in
            guard let matches = synced[Self.fingerprint(row, ledger: state.guest)], !matches.isEmpty else { return nil }
            return BudgetMergeDuplicate(guest: row, matches: matches)
        }
        return BudgetMergePreview(guestCategoryCount: state.guest.categories.count,
                                  guestTransactionCount: state.guest.transactions.count, duplicates: duplicate)
    }

    public func dismissMerge() throws {
        guard var link = activeLink else { return }
        link.guestReviewed = true
        try store(link)
    }

    public func mergeGuest(skipping: Set<UUID>) throws {
        guard var link = activeLink, let preview = mergePreview, let ledger else {
            throw BudgetWorkspaceFailure.staleMerge
        }
        var used: Set<UUID> = []
        for row in skipping {
            guard let match = preview.duplicates.first(where: { $0.id == row })?.matches.first(where: { !used.contains($0.id) })
            else { throw BudgetWorkspaceFailure.staleMerge }
            used.insert(match.id)
        }
        let guest = state.guest
        let guestCategories = Dictionary(uniqueKeysWithValues: guest.categories.map { ($0.id, $0) })
        let sortedGuest = guest.categories.sorted {
            Self.categoryPath($0.id, in: guestCategories).count < Self.categoryPath($1.id, in: guestCategories).count
        }
        var draft = ledger
        var categories: [UUID: UUID] = [:]
        for row in sortedGuest {
            let parent = row.parentID.flatMap { categories[$0] }
            if let existing = draft.categories.first(where: { $0.kind == row.kind && $0.name.caseInsensitiveCompare(row.name) == .orderedSame }) {
                // Names are unique within a type. Do not silently move an existing category.
                guard existing.parentID == parent else { throw BudgetWorkspaceFailure.staleMerge }
                categories[row.id] = existing.id
            } else {
                let created = BudgetCategory(name: row.name, kind: row.kind, parentID: parent)
                try draft.saveCategory(created)
                categories[row.id] = created.id
            }
        }
        for row in guest.transactions where !skipping.contains(row.id) {
            guard let categoryID = categories[row.categoryID] else { throw BudgetWorkspaceFailure.staleMerge }
            let rate = row.savedRate(to: draft.preferences.mainCurrency)
            let manual = rate != nil && row.isManualRate(to: draft.preferences.mainCurrency)
            let identity = row.portableIdentity ?? BudgetPortableIdentity(source: sourceIdentity, account: "guest", id: row.id.uuidString)
            let imported = BudgetTransaction(categoryID: categoryID, kind: row.kind, amount: row.amount,
                                             currency: row.currency, date: row.date, note: row.note,
                                             rate: manual ? rate?.rate : nil, portableIdentity: identity)
            try draft.saveTransaction(imported, importedRate: manual ? nil : rate)
        }
        link.enqueue(from: ledger, to: draft)
        link.guestReviewed = true
        try store(link)
    }

    public func updateCredentials(email: String?, currentPassword: String?, newPassword: String?) async throws {
        guard !isBusy else { throw BudgetWorkspaceFailure.busy }
        guard let link = activeLink, link.session != nil else { throw BudgetWorkspaceFailure.signInRequired }
        let server = try makeServer(link.snapshot.origin.absoluteString, link.snapshot.origin.scheme == "http")
        isBusy = true
        defer { isBusy = false }
        var authenticated = try await authenticatedConnection(server)
        let previous: BudgetServer.Account
        do {
            previous = try await server.account(using: authenticated)
        } catch BudgetServer.Failure.http(let status, _, _) where status == 401 {
            authenticated = try await authenticatedConnection(server, forceRefresh: true)
            previous = try await server.account(using: authenticated)
        }
        guard let tag = previous.etag else { throw BudgetServer.Failure.invalidResponse }
        var body: [String: String] = [:]
        if let email = email?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           email != previous.email.lowercased() {
            body["email"] = email
        }
        if let newPassword, !newPassword.isEmpty { body["new_password"] = newPassword }
        guard !body.isEmpty else { return }
        guard let currentPassword, !currentPassword.isEmpty else { throw BudgetWorkspaceFailure.missingPassword }
        body["current_password"] = currentPassword
        let wire = BudgetWireMutation(method: "PATCH", path: "/account", body: try JSONEncoder().encode(body),
                                      key: UUID(), etag: tag, result: .account)
        guard case let .account(updated, sessionsRevoked) = try await server.write(wire, using: authenticated),
              var current = activeLink else {
            throw BudgetServer.Failure.invalidResponse
        }
        if !sessionsRevoked && current.snapshot.account.preferences.mainCurrency != updated.preferences.mainCurrency {
            let refreshed = try await server.update(current.snapshot, using: authenticated)
            // Local writes remain available while updating account settings.
            guard let latest = activeLink else { throw BudgetServer.Failure.wrongAccount }
            current = latest
            current.acceptSnapshot(refreshed)
        } else {
            current.snapshot = current.snapshot.replacing(account: updated)
        }
        for index in current.pending.indices where current.pending[index].change.primary == .account &&
            current.pending[index].etag == tag && current.pending[index].prepared == nil && current.pending[index].issue == nil {
            current.pending[index].etag = updated.etag
        }
        if sessionsRevoked {
            current.session = nil
            connection = nil
            status = .needsSignIn
            lastError = nil
        }
        try store(current)
    }

    private var activeLink: BudgetLink? { state.active.flatMap { state.links[$0] } }

    private func synchronize(_ server: BudgetServer, using authenticated: BudgetServer.Connection) async throws {
        // Verify the account that owns the refresh cookie before replaying any local writes.
        _ = try await server.account(using: authenticated)
        try await replay(server, using: authenticated)
        try await pull(server, using: authenticated)
        try await reconcileRates(server, using: authenticated)
    }

    private func commit(_ candidate: BudgetWorkspaceState, ledger: BudgetLedger) throws {
        guard let storage else { throw BudgetWorkspaceFailure.notLoaded }
        try storage.saveValue(candidate)
        state = candidate
        self.ledger = ledger
    }

    private func store(_ link: BudgetLink) throws {
        guard state.active == link.key else { throw BudgetServer.Failure.wrongAccount }
        var candidate = state
        candidate.links[link.key] = link
        try commit(candidate, ledger: link.projection())
    }

    private func rejectSession() {
        connection = nil
        status = .needsSignIn
        if var link = activeLink {
            link.session = nil
            do { try store(link) }
            catch { lastError = error.localizedDescription }
        }
    }

    private func authenticatedConnection(_ server: BudgetServer, forceRefresh: Bool = false) async throws -> BudgetServer.Connection {
        guard let session = activeLink?.session else { throw BudgetWorkspaceFailure.signInRequired }
        if !forceRefresh, let connection, connection.session.origin == session.origin,
           connection.session.accountID == session.accountID {
            return connection
        }
        // A foreground task can be cancelled when the app moves to the background.
        // Complete token rotation and save its response before returning to that task.
        let fresh = try await Task.detached { try await server.refresh(session) }.value
        guard var link = activeLink, link.key == BudgetLink.key(origin: fresh.session.origin, account: fresh.session.accountID) else {
            throw BudgetServer.Failure.wrongAccount
        }
        link.session = fresh.session
        // Synchronize the rotated cookie with disk before fetching any other endpoint.
        try store(link)
        connection = fresh
        return fresh
    }

    private func replay(_ server: BudgetServer, using authenticated: BudgetServer.Connection) async throws {
        while var link = activeLink, var entry = link.readyEdit {
            // The payload and precondition are persisted once and reused even after an interrupted response.
            let wire: BudgetWireMutation
            do {
                wire = try entry.prepared ?? link.prepare(entry)
                if entry.prepared == nil {
                    entry.prepared = wire
                    if let index = link.pending.firstIndex(where: { $0.id == entry.id }) {
                        link.pending[index] = entry
                        try store(link)
                    }
                }
            } catch BudgetWorkspaceFailure.missingDependency {
                try markConflict(entry.id, message: BudgetWorkspaceFailure.missingDependency.localizedDescription)
                continue
            }
            let receipt: BudgetWriteReceipt
            do {
                receipt = try await server.write(wire, using: authenticated)
            } catch BudgetServer.Failure.http(let code, _, let message) where
                [400, 404, 409, 412, 422, 428].contains(code) {
                try markConflict(entry.id, message: message ?? "This change conflicts with the server budget.")
                continue
            }
            if entry.change.isCurrency {
                // This endpoint returns no rows. Leave the frozen write queued until
                // its canonical revision has been downloaded.
                try await acknowledgeCurrency(entry, using: server, connection: authenticated)
            } else if entry.change.isCategoryMove || entry.change.isRecordMove {
                // A move can compact sibling positions without changing their timestamps or ETags.
                // Keep the idempotent write queued until the whole resulting order is durable.
                guard let previous = activeLink?.snapshot else { throw BudgetServer.Failure.wrongAccount }
                let refreshed = try await server.update(previous, using: authenticated)
                guard var current = activeLink else { throw BudgetServer.Failure.wrongAccount }
                try current.acknowledge(entry, receipt: receipt)
                current.acceptSnapshot(refreshed)
                try store(current)
            } else {
                guard var latest = activeLink else { throw BudgetServer.Failure.wrongAccount }
                try latest.acknowledge(entry, receipt: receipt)
                try store(latest)
            }
        }
    }

    private func acknowledgeCurrency(_ entry: BudgetPendingEdit, using server: BudgetServer,
                                     connection: BudgetServer.Connection) async throws {
        guard let previous = activeLink?.snapshot else { throw BudgetServer.Failure.wrongAccount }
        let refreshed = try await server.update(previous, using: connection)
        guard var current = activeLink else { throw BudgetServer.Failure.wrongAccount }
        try current.acknowledge(entry, receipt: .none)
        current.acceptSnapshot(refreshed)
        // Rebind changes only when the server's original data still agrees with
        // the prior state. A concurrent edit to the same record remains stale.
        for index in current.pending.indices where current.pending[index].prepared == nil {
            if let tag = current.pending[index].etag, case let .record(id) = current.pending[index].change.primary,
               let serverID = try? current.serverRecord(id), let old = previous.records[serverID],
               let new = refreshed.records[serverID], tag == old.etag, old.currency == new.currency,
               old.amount == new.amount, old.occurredOn == new.occurredOn, old.description == new.description,
               old.category.id == new.category.id {
                current.pending[index].etag = new.etag
            }
            if current.pending[index].change.primary == .account,
               current.pending[index].etag == nil || current.pending[index].etag == previous.account.etag {
                current.pending[index].etag = refreshed.account.etag
            }
        }
        try store(current)
    }

    private func markConflict(_ id: UUID, message: String) throws {
        guard var link = activeLink, let index = link.pending.firstIndex(where: { $0.id == id }) else { return }
        link.pending[index].issue = message
        try store(link)
    }

    private func pull(_ server: BudgetServer, using authenticated: BudgetServer.Connection) async throws {
        guard let previous = activeLink?.snapshot else { throw BudgetServer.Failure.wrongAccount }
        let refreshed = try await server.update(previous, using: authenticated)
        guard var current = activeLink else { throw BudgetServer.Failure.wrongAccount }
        current.acceptSnapshot(refreshed)
        try store(current)
    }

    private func reconcileRates(_ server: BudgetServer, using authenticated: BudgetServer.Connection) async throws {
        guard let link = activeLink else { return }
        let pending = Set(link.pending.flatMap { $0.change.affected })
        let unresolved = link.snapshot.records.values.filter {
            $0.conversion.status != nil && !pending.contains(.record(link.recordID($0.id)))
        }.sorted { $0.id < $1.id }
        let candidates = scheduleRates(unresolved) { "linked|\(link.key)|\($0.id)|\($0.etag)" }
        for row in candidates {
            let request = BudgetWireMutation(method: "POST", path: "/records/\(row.id)/reconcile-rate",
                                             etag: row.etag, result: .record)
            do {
                guard case let .record(new) = try await server.write(request, using: authenticated), new.id == row.id
                else { throw BudgetServer.Failure.invalidResponse }
                if new.etag != row.etag, var current = activeLink {
                    current.acceptSnapshot(current.snapshot.replacing(records: current.snapshot.records.merging([new.id: new]) { _, latest in latest }))
                    try store(current)
                }
            } catch BudgetServer.Failure.http(let code, _, _) where code == 404 || code == 412 {
                continue
            } catch let error as URLError {
                if error.code == .cancelled { throw error }
                return
            }
        }
    }

    private func mayAttemptRate(_ key: String) -> Bool {
        let now = Date()
        if let previous = rateAttempts[key], now.timeIntervalSince(previous) < 180 { return false }
        if rateAttempts.count > 2_000, let oldest = rateAttempts.min(by: { $0.value < $1.value })?.key {
            rateAttempts[oldest] = nil
        }
        rateAttempts[key] = now
        return true
    }

    private func scheduleRates<Item>(_ choices: [Item], key: (Item) -> String) -> [Item] {
        var items: [Item] = []
        for choice in choices where mayAttemptRate(key(choice)) {
            items.append(choice)
            if items.count == 4 { break }
        }
        return items
    }

    private static func categoryPath(_ id: UUID, in categories: [UUID: BudgetCategory]) -> [String] {
        var id: UUID? = id
        var names: [String] = []
        while let item = id, let row = categories[item], names.count < 5 {
            names.append(row.name)
            id = row.parentID
        }
        return names.reversed()
    }

    private static func fingerprint(_ row: BudgetTransaction, ledger: BudgetLedger) -> [String] {
        let categories = Dictionary(uniqueKeysWithValues: ledger.categories.map { ($0.id, $0) })
        return [row.kind.rawValue, row.date, row.amount, row.currency, row.note.trimmingCharacters(in: .whitespacesAndNewlines)] +
            categoryPath(row.categoryID, in: categories).map { $0.lowercased() }
    }

    private func warmGuestRates() async {
        guard !isBusy, !warmingGuest else { return }
        let guest = state.guest
        let target = guest.preferences.mainCurrency
        let foreign = guest.transactions.filter { $0.currency != target }
        let choices = Set(foreign.map { GuestRateRequest(currency: $0.currency, target: target, date: nil) } +
                          foreign.filter { $0.savedRate(to: target) == nil || $0.isProvisionalRate(to: target) }
                            .map { GuestRateRequest(currency: $0.currency, target: target, date: $0.date) })
        let pending = scheduleRates(choices.sorted { ($0.date ?? "") > ($1.date ?? "") }) {
            "guest|\($0.currency)|\($0.target)|\($0.date ?? "latest")"
        }
        guard !pending.isEmpty else { return }
        warmingGuest = true
        defer { warmingGuest = false }
        await withTaskGroup(of: BudgetRateObservation?.self) { group in
            for choice in pending { group.addTask { await choice.fetch() } }
            for await result in group {
                guard let observation = result, state.active == nil else { continue }
                var candidate = state
                do {
                    try candidate.guest.cacheRate(observation)
                    try commit(candidate, ledger: candidate.guest)
                } catch { continue }
            }
        }
    }
}

private struct GuestRateRequest: Hashable, Sendable {
    let currency: String
    let target: String
    let date: String?

    func fetch() async -> BudgetRateObservation? {
        guard var parts = URLComponents(string: "https://api.frankfurter.dev/v2/rate/\(currency)/\(target)") else { return nil }
        if let date { parts.queryItems = [URLQueryItem(name: "date", value: date)] }
        guard let url = parts.url else { return nil }
        do {
            let (data, response) = try await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 5))
            guard (response as? HTTPURLResponse)?.statusCode == 200, data.count <= 64 * 1024,
                  let values = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  values["base"] as? String == currency, values["quote"] as? String == target,
                  let observation = values["date"] as? String, BudgetLedger.calendarDay(observation) != nil,
                  date.map({ requested in
                      guard let end = BudgetLedger.calendarDay(requested), let start = BudgetLedger.calendarDay(observation) else { return false }
                      return (0...7).contains(end - start)
                  }) ?? true,
                  let number = values["rate"] as? NSNumber,
                  let rate = BudgetDecimal.normalize(number.stringValue, maxScale: 18, fixedScale: false)
            else { return nil }
            return BudgetRateObservation(source: currency, target: target, date: observation, rate: rate, requestedDate: date)
        } catch { return nil }
    }
}
