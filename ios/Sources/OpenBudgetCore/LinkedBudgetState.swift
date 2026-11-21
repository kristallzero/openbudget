import CryptoKit
import Foundation

struct BudgetWorkspaceState: Codable, Sendable {
    var installationID = UUID()
    var guest = BudgetLedger()
    var links: [String: BudgetLink] = [:]
    var active: String?
}

struct BudgetLink: Codable, Sendable {
    var session: BudgetServer.Session?
    var snapshot: BudgetServer.Snapshot
    var categoryAliases: [Int64: UUID] = [:]
    var recordAliases: [Int64: UUID] = [:]
    var portableIdentities: [UUID: BudgetPortableIdentity] = [:]
    var rateHistory: [UUID: BudgetTransaction] = [:]
    var observations: [BudgetRateObservation] = []
    var pending: [BudgetPendingEdit] = []
    var guestReviewed = false
    var lastSync: Date?

    var key: String { Self.key(origin: snapshot.origin, account: snapshot.account.id) }

    static func key(origin: URL, account: Int64) -> String {
        "\(origin.absoluteString)|\(account)"
    }

    func categoryID(_ id: Int64) -> UUID {
        categoryAliases[id] ?? stableID("category", id)
    }

    func recordID(_ id: Int64) -> UUID {
        recordAliases[id] ?? stableID("record", id)
    }

    private func stableID(_ type: String, _ id: Int64) -> UUID {
        let digest = Array(SHA256.hash(data: Data("\(key)|\(type)|\(id)".utf8)).prefix(16))
        return UUID(uuid: (digest[0], digest[1], digest[2], digest[3], digest[4], digest[5],
                          (digest[6] & 0x0f) | 0x80, digest[7], (digest[8] & 0x3f) | 0x80,
                          digest[9], digest[10], digest[11], digest[12], digest[13], digest[14], digest[15]))
    }

    func projection() -> BudgetLedger {
        var categories = Dictionary(uniqueKeysWithValues: snapshot.categories.values.map { row in
            let id = categoryID(row.id)
            return (id, BudgetCategory(id: id, name: row.name, kind: row.kind.local, parentID: row.parentID.map(categoryID)))
        })
        var records = Dictionary(uniqueKeysWithValues: snapshot.records.values.map { row in
            let record = localRecord(row)
            return (record.id, record)
        })
        var preferences = snapshot.account.preferences.local
        var categoryOrder = snapshot.categories.values.sorted(by: categoryOrdered).map { categoryID($0.id) }
        var recordOrder = snapshot.records.values.sorted(by: recordOrdered).map { recordID($0.id) }
        let blocked = blockedEdits()
        for entry in pending where !blocked.contains(entry.id) {
            switch entry.change {
            case let .createCategory(row):
                if categories.updateValue(row, forKey: row.id) == nil { categoryOrder.append(row.id) }
            case let .renameCategory(row):
                if categories[row.id] != nil { categories[row.id]?.name = row.name }
            case let .moveCategory(row):
                if categories[row.id] != nil {
                    categories[row.id]?.parentID = row.parentID
                    categoryOrder.removeAll { $0 == row.id }
                    categoryOrder.append(row.id)
                }
            case let .deleteCategory(_, branch, removed):
                branch.forEach { categories[$0] = nil }
                removed.forEach { records[$0] = nil }
            case let .writeRecord(row, _, _):
                if records.updateValue(row, forKey: row.id) == nil { recordOrder.append(row.id) }
            case let .deleteRecord(row):
                records[row.id] = nil
            case let .preferences(from, to):
                if from.language != to.language { preferences.language = to.language }
                if from.theme != to.theme { preferences.theme = to.theme }
                if from.dateFormat != to.dateFormat { preferences.dateFormat = to.dateFormat }
            case let .currency(_, target, _):
                preferences.mainCurrency = target
            }
        }
        let visibleRecords = recordOrder.compactMap { records[$0] }.filter { categories[$0.categoryID] != nil }
        return BudgetLedger(categories: categoryOrder.compactMap { categories[$0] }, transactions: visibleRecords,
                            preferences: preferences, observations: observations)
    }

    private func blockedEdits() -> Set<UUID> {
        var blocked: Set<UUID> = []
        for edit in pending where edit.issue != nil || !edit.dependencies.isDisjoint(with: blocked) {
            blocked.insert(edit.id)
        }
        return blocked
    }

    private func localRecord(_ server: BudgetServer.Record) -> BudgetTransaction {
        let id = recordID(server.id)
        let row = BudgetTransaction(id: id, categoryID: categoryID(server.category.id), kind: server.kind.local,
                                    amount: server.amount, currency: server.currency, date: server.occurredOn,
                                    note: server.description ?? "",
                                    portableIdentity: portableIdentities[id] ?? BudgetPortableIdentity(
                                        source: snapshot.origin.absoluteString, account: String(snapshot.account.id), id: String(server.id)))
        var result = row
        let previous = rateHistory[id].flatMap { item in
            item.currency == row.currency && item.date == row.date ? item : nil
        }
        if let observation = server.conversion.observation, observation.source != observation.target {
            result.setRate(observation, retaining: previous, manual: server.conversion.source == "manual")
        } else {
            // Retain earlier targets, including when the current conversion is an identity.
            var previous = previous
            if server.conversion.status == "missing" { previous?.forgetRate(to: server.conversion.targetCurrency) }
            result.setRate(nil, retaining: previous)
        }
        return result
    }

    mutating func acceptSnapshot(_ next: BudgetServer.Snapshot) {
        for row in snapshot.records.values where next.records[row.id]?.conversion.targetCurrency != row.conversion.targetCurrency {
            let local = localRecord(row)
            if next.records[row.id] != nil, local.rate != nil {
                rateHistory[local.id] = local
            }
        }
        for row in snapshot.records.values {
            let updated = next.records[row.id]
            if updated?.currency != row.currency || updated?.occurredOn != row.occurredOn {
                rateHistory[recordID(row.id)] = nil
            }
            if updated == nil { portableIdentities[recordID(row.id)] = nil }
        }
        snapshot = next
        for row in next.records.values where row.conversion.source == "frankfurter" {
            if let observation = row.conversion.observation { saveObservation(observation) }
        }
        lastSync = .now
    }

    mutating func saveObservation(_ observation: BudgetRateObservation) {
        observations.removeAll { old in
            old.source == observation.source && old.target == observation.target && old.date == observation.date
        }
        observations.append(observation)
    }

    mutating func enqueue(from original: BudgetLedger, to edited: BudgetLedger) {
        let categories = Dictionary(uniqueKeysWithValues: original.categories.map { ($0.id, $0) })
        let records = Dictionary(uniqueKeysWithValues: original.transactions.map { ($0.id, $0) })
        let newCategories = Set(edited.categories.map(\.id))
        let newRecords = Set(edited.transactions.map(\.id))
        let removedCategories = Set(categories.keys).subtracting(newCategories)
        let projectedRows = edited.categories.sorted { left, right in
            categoryDepth(left, in: edited.categories) < categoryDepth(right, in: edited.categories)
        }
        for row in projectedRows {
            if let previous = categories[row.id] {
                if previous.name != row.name { append(.renameCategory(row)) }
                if previous.parentID != row.parentID { append(.moveCategory(row)) }
            } else {
                append(.createCategory(row))
            }
        }
        for row in edited.transactions where records[row.id] != row {
            append(.writeRecord(row, previous: records[row.id], target: edited.preferences.mainCurrency))
        }
        for row in original.transactions where !newRecords.contains(row.id) && !removedCategories.contains(row.categoryID) {
            append(.deleteRecord(row))
        }
        for row in original.categories where removedCategories.contains(row.id) && !(row.parentID.map(removedCategories.contains) ?? false) {
            let branch = original.categoryBranch(id: row.id).intersection(removedCategories)
            let removed = original.transactions.filter { branch.contains($0.categoryID) && !newRecords.contains($0.id) }.map(\.id)
            append(.deleteCategory(row, branch: branch, records: Set(removed)))
        }
        let from = original.preferences
        let to = edited.preferences
        if from.language != to.language || from.dateFormat != to.dateFormat || from.theme != to.theme {
            append(.preferences(from: from, to: to))
        }
        if from.mainCurrency != to.mainCurrency {
            let rows = edited.transactions.map { row -> BudgetReviewRow in
                let previous = pending.last { $0.change.affected.contains(.record(row.id)) && $0.issue == nil }
                return BudgetReviewRow(id: row.id, etag: previous == nil ? etag(for: .record(row.id)) : nil,
                                       versionDependency: previous?.id,
                                       rate: row.savedRate(to: to.mainCurrency) ?? edited.closestRate(source: row.currency, target: to.mainCurrency, date: row.date),
                                       manual: row.isManualRate(to: to.mainCurrency))
            }
            append(.currency(from: from.mainCurrency, to: to.mainCurrency, rows: rows))
        }
    }

    private mutating func append(_ change: BudgetEdit) {
        let references = change.references
        let dependencies = Set(pending.filter { prior in
            change.isCurrency || prior.change.isCurrency || !prior.change.affected.isDisjoint(with: references)
        }.map(\.id))
        let version = pending.last { $0.change.affected.contains(change.primary) }
        let order = change.isCategoryMove ? anticipatedCategoryOrder : nil
        pending.append(BudgetPendingEdit(change: change, dependencies: dependencies,
                                         etag: version == nil ? etag(for: change.primary) : nil,
                                         versionDependency: version?.id, orderRevision: order))
    }

    private var anticipatedCategoryOrder: String {
        let base = snapshot.categoryOrderRevision
        let delta = pending.filter { $0.change.changesCategoryOrder }.count
        guard delta > 0, let split = base.lastIndex(of: "-"), base.last == "\"",
              let current = Int64(base[base.index(after: split)..<base.index(before: base.endIndex)])
        else { return base }
        return base[...split] + String(current + Int64(delta)) + "\""
    }

    var readyEdit: BudgetPendingEdit? {
        let keys = Set(pending.map(\.id))
        return pending.first { $0.issue == nil && $0.dependencies.isDisjoint(with: keys) }
    }

    func etag(for resource: BudgetEditResource) -> String? {
        switch resource {
        case let .category(id):
            snapshot.categories.first { categoryID($0.key) == id }?.value.etag
        case let .record(id):
            snapshot.records.first { recordID($0.key) == id }?.value.etag
        case .account:
            snapshot.account.etag
        }
    }

    func serverSummary(_ resource: BudgetEditResource) -> String? {
        switch resource {
        case let .category(id):
            snapshot.categories.first { categoryID($0.key) == id }?.value.name
        case let .record(id):
            snapshot.records.first { recordID($0.key) == id }.map { Self.summarize(localRecord($0.value)) }
        case .account:
            Self.summarize(snapshot.account.preferences.local)
        }
    }

    static func summarize(_ record: BudgetTransaction) -> String {
        ["\(record.amount) \(record.currency)", record.date, record.note].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static func summarize(_ preferences: BudgetPreferences) -> String {
        [preferences.mainCurrency, preferences.language, preferences.theme, preferences.dateFormat].joined(separator: " · ")
    }

    func serverCategory(_ local: UUID) throws -> Int64 {
        guard let remote = categoryAliases.first(where: { $0.value == local })?.key ??
                snapshot.categories.keys.first(where: { categoryID($0) == local })
        else { throw BudgetWorkspaceFailure.missingDependency }
        return remote
    }

    func serverRecord(_ local: UUID) throws -> Int64 {
        guard let remote = recordAliases.first(where: { $0.value == local })?.key ??
                snapshot.records.keys.first(where: { recordID($0) == local })
        else { throw BudgetWorkspaceFailure.missingDependency }
        return remote
    }

    mutating func acknowledge(_ entry: BudgetPendingEdit, receipt: BudgetWriteReceipt) throws {
        var account = snapshot.account
        var categories = snapshot.categories
        var records = snapshot.records
        var categoryOrder = snapshot.categoryOrderRevision
        switch (entry.change, receipt) {
        case let (.createCategory(local), .category(remote)):
            categoryAliases[remote.id] = local.id
            categories[remote.id] = remote
        case let (.renameCategory, .category(remote)), let (.moveCategory, .category(remote)):
            categories[remote.id] = remote
        case let (.writeRecord(local, _, _), .record(remote)):
            recordAliases[remote.id] = local.id
            if let identity = local.portableIdentity { portableIdentities[local.id] = identity }
            if let prior = records[remote.id] {
                if prior.currency != remote.currency || prior.occurredOn != remote.occurredOn {
                    rateHistory[local.id] = nil
                } else if prior.conversion.targetCurrency != remote.conversion.targetCurrency {
                    rateHistory[local.id] = localRecord(prior)
                }
            }
            records[remote.id] = remote
            if remote.conversion.source == "frankfurter", let rate = remote.conversion.observation { saveObservation(rate) }
        case let (.deleteCategory(_, branch, removed), .none):
            for id in branch { categories[try serverCategory(id)] = nil }
            for id in removed { records[try serverRecord(id)] = nil; rateHistory[id] = nil; portableIdentities[id] = nil }
        case let (.deleteRecord(row), .none):
            records[try serverRecord(row.id)] = nil
            rateHistory[row.id] = nil
            portableIdentities[row.id] = nil
        case let (.preferences, .account(updated, _)):
            account = updated
        case (.currency, .none):
            break
        default:
            throw BudgetServer.Failure.invalidResponse
        }
        // Acknowledged writes change order exactly once for these actions. The feed
        // revalidates the true revision before any subsequent synchronize pass.
        if entry.change.changesCategoryOrder, let end = categoryOrder.lastIndex(of: "-"), categoryOrder.last == "\"",
           let number = Int64(categoryOrder[categoryOrder.index(after: end)..<categoryOrder.index(before: categoryOrder.endIndex)]) {
            categoryOrder = categoryOrder[...end] + String(number + 1) + "\""
        }
        snapshot = BudgetServer.Snapshot(origin: snapshot.origin, account: account, categories: categories, records: records,
                                         cursor: snapshot.cursor, recordOrderRevision: snapshot.recordOrderRevision,
                                         categoryOrderRevision: categoryOrder)
        pending.removeAll { $0.id == entry.id }
        for index in pending.indices {
            if pending[index].versionDependency == entry.id {
                pending[index].etag = receipt.etag
                pending[index].versionDependency = nil
            }
            if case let .currency(from, to, entries) = pending[index].change {
                let revised = entries.map { item -> BudgetReviewRow in
                    guard item.versionDependency == entry.id else { return item }
                    var item = item
                    item.versionDependency = nil
                    item.etag = receipt.etag
                    return item
                }
                pending[index].change = .currency(from: from, to: to, rows: revised)
            }
        }
    }
}

private func categoryDepth(_ row: BudgetCategory, in rows: [BudgetCategory]) -> Int {
    var depth = 0
    var parent = row.parentID
    while let id = parent, depth < 5 {
        depth += 1
        parent = rows.first { $0.id == id }?.parentID
    }
    return depth
}

private func categoryOrdered(_ left: BudgetServer.Category, _ right: BudgetServer.Category) -> Bool {
    let leftPosition = left.position.flatMap(Int64.init) ?? 0
    let rightPosition = right.position.flatMap(Int64.init) ?? 0
    return leftPosition == rightPosition ? left.id < right.id : leftPosition < rightPosition
}

private func recordOrdered(_ left: BudgetServer.Record, _ right: BudgetServer.Record) -> Bool {
    if left.occurredOn != right.occurredOn { return left.occurredOn > right.occurredOn }
    let leftPosition = left.position.flatMap(Int64.init) ?? 0
    let rightPosition = right.position.flatMap(Int64.init) ?? 0
    return leftPosition == rightPosition ? left.id < right.id : leftPosition < rightPosition
}

extension BudgetServer.Kind {
    var local: TransactionKind { self == .expense ? .expense : .income }
}

extension BudgetServer.Preferences {
    var local: BudgetPreferences {
        BudgetPreferences(mainCurrency: mainCurrency, language: language, theme: theme, dateFormat: dateFormat)
    }
}

extension BudgetServer.Conversion {
    var observation: BudgetRateObservation? {
        guard !rate.isEmpty, !effectiveDate.isEmpty, status != "missing" else { return nil }
        return BudgetRateObservation(source: sourceCurrency, target: targetCurrency, date: effectiveDate, rate: rate)
    }
}

enum BudgetEditResource: Hashable, Codable, Sendable {
    case category(UUID), record(UUID), account
}

struct BudgetReviewRow: Codable, Sendable {
    let id: UUID
    var etag: String?
    var versionDependency: UUID?
    let rate: BudgetRateObservation?
    let manual: Bool
}

enum BudgetEdit: Codable, Sendable {
    case createCategory(BudgetCategory)
    case renameCategory(BudgetCategory)
    case moveCategory(BudgetCategory)
    case deleteCategory(BudgetCategory, branch: Set<UUID>, records: Set<UUID>)
    case writeRecord(BudgetTransaction, previous: BudgetTransaction?, target: String)
    case deleteRecord(BudgetTransaction)
    case preferences(from: BudgetPreferences, to: BudgetPreferences)
    case currency(from: String, to: String, rows: [BudgetReviewRow])

    var primary: BudgetEditResource {
        switch self {
        case let .createCategory(row), let .renameCategory(row), let .moveCategory(row),
             let .deleteCategory(row, _, _): .category(row.id)
        case let .writeRecord(row, _, _), let .deleteRecord(row): .record(row.id)
        case .preferences, .currency: .account
        }
    }

    var affected: Set<BudgetEditResource> {
        if case let .deleteCategory(_, categories, records) = self {
            return Set(categories.map(BudgetEditResource.category) + records.map(BudgetEditResource.record))
        }
        return [primary]
    }

    var references: Set<BudgetEditResource> {
        var result = affected
        switch self {
        case let .createCategory(row), let .moveCategory(row):
            if let parent = row.parentID { result.insert(.category(parent)) }
        case let .writeRecord(row, _, _), let .deleteRecord(row):
            result.insert(.category(row.categoryID))
        default: break
        }
        return result
    }

    var isCurrency: Bool { if case .currency = self { true } else { false } }
    var isCategoryMove: Bool { if case .moveCategory = self { true } else { false } }

    var changesCategoryOrder: Bool {
        switch self {
        case .createCategory, .moveCategory, .deleteCategory: true
        default: false
        }
    }

    var description: String {
        switch self {
        case let .createCategory(row), let .renameCategory(row), let .moveCategory(row),
             let .deleteCategory(row, _, _): row.name
        case let .writeRecord(row, _, _), let .deleteRecord(row):
            row.note.isEmpty ? "\(row.amount) \(row.currency)" : row.note
        case .preferences: "Preferences"
        case let .currency(from, to, _): "\(from) → \(to)"
        }
    }

    var mayRetry: Bool {
        switch self {
        case .writeRecord(_, .some, _), .deleteRecord, .renameCategory, .preferences: true
        default: false
        }
    }

    var localSummary: String {
        switch self {
        case let .writeRecord(row, _, _), let .deleteRecord(row): BudgetLink.summarize(row)
        case let .preferences(_, to): BudgetLink.summarize(to)
        default: description
        }
    }
}

struct BudgetPendingEdit: Codable, Sendable {
    var id = UUID()
    var change: BudgetEdit
    var dependencies: Set<UUID>
    var etag: String?
    var versionDependency: UUID?
    var orderRevision: String?
    var prepared: BudgetWireMutation?
    var issue: String?
}
