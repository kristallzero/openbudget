import Foundation

public struct BudgetReportPeriod: Codable, Equatable, Sendable {
    public enum Mode: String, Codable, CaseIterable, Sendable { case month, year, custom, all }

    public var mode: Mode
    public var year: Int
    public var month: Int
    public var from: String
    public var through: String

    public init(mode: Mode, year: Int, month: Int, from: String, through: String) {
        self.mode = mode
        self.year = year
        self.month = month
        self.from = from
        self.through = through
    }

    public static func current(now: Date = .now, timezone: String? = nil) -> Self {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timezone.flatMap(TimeZone.init(identifier:)) ?? .current
        let parts = calendar.dateComponents([.year, .month, .day], from: now)
        let year = parts.year ?? 1970
        let month = parts.month ?? 1
        return Self(mode: .month, year: year, month: month, from: day(year, month, 1),
                    through: day(year, month, parts.day ?? 1))
    }

    public var bounds: ClosedRange<String>? {
        switch mode {
        case .all: return nil
        case .custom:
            guard BudgetLedger.calendarDay(from) != nil, BudgetLedger.calendarDay(through) != nil, from <= through else { return nil }
            return from...through
        case .year:
            guard (1...9999).contains(year) else { return nil }
            return Self.day(year, 1, 1)...Self.day(year, 12, 31)
        case .month:
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(secondsFromGMT: 0)!
            guard (1...9999).contains(year), (1...12).contains(month),
                  let start = calendar.date(from: DateComponents(year: year, month: month, day: 1)),
                  let days = calendar.range(of: .day, in: .month, for: start) else { return nil }
            return Self.day(year, month, 1)...Self.day(year, month, days.count)
        }
    }

    public var isValid: Bool { mode == .all || bounds != nil }

    private static func day(_ year: Int, _ month: Int, _ day: Int) -> String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }
}

public struct BudgetCategoryAmount: Identifiable, Sendable {
    public struct ID: Hashable, Sendable {
        public let categoryID: UUID
        public let includesDescendants: Bool
    }

    public let id: ID
    public let category: BudgetCategory
    public let amount: Decimal
}

public struct BudgetCategoryBreakdown: Sendable {
    public let total: Decimal
    public let items: [BudgetCategoryAmount]
    public let hasPrecisionLoss: Bool
}

public extension BudgetLedger {
    func categoryBreakdown(
        _ report: BudgetReport, kind: TransactionKind, depth: Int, branch: UUID? = nil
    ) -> BudgetCategoryBreakdown {
        let byID = Dictionary(uniqueKeysWithValues: categories.map { ($0.id, $0) })
        let parents = Set(categories.compactMap(\.parentID))
        let level = min(max(depth, 1), 5)
        var total = BudgetTotals()
        var amounts: [BudgetCategoryAmount.ID: BudgetTotals] = [:]

        for (categoryID, totals) in report.categoryTotals {
            let amount = kind == .income ? totals.income : totals.expense
            guard amount > 0 else { continue }

            var lineage: [UUID] = []
            var current: UUID? = categoryID
            while let id = current, let category = byID[id], lineage.count < 5 {
                lineage.append(id)
                current = category.parentID
            }
            guard current == nil, !lineage.isEmpty else { continue }
            let offset: Int
            if let branch {
                guard let branchIndex = lineage.firstIndex(of: branch) else { continue }
                offset = branchIndex - level
            } else {
                offset = lineage.count - level
            }
            let group = lineage[max(0, offset)]
            let key = BudgetCategoryAmount.ID(categoryID: group, includesDescendants: offset >= 0 && parents.contains(group))
            amounts[key, default: BudgetTotals()].add(amount, kind: kind)
            total.add(amount, kind: kind)
        }

        let items = amounts.compactMap { id, totals -> BudgetCategoryAmount? in
            guard let category = byID[id.categoryID] else { return nil }
            return BudgetCategoryAmount(id: id, category: category, amount: kind == .income ? totals.income : totals.expense)
        }.sorted { left, right in
            if left.amount != right.amount { return left.amount > right.amount }
            return left.category.id.uuidString < right.category.id.uuidString
        }
        return BudgetCategoryBreakdown(total: kind == .income ? total.income : total.expense, items: items,
                                       hasPrecisionLoss: total.hasPrecisionLoss || amounts.values.contains(where: \.hasPrecisionLoss))
    }
}

public enum BudgetReportInterval: String, CaseIterable, Sendable {
    case day, week, fortnight, month, quarter, year

    private static let weekAnchor = BudgetLedger.calendarDay("1970-01-05")

    func bounds(for date: String) -> ClosedRange<String>? {
        guard let ordinal = BudgetLedger.calendarDay(date) else { return nil }
        let fields = date.split(separator: "-").compactMap { Int($0) }
        let (year, month, day) = (fields[0], fields[1], fields[2])
        switch self {
        case .day:
            return date...date
        case .week, .fortnight:
            guard let anchor = Self.weekAnchor else { return nil }
            let size = self == .week ? 7 : 14
            let distance = (ordinal - anchor) % size
            let daysSinceStart = (distance + size) % size
            return Self.shift(year, month, day, by: -daysSinceStart)...Self.shift(year, month, day, by: size - 1 - daysSinceStart)
        case .month, .quarter, .year:
            let width = self == .month ? 1 : self == .quarter ? 3 : 12
            let first = (month - 1) / width * width + 1
            let last = first + width - 1
            return Self.date(year, first, 1)...Self.date(year, last, BudgetLedger.daysInMonths(year: year)[last - 1])
        }
    }

    private static func shift(_ year: Int, _ month: Int, _ day: Int, by days: Int) -> String {
        let length = BudgetLedger.daysInMonths(year: year)[month - 1]
        let shifted = day + days
        if shifted < 1 {
            if month > 1 { return date(year, month - 1, BudgetLedger.daysInMonths(year: year)[month - 2] + shifted) }
            return year == 1 ? date(1, 1, 1) : date(year - 1, 12, 31 + shifted)
        }
        if shifted > length {
            if month < 12 { return date(year, month + 1, shifted - length) }
            return year == 9999 ? date(9999, 12, 31) : date(year + 1, 1, shifted - length)
        }
        return date(year, month, shifted)
    }

    private static func date(_ year: Int, _ month: Int, _ day: Int) -> String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }
}

public struct BudgetReportBucket: Identifiable, Sendable {
    public let dates: ClosedRange<String>
    public let totals: BudgetTotals
    public var id: String { dates.lowerBound }

    public func journalDates(within range: ClosedRange<String>?) -> ClosedRange<String>? {
        guard let range else { return dates }
        guard range.overlaps(dates) else { return nil }
        return max(dates.lowerBound, range.lowerBound)...min(dates.upperBound, range.upperBound)
    }
}

public extension BudgetReport {
    func buckets(groupedBy interval: BudgetReportInterval) -> [BudgetReportBucket] {
        var buckets: [ClosedRange<String>: BudgetTotals] = [:]
        for (date, totals) in dailyTotals {
            if let range = interval.bounds(for: date) {
                buckets[range, default: BudgetTotals()].add(totals)
            }
        }
        return buckets.map { BudgetReportBucket(dates: $0.key, totals: $0.value) }
            .sorted { $0.id < $1.id }
    }
}
