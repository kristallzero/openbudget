import Foundation

public enum TransactionKind: String, Codable, CaseIterable, Sendable {
    case expense, income
}

public struct BudgetPreferences: Codable, Equatable, Sendable {
    public var mainCurrency: String
    public var language: String
    public var theme: String
    public var dateFormat: String
    public var timezone: String?
    public var recordSort: BudgetSort?
    public var recordAscending: Bool?
    public var categorySort: BudgetSort?
    public var categoryAscending: Bool?

    public init(mainCurrency: String = "USD", language: String = "en", theme: String = "system",
                dateFormat: String = "DD.MM.YYYY", timezone: String? = nil,
                recordSort: BudgetSort? = nil, recordAscending: Bool? = nil,
                categorySort: BudgetSort? = nil, categoryAscending: Bool? = nil) {
        self.mainCurrency = mainCurrency
        self.language = language
        self.theme = theme
        self.dateFormat = dateFormat
        self.timezone = timezone
        self.recordSort = recordSort
        self.recordAscending = recordAscending
        self.categorySort = categorySort
        self.categoryAscending = categoryAscending
    }
}

public enum BudgetSort: String, Codable, Hashable, Sendable {
    case date = "occurred_on"
    case created = "created_at"
    case modified = "updated_at"
    case name, manual

    public static let records: [Self] = [.date, .created, .modified]
    public static let categories: [Self] = [.manual, .name, .created, .modified]
}

public enum BudgetPlacement: Codable, Hashable, Sendable {
    case before(UUID), after(UUID), end

    var anchor: UUID? {
        switch self {
        case let .before(id), let .after(id): id
        case .end: nil
        }
    }
}

public struct BudgetCategory: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public var name: String
    public var kind: TransactionKind
    public var parentID: UUID?
    public var createdAt: Date?
    public var updatedAt: Date?
    var remoteID: Int64?

    public init(id: UUID = UUID(), name: String, kind: TransactionKind, parentID: UUID? = nil,
                createdAt: Date? = nil, updatedAt: Date? = nil) {
        self.id = id
        self.name = name
        self.kind = kind
        self.parentID = parentID
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public struct BudgetTransaction: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public var categoryID: UUID
    public var kind: TransactionKind
    public var amount: String
    public var currency: String
    public var date: String
    public var note: String
    public var rate: String?
    public var rateTarget: String?
    public var rateDate: String?
    public var portableIdentity: BudgetPortableIdentity?
    public var createdAt: Date?
    public var updatedAt: Date?
    var remoteID: Int64?
    private var previousRates: [String: BudgetRateObservation]?
    private var manualTargets: Set<String>?
    private var provisionalTargets: Set<String>?
    private var rateProvenance: [String: String]?

    public init(id: UUID = UUID(), categoryID: UUID, kind: TransactionKind, amount: String,
                currency: String, date: String, note: String = "", rate: String? = nil,
                rateTarget: String? = nil, rateDate: String? = nil,
                portableIdentity: BudgetPortableIdentity? = nil, createdAt: Date? = nil,
                updatedAt: Date? = nil) {
        self.id = id
        self.categoryID = categoryID
        self.kind = kind
        self.amount = amount
        self.currency = currency
        self.date = date
        self.note = note
        self.rate = rate
        self.rateTarget = rateTarget
        self.rateDate = rateDate
        self.portableIdentity = portableIdentity
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public func savedRate(to target: String) -> BudgetRateObservation? {
        if let current = currentRate, current.target == target { return current }
        return previousRates?[target]
    }

    public func isManualRate(to target: String) -> Bool {
        // Earlier guest files stored only the exact-date rate, with no source marker.
        manualTargets?.contains(target) ?? (savedRate(to: target)?.date == date)
    }

    public func isProvisionalRate(to target: String) -> Bool {
        guard let rate = savedRate(to: target) else { return false }
        // Legacy ledgers used a date mismatch to mark estimated conversions.
        return provisionalTargets?.contains(target) ?? (!isManualRate(to: target) && rate.date != date)
    }

    public func conversionSource(to target: String) -> String? {
        rateProvenance?[target] ?? (isManualRate(to: target) ? "manual" : nil)
    }

    mutating func forgetRate(to target: String) {
        previousRates?.removeValue(forKey: target)
        manualTargets?.remove(target)
        provisionalTargets?.remove(target)
        rateProvenance?.removeValue(forKey: target)
        guard rateTarget == target else { return }
        let next = previousRates?.keys.sorted().first.flatMap { previousRates?.removeValue(forKey: $0) }
        rate = next?.rate
        rateTarget = next?.target
        rateDate = next?.date
    }

    mutating func setRate(_ selected: BudgetRateObservation?, retaining previous: BudgetTransaction?, manual: Bool? = nil,
                          provisional: Bool? = nil, provenance: String? = nil) {
        let current = previous?.currentRate
        previousRates = previous?.previousRates
        if let previous {
            let priorTargets = (previous.previousRates?.keys.map { $0 } ?? []) + (current.map { [$0.target] } ?? [])
            manualTargets = Set(priorTargets.filter { previous.isManualRate(to: $0) })
            provisionalTargets = Set(priorTargets.filter { previous.isProvisionalRate(to: $0) })
            rateProvenance = priorTargets.reduce(into: [:]) { $0[$1] = previous.conversionSource(to: $1) }
        } else {
            manualTargets = nil
            provisionalTargets = nil
            rateProvenance = nil
        }
        if let selected {
            if let current, current.target != selected.target {
                var other = previousRates ?? [:]
                other[current.target] = current
                previousRates = other
            }
            previousRates?.removeValue(forKey: selected.target)
            let isManual = manual ?? previous?.isManualRate(to: selected.target) ?? false
            var targets = manualTargets ?? []
            if isManual {
                targets.insert(selected.target)
            } else {
                targets.remove(selected.target)
            }
            manualTargets = targets
            var estimates = provisionalTargets ?? []
            if provisional ?? previous?.isProvisionalRate(to: selected.target) ?? false {
                estimates.insert(selected.target)
            } else {
                estimates.remove(selected.target)
            }
            provisionalTargets = estimates
            var sources = rateProvenance ?? [:]
            sources[selected.target] = provenance ?? (isManual ? "manual" : previous?.conversionSource(to: selected.target))
            rateProvenance = sources
        }
        let stored = selected ?? current
        rate = stored?.rate
        rateTarget = stored?.target
        rateDate = stored?.date
    }

    private var currentRate: BudgetRateObservation? {
        guard let rate, let rateTarget, let rateDate else { return nil }
        return BudgetRateObservation(source: currency, target: rateTarget, date: rateDate, rate: rate)
    }
}

public struct BudgetRateObservation: Codable, Equatable, Sendable {
    public let source: String
    public let target: String
    public let date: String
    public let rate: String
    let requestedDate: String?

    public init(source: String, target: String, date: String, rate: String, requestedDate: String? = nil) {
        self.source = source
        self.target = target
        self.date = date
        self.rate = rate
        self.requestedDate = requestedDate
    }
}

public struct BudgetTotals: Equatable, Sendable {
    public private(set) var income: Decimal = .zero
    public private(set) var expense: Decimal = .zero
    public var net: Decimal { income - expense }
    public private(set) var hasPrecisionLoss = false

    mutating func add(_ amount: Decimal, kind: TransactionKind) {
        var previous = kind == .income ? income : expense
        var amount = amount
        var rounded = Decimal.zero
        let result = NSDecimalAdd(&rounded, &previous, &amount, .bankers)
        hasPrecisionLoss = hasPrecisionLoss || result != .noError
        guard !rounded.isNaN else { return }
        if kind == .income { income = rounded }
        else { expense = rounded }
    }

    mutating func add(_ totals: BudgetTotals) {
        add(totals.income, kind: .income)
        add(totals.expense, kind: .expense)
        hasPrecisionLoss = hasPrecisionLoss || totals.hasPrecisionLoss
    }
}

public struct BudgetReport: Equatable, Sendable {
    public let currency: String
    public let totals: BudgetTotals
    public let originals: [String: BudgetTotals]
    public let missingCount: Int
    public let provisionalCount: Int
    public let categoryTotals: [UUID: BudgetTotals]
    public let dailyTotals: [String: BudgetTotals]
    public var income: Decimal { totals.income }
    public var expense: Decimal { totals.expense }
    public var net: Decimal { totals.net }
    public var hasPrecisionLoss: Bool {
        totals.hasPrecisionLoss || originals.values.contains(where: \.hasPrecisionLoss) ||
            categoryTotals.values.contains(where: \.hasPrecisionLoss) || dailyTotals.values.contains(where: \.hasPrecisionLoss)
    }
}

public struct BudgetCurrencyReview: Equatable, Sendable {
    public struct Row: Identifiable, Equatable, Sendable {
        public let id: UUID
        public let date: String
        public let source: String
        public let originalAmount: String
        public let note: String
        public let rate: BudgetRateObservation?
        public let amount: Decimal?
        public let requiresApproval: Bool
        let manual: Bool
        let provisional: Bool
    }

    public let target: String
    public let rows: [Row]
    public var missing: Int { rows.count { $0.amount == nil } }
    let source: String
    let input: [UUID: String]
    let originals: [BudgetTransaction]
}

public enum BudgetLedgerError: Error, LocalizedError, Equatable, Sendable {
    case categoryName, duplicateCategory, categoryTree, categoryKind, missingCategory
    case transactionNote, amount, currency, date, rate, conversion, preferences, placement, staleReview, currencyReview

    public var errorDescription: String? {
        switch self {
        case .categoryName: "Enter a category name of up to 128 characters."
        case .duplicateCategory: "A category with that name already exists for this transaction type."
        case .categoryTree: "Choose a category outside this branch. The category tree can have up to five levels."
        case .categoryKind: "The category must have the same type."
        case .missingCategory: "Choose an existing category."
        case .transactionNote: "Enter a description of up to 128 characters."
        case .amount: "Enter a positive amount with the currency’s supported precision."
        case .currency: "Choose a supported currency."
        case .date: "Enter a valid date in YYYY-MM-DD format."
        case .rate: "Enter a positive exchange rate with up to 18 decimal places."
        case .conversion: "The converted amount exceeds the supported precision."
        case .preferences: "Choose supported language, theme, and date format options."
        case .placement: "The selected position is no longer available."
        case .staleReview: "The budget changed. Review the currency change again."
        case .currencyReview: "Review every manually set rate and confirm any missing rates."
        }
    }
}

public struct BudgetLedger: Codable, Equatable, Sendable {
    public private(set) var categories: [BudgetCategory] = []
    public private(set) var transactions: [BudgetTransaction] = []
    public private(set) var preferences = BudgetPreferences()
    private(set) var observations: [BudgetRateObservation] = []

    public init() {}

    init(categories: [BudgetCategory], transactions: [BudgetTransaction], preferences: BudgetPreferences,
         observations: [BudgetRateObservation]) {
        self.categories = categories
        self.transactions = transactions
        self.preferences = preferences
        self.observations = observations
    }

    public static let supportedCurrencies = currencyScales.keys.sorted()

    public static func currencyPrecision(_ code: String) -> Int? { currencyScales[code] }

    public func orderedTransactions(_ rows: [BudgetTransaction]? = nil) -> [BudgetTransaction] {
        let selected = rows ?? transactions
        let sort = preferences.recordSort ?? .date
        let ascending = preferences.recordAscending ?? false
        let positions = Dictionary(uniqueKeysWithValues: transactions.enumerated().map { ($0.element.id, $0.offset) })
        return selected.sorted { left, right in
            if sort == .date {
                if left.date != right.date { return ascending ? left.date < right.date : left.date > right.date }
                return positions[left.id, default: 0] < positions[right.id, default: 0]
            }
            let leftTime = (sort == .created ? left.createdAt : left.updatedAt) ?? .distantPast
            let rightTime = (sort == .created ? right.createdAt : right.updatedAt) ?? .distantPast
            if leftTime != rightTime { return ascending ? leftTime < rightTime : leftTime > rightTime }
            return Self.breakTie(left.id, left.remoteID, right.id, right.remoteID, ascending: ascending)
        }
    }

    public func orderedCategories(kind: TransactionKind, parentID: UUID?) -> [BudgetCategory] {
        orderedCategorySiblings(categories.filter { $0.kind == kind && $0.parentID == parentID })
    }

    public func orderedCategorySiblings(_ rows: [BudgetCategory]) -> [BudgetCategory] {
        let sort = preferences.categorySort ?? .manual
        let ascending = preferences.categoryAscending ?? true
        if sort == .manual { return ascending ? rows : Array(rows.reversed()) }
        return rows.sorted { left, right in
            if sort == .name {
                let comparison = left.name.localizedCaseInsensitiveCompare(right.name)
                if comparison != .orderedSame { return comparison == (ascending ? .orderedAscending : .orderedDescending) }
            } else {
                let leftTime = (sort == .created ? left.createdAt : left.updatedAt) ?? .distantPast
                let rightTime = (sort == .created ? right.createdAt : right.updatedAt) ?? .distantPast
                if leftTime != rightTime { return ascending ? leftTime < rightTime : leftTime > rightTime }
            }
            return Self.breakTie(left.id, left.remoteID, right.id, right.remoteID, ascending: ascending)
        }
    }

    private static func breakTie(_ left: UUID, _ leftRemote: Int64?, _ right: UUID, _ rightRemote: Int64?,
                                 ascending: Bool) -> Bool {
        let earlier: Bool
        switch (leftRemote, rightRemote) {
        case let (.some(a), .some(b)): earlier = a < b
        case (.some, .none): earlier = true
        case (.none, .some): earlier = false
        case (.none, .none): earlier = left.uuidString < right.uuidString
        }
        return left != right && (ascending ? earlier : !earlier)
    }

    public mutating func moveTransaction(id: UUID, to date: String, placement: BudgetPlacement) throws {
        guard Self.calendarDay(date) != nil else { throw BudgetLedgerError.date }
        guard var row = transactions.first(where: { $0.id == id }) else { throw BudgetLedgerError.placement }
        let destination = transactions.filter { $0.date == date }
        try Self.checkPlacement(placement, for: id, siblings: destination.map(\.id))
        let reordered = Self.placed(id, in: destination.map(\.id), at: placement)
        if row.date == date && reordered == destination.map(\.id) { return }
        if row.date != date {
            row.date = date
            row.updatedAt = .now
        }
        transactions.removeAll { $0.id == id }
        let index = placement.anchor.flatMap { anchor in transactions.firstIndex { $0.id == anchor } }
        transactions.insert(row, at: index.map { Self.insertionIndex($0, for: placement) } ?? transactions.endIndex)
    }

    public mutating func moveCategory(id: UUID, under parent: UUID?, placement: BudgetPlacement) throws {
        guard var row = categories.first(where: { $0.id == id }) else { throw BudgetLedgerError.missingCategory }
        let siblings = categories.filter { $0.parentID == parent && $0.kind == row.kind }.map(\.id)
        try Self.checkPlacement(placement, for: id, siblings: siblings)
        let reordered = Self.placed(id, in: siblings, at: placement)
        if row.parentID == parent && reordered == siblings { return }
        if row.parentID != parent {
            row.parentID = parent
            try saveCategory(row)
            row = categories.first { $0.id == id } ?? row
        }
        categories.removeAll { $0.id == id }
        let index = placement.anchor.flatMap { anchor in categories.firstIndex { $0.id == anchor } }
        categories.insert(row, at: index.map { Self.insertionIndex($0, for: placement) } ?? categories.endIndex)
    }

    private static func checkPlacement(_ placement: BudgetPlacement, for id: UUID, siblings: [UUID]) throws {
        if let anchor = placement.anchor, anchor == id || !siblings.contains(anchor) { throw BudgetLedgerError.placement }
    }

    static func placed(_ id: UUID, in items: [UUID], at placement: BudgetPlacement) -> [UUID] {
        var result = items.filter { $0 != id }
        let index = placement.anchor.flatMap { result.firstIndex(of: $0) }
        result.insert(id, at: index.map { insertionIndex($0, for: placement) } ?? result.endIndex)
        return result
    }

    private static func insertionIndex(_ index: Int, for placement: BudgetPlacement) -> Int {
        if case .after = placement { return index + 1 }
        return index
    }

    public mutating func saveCategory(_ category: BudgetCategory) throws {
        var category = category
        category.name = category.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !category.name.isEmpty, category.name.unicodeScalars.count <= 128 else { throw BudgetLedgerError.categoryName }
        let previous = categories.firstIndex(where: { $0.id == category.id })
        if let previous, categories[previous].kind != category.kind { throw BudgetLedgerError.categoryKind }
        guard !categories.contains(where: {
            $0.id != category.id && $0.kind == category.kind && $0.name.lowercased() == category.name.lowercased()
        }) else { throw BudgetLedgerError.duplicateCategory }
        var seen: Set<UUID> = [category.id]
        var current = category.parentID
        var levels = 1
        while let id = current {
            guard seen.insert(id).inserted else { throw BudgetLedgerError.categoryTree }
            guard let parent = categories.first(where: { $0.id == id }) else { throw BudgetLedgerError.missingCategory }
            guard parent.kind == category.kind else { throw BudgetLedgerError.categoryKind }
            current = parent.parentID
            levels += 1
        }
        guard levels + descendantDepth(of: category.id) <= 5 else { throw BudgetLedgerError.categoryTree }
        if let previous {
            let prior = categories[previous]
            guard prior.name != category.name || prior.parentID != category.parentID else { return }
            category.createdAt = prior.createdAt
            category.updatedAt = .now
            category.remoteID = prior.remoteID
            categories[previous] = category
            if prior.parentID != category.parentID {
                categories.remove(at: previous)
                categories.append(category)
            }
        } else {
            category.createdAt = category.createdAt ?? .now
            category.updatedAt = category.updatedAt ?? category.createdAt
            categories.append(category)
        }
    }

    public func categoryBranch(id: UUID) -> Set<UUID> {
        var ids: Set<UUID> = [id]
        let children = Dictionary(grouping: categories, by: \.parentID)
        var pending = [id]
        while let current = pending.popLast() {
            for child in children[current] ?? [] where ids.insert(child.id).inserted {
                pending.append(child.id)
            }
        }
        return ids
    }

    public mutating func deleteCategory(id: UUID) {
        let ids = categoryBranch(id: id)
        categories.removeAll { ids.contains($0.id) }
        transactions.removeAll { ids.contains($0.categoryID) }
    }

    public mutating func saveTransaction(_ transaction: BudgetTransaction, importedRate: BudgetRateObservation? = nil,
                                         importedRateIsManual: Bool = false, importedRateIsProvisional: Bool = false,
                                         importedRateSource: String? = nil) throws {
        var transaction = transaction
        guard let category = categories.first(where: { $0.id == transaction.categoryID }) else { throw BudgetLedgerError.missingCategory }
        let previous = transactions.firstIndex(where: { $0.id == transaction.id })
        let prior = previous.map { transactions[$0] }
        guard category.kind == transaction.kind, prior == nil || prior?.kind == transaction.kind else {
            throw BudgetLedgerError.categoryKind
        }
        transaction.currency = transaction.currency.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard let scale = Self.currencyPrecision(transaction.currency) else { throw BudgetLedgerError.currency }
        guard let amount = BudgetDecimal.normalize(transaction.amount, maxScale: scale, fixedScale: true) else { throw BudgetLedgerError.amount }
        guard Self.calendarDay(transaction.date) != nil else { throw BudgetLedgerError.date }
        transaction.note = transaction.note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard transaction.note.unicodeScalars.count <= 128 else { throw BudgetLedgerError.transactionNote }

        transaction.amount = amount
        transaction.portableIdentity = transaction.portableIdentity ?? prior?.portableIdentity
        let sameCurrency = prior.flatMap { previous in
            previous.currency == transaction.currency ? previous : nil
        }
        let rate = try conversionRate(for: transaction, previous: sameCurrency)
        let explicitlyManual = transaction.rateTarget == nil && !(transaction.rate?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let target = preferences.mainCurrency
        let priorRate = sameCurrency?.savedRate(to: target)
        let provisional = explicitlyManual ? false : priorRate != nil ? sameCurrency?.isProvisionalRate(to: target) :
            rate.map { $0.date != transaction.date && $0.requestedDate != transaction.date }
        let source = explicitlyManual ? "manual" : priorRate == nil && rate != nil ?
            (provisional == true ? "cached" : "frankfurter") : nil
        transaction.setRate(rate, retaining: sameCurrency, manual: explicitlyManual ? true : nil,
                            provisional: provisional, provenance: source)
        if let importedRate, !explicitlyManual {
            guard importedRate.source == transaction.currency,
                  Self.calendarDay(importedRate.date) != nil,
                  let normalized = BudgetDecimal.normalize(importedRate.rate, maxScale: 18, fixedScale: false),
                  BudgetDecimal.convert(amount, source: transaction.currency, target: importedRate.target, rate: normalized) != nil
            else { throw BudgetLedgerError.rate }
            let observation = BudgetRateObservation(source: importedRate.source, target: importedRate.target,
                                                    date: importedRate.date, rate: normalized)
            transaction.setRate(observation, retaining: transaction, manual: importedRateIsManual,
                                provisional: !importedRateIsManual && importedRateIsProvisional,
                                provenance: importedRateIsManual ? "manual" : importedRateSource ?? "imported")
        }
        if let previous, let prior {
            transaction.createdAt = prior.createdAt
            transaction.updatedAt = prior.updatedAt
            transaction.remoteID = prior.remoteID
            guard transaction != prior else { return }
            transaction.updatedAt = .now
            if prior.date != transaction.date {
                transactions.remove(at: previous)
                transactions.append(transaction)
            } else {
                transactions[previous] = transaction
            }
        } else {
            transaction.createdAt = transaction.createdAt ?? .now
            transaction.updatedAt = transaction.updatedAt ?? transaction.createdAt
            transactions.append(transaction)
        }
    }

    public mutating func deleteTransaction(id: UUID) { transactions.removeAll { $0.id == id } }

    public mutating func updatePreferences(_ preferences: BudgetPreferences) throws {
        var preferences = preferences
        preferences.mainCurrency = preferences.mainCurrency.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard Self.currencyPrecision(preferences.mainCurrency) != nil else { throw BudgetLedgerError.currency }
        guard ["system", "light", "dark"].contains(preferences.theme), ["en", "ru"].contains(preferences.language),
              ["DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"].contains(preferences.dateFormat),
              preferences.recordSort.map(BudgetSort.records.contains) ?? true,
              preferences.categorySort.map(BudgetSort.categories.contains) ?? true else {
            throw BudgetLedgerError.preferences
        }
        self.preferences = preferences
    }

    public func reviewMainCurrency(_ target: String, manualRates: [UUID: String] = [:]) throws -> BudgetCurrencyReview {
        let source = preferences.mainCurrency
        guard Self.currencyPrecision(target) != nil && source != target else { throw BudgetLedgerError.currency }
        let rows = try orderedTransactions().map { row -> BudgetCurrencyReview.Row in
            let entry = manualRates[row.id]?.trimmingCharacters(in: .whitespacesAndNewlines)
            let saved = row.savedRate(to: target)
            let observation: BudgetRateObservation?
            let rateDay = row.savedRate(to: source)?.date ?? row.date
            if row.currency == target {
                observation = nil
            } else if let entry, !entry.isEmpty {
                guard let rate = BudgetDecimal.normalize(entry, maxScale: 18, fixedScale: false) else { throw BudgetLedgerError.rate }
                observation = BudgetRateObservation(source: row.currency, target: target, date: rateDay, rate: rate)
            } else {
                observation = saved ?? closestRate(source: row.currency, target: target, date: rateDay)
            }
            let converted = row.currency == target ? Decimal(string: row.amount, locale: BudgetDecimal.locale) :
                observation.flatMap { BudgetDecimal.convert(row.amount, source: row.currency, target: target, rate: $0.rate) }
            if observation != nil && converted == nil { throw BudgetLedgerError.conversion }
            let manual = row.currency != target && (entry.map { !$0.isEmpty } ?? (saved != nil && row.isManualRate(to: target)))
            return BudgetCurrencyReview.Row(id: row.id, date: row.date, source: row.currency, originalAmount: row.amount,
                                            note: row.note, rate: observation, amount: converted,
                                            requiresApproval: row.currency != target && row.isManualRate(to: source),
                                            manual: manual, provisional: !manual && observation != nil &&
                                                (saved != nil ? row.isProvisionalRate(to: target) : observation?.date != rateDay && observation?.requestedDate != rateDay))
        }
        return BudgetCurrencyReview(target: target, rows: rows, source: source, input: manualRates, originals: transactions)
    }

    public mutating func applyMainCurrency(_ review: BudgetCurrencyReview, approved: Set<UUID>, allowMissing: Bool) throws {
        guard review.source == preferences.mainCurrency, review.originals == transactions,
              try reviewMainCurrency(review.target, manualRates: review.input) == review else { throw BudgetLedgerError.staleReview }
        guard review.rows.allSatisfy({ !$0.requiresApproval || approved.contains($0.id) }),
              review.missing == 0 || allowMissing else { throw BudgetLedgerError.currencyReview }
        let byID = Dictionary(uniqueKeysWithValues: review.rows.map { ($0.id, $0) })
        for index in transactions.indices {
            let previous = transactions[index]
            guard let row = byID[previous.id], let rate = row.rate else { continue }
            let source = row.manual ? "manual" : previous.conversionSource(to: review.target) ?? (row.provisional ? "cached" : "frankfurter")
            transactions[index].setRate(rate, retaining: previous, manual: row.manual, provisional: row.provisional, provenance: source)
        }
        preferences.mainCurrency = review.target
    }

    public mutating func cacheRate(_ observation: BudgetRateObservation) throws {
        let source = observation.source.uppercased()
        let target = observation.target.uppercased()
        guard source != target, Self.currencyPrecision(source) != nil, Self.currencyPrecision(target) != nil else {
            throw BudgetLedgerError.currency
        }
        guard Self.calendarDay(observation.date) != nil else { throw BudgetLedgerError.date }
        guard let rate = BudgetDecimal.normalize(observation.rate, maxScale: 18, fixedScale: false) else { throw BudgetLedgerError.rate }
        observations.removeAll {
            $0.source == source && $0.target == target && $0.date == observation.date &&
                $0.requestedDate == observation.requestedDate
        }
        observations.append(BudgetRateObservation(source: source, target: target, date: observation.date, rate: rate,
                                                  requestedDate: observation.requestedDate))
        if target == preferences.mainCurrency {
            for index in transactions.indices {
                let row = transactions[index]
                guard row.currency == source,
                      row.savedRate(to: target) == nil || row.isProvisionalRate(to: target),
                      let selected = closestRate(source: source, target: target, date: row.date),
                      BudgetDecimal.convert(row.amount, source: source, target: target, rate: selected.rate) != nil else { continue }
                let provisional = selected.date != row.date && selected.requestedDate != row.date
                transactions[index].setRate(selected, retaining: row, manual: false, provisional: provisional,
                                            provenance: provisional ? "cached" : "frankfurter")
            }
        }
    }

    public func report(from: String? = nil, through: String? = nil) -> BudgetReport {
        let target = preferences.mainCurrency
        var totals = BudgetTotals()
        var originals: [String: BudgetTotals] = [:]
        var categories: [UUID: BudgetTotals] = [:]
        var days: [String: BudgetTotals] = [:]
        var missing = 0
        var provisional = 0
        for row in transactions where (from.map { row.date >= $0 } ?? true) && (through.map { row.date <= $0 } ?? true) {
            guard let amount = Decimal(string: row.amount, locale: BudgetDecimal.locale) else { continue }
            originals[row.currency, default: BudgetTotals()].add(amount, kind: row.kind)
            let converted: Decimal
            if row.currency == target {
                converted = amount
            } else {
                let rate = row.savedRate(to: target)
                guard let selected = rate ?? closestRate(source: row.currency, target: target, date: row.date),
                      let result = BudgetDecimal.convert(row.amount, source: row.currency, target: target, rate: selected.rate) else {
                    missing += 1
                    continue
                }
                if rate == nil ? (selected.date != row.date && selected.requestedDate != row.date) : row.isProvisionalRate(to: target) {
                    provisional += 1
                }
                converted = result
            }
            totals.add(converted, kind: row.kind)
            categories[row.categoryID, default: BudgetTotals()].add(converted, kind: row.kind)
            days[row.date, default: BudgetTotals()].add(converted, kind: row.kind)
        }
        return BudgetReport(currency: target, totals: totals, originals: originals, missingCount: missing,
                            provisionalCount: provisional, categoryTotals: categories, dailyTotals: days)
    }

    public func convertedAmount(for row: BudgetTransaction) -> Decimal? {
        let target = preferences.mainCurrency
        if row.currency == target { return Decimal(string: row.amount, locale: BudgetDecimal.locale) }
        guard let rate = row.savedRate(to: target) ?? closestRate(source: row.currency, target: target, date: row.date) else { return nil }
        return BudgetDecimal.convert(row.amount, source: row.currency, target: target, rate: rate.rate)
    }

    private func descendantDepth(of id: UUID) -> Int {
        let children = Dictionary(grouping: categories, by: \.parentID)
        var seen: Set<UUID> = [id]
        var pending = [(id, 0)]
        var deepest = 0
        while let (id, depth) = pending.popLast() {
            deepest = max(deepest, depth)
            for child in children[id] ?? [] where seen.insert(child.id).inserted {
                pending.append((child.id, depth + 1))
            }
        }
        return deepest
    }

    private func conversionRate(for transaction: BudgetTransaction, previous: BudgetTransaction?) throws -> BudgetRateObservation? {
        let target = preferences.mainCurrency
        let provided = transaction.rate?.trimmingCharacters(in: .whitespacesAndNewlines)
        let selected: BudgetRateObservation?
        if let provided, !provided.isEmpty, transaction.rateTarget == nil {
            guard let rate = BudgetDecimal.normalize(provided, maxScale: 18, fixedScale: false),
                  transaction.currency != target || rate == "1" else { throw BudgetLedgerError.rate }
            selected = BudgetRateObservation(source: transaction.currency, target: target, date: transaction.date, rate: rate)
        } else if let rate = previous?.savedRate(to: target) {
            selected = rate
        } else if transaction.currency == target {
            return nil
        } else {
            selected = closestRate(source: transaction.currency, target: target, date: transaction.date)
        }
        if let selected, BudgetDecimal.convert(transaction.amount, source: transaction.currency, target: target, rate: selected.rate) == nil {
            throw BudgetLedgerError.conversion
        }
        return selected
    }

    func closestRate(source: String, target: String, date: String) -> BudgetRateObservation? {
        guard let day = Self.calendarDay(date) else { return nil }
        var closest: BudgetRateObservation?
        var closestDistance = Int.max
        for observation in observations where observation.source == source && observation.target == target {
            if observation.requestedDate == date { return observation }
            guard let observedDay = Self.calendarDay(observation.date) else { continue }
            let distance = abs(observedDay - day)
            if distance < closestDistance || distance == closestDistance && observation.date < (closest?.date ?? date) {
                closestDistance = distance
                closest = observation
            }
        }
        return closest
    }

    static func calendarDay(_ text: String) -> Int? {
        let bytes = Array(text.utf8)
        guard bytes.count == 10, bytes[4] == 45, bytes[7] == 45,
              bytes.enumerated().allSatisfy({ $0.offset == 4 || $0.offset == 7 || (48...57).contains($0.element) }) else { return nil }
        let fields = text.split(separator: "-").compactMap { Int($0) }
        guard fields.count == 3, fields[0] >= 1, (1...12).contains(fields[1]) else { return nil }
        let year = fields[0]
        let month = fields[1]
        let day = fields[2]
        let monthDays = daysInMonths(year: year)
        guard (1...monthDays[month - 1]).contains(day) else { return nil }
        let years = year - 1
        let precedingDays = 365 * years + years / 4 - years / 100 + years / 400
        return precedingDays + monthDays.prefix(month - 1).reduce(0, +) + day
    }

    static func daysInMonths(year: Int) -> [Int] {
        let leap = year.isMultiple(of: 4) && (!year.isMultiple(of: 100) || year.isMultiple(of: 400))
        return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    }

    private static let currencyScales: [String: Int] = {
        // Keep these minor units aligned with backend/internal/money.
        let zero = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF"
        let two = """
        AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF
        CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GYD HKD HNL
        HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP
        MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD
        SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS
        VED VES WST YER ZAR ZMW ZWG
        """
        let three = "BHD IQD JOD KWD LYD OMR TND"
        return Dictionary(uniqueKeysWithValues: [(zero, 0), (two, 2), (three, 3)].flatMap { group, scale in
            group.split(whereSeparator: \.isWhitespace).map { (String($0), scale) }
        })
    }()
}

enum BudgetDecimal {
    static let locale = Locale(identifier: "en_US_POSIX")

    static func normalize(_ value: String, maxScale: Int, fixedScale: Bool) -> String? {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { (48...57).contains($0) } }) else { return nil }
        let integer = parts[0].drop(while: { $0 == "0" })
        var fraction = parts.count == 2 ? parts[1] : ""
        while fraction.last == "0" { fraction = fraction.dropLast() }
        guard fraction.count <= maxScale, !integer.isEmpty || !fraction.isEmpty else { return nil }
        let padding = fixedScale ? maxScale - fraction.count : 0
        let units = (integer + fraction).drop(while: { $0 == "0" })
        guard units.count + padding <= 38 else { return nil }
        let whole = integer.isEmpty ? "0" : String(integer)
        let decimals = fraction + String(repeating: "0", count: padding)
        return decimals.isEmpty ? whole : whole + "." + decimals
    }

    static func convert(_ amount: String, source: String, target: String, rate: String) -> Decimal? {
        guard let sourceScale = BudgetLedger.currencyPrecision(source), let targetScale = BudgetLedger.currencyPrecision(target) else { return nil }
        // Multiply digit arrays before rounding to the target scale. The exact product can exceed Decimal's mantissa.
        let units = digits(amount)
        let multiplier = digits(rate)
        var product = Array(repeating: 0, count: units.count + multiplier.count)
        for (i, a) in units.enumerated() {
            for (j, b) in multiplier.enumerated() { product[i + j] += a * b }
        }
        for i in 0..<(product.count - 1) {
            product[i + 1] += product[i] / 10
            product[i] %= 10
        }
        let rateScale = rate.split(separator: ".", maxSplits: 1).dropFirst().first?.count ?? 0
        let discarded = sourceScale + rateScale - targetScale
        if discarded > 0 {
            if product.count <= discarded { product.append(contentsOf: repeatElement(0, count: discarded + 1 - product.count)) }
            let half = product[discarded - 1]
            let roundUp = half > 5 || half == 5 && (product.prefix(discarded - 1).contains { $0 != 0 } || !product[discarded].isMultiple(of: 2))
            product.removeFirst(discarded)
            if roundUp {
                var i = 0
                while i < product.count && product[i] == 9 { product[i] = 0; i += 1 }
                if i == product.count { product.append(1) }
                else { product[i] += 1 }
            }
        } else if discarded < 0 {
            product.insert(contentsOf: repeatElement(0, count: -discarded), at: 0)
        }
        while product.count > 1 && product.last == 0 { product.removeLast() }
        guard product.count <= 38, let units = Decimal(string: product.reversed().map(String.init).joined(), locale: locale) else { return nil }
        return units / Decimal(sign: .plus, exponent: targetScale, significand: 1)
    }

    private static func digits(_ text: String) -> [Int] {
        text.utf8.reversed().filter { (48...57).contains($0) }.map { Int($0 - 48) }
    }
}
