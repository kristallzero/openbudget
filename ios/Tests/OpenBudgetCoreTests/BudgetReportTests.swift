import Foundation
import Testing
@testable import OpenBudgetCore

struct BudgetReportTests {
    @Test func reportLevelsPreserveDirectParentAmountsAndExactConversions() throws {
        var ledger = BudgetLedger()
        let parent = BudgetCategory(name: "Food", kind: .expense)
        let child = BudgetCategory(name: "Cooking", kind: .expense, parentID: parent.id)
        let grandchild = BudgetCategory(name: "Groceries", kind: .expense, parentID: child.id)
        let income = BudgetCategory(name: "Salary", kind: .income)
        for category in [parent, child, grandchild, income] {
            try ledger.saveCategory(category)
        }

        try add("5.10", to: parent, date: "2024-02-29", in: &ledger)
        try ledger.saveTransaction(BudgetTransaction(categoryID: child.id, kind: .expense, amount: "2.01", currency: "EUR",
                                                     date: "2024-02-29", rate: "0.5"))
        try add("0.10", to: grandchild, date: "2024-03-01", in: &ledger)
        try add("7.20", to: income, date: "2024-03-01", in: &ledger)
        try add("90", to: parent, date: "2024-03-15", in: &ledger)

        let report = ledger.report(from: "2024-02-29", through: "2024-03-01")
        let root = ledger.categoryBreakdown(report, kind: .expense, depth: 1)
        #expect(root.total == Decimal(string: "6.20"))
        #expect(root.items.map(\.category.id) == [parent.id])
        #expect(root.items.first?.id.includesDescendants == true)

        let second = ledger.categoryBreakdown(report, kind: .expense, depth: 2)
        #expect(second.total == root.total)
        #expect(second.items.map(\.category.id) == [parent.id, child.id])
        #expect(second.items.map(\.id.includesDescendants) == [false, true])
        #expect(second.items.map(\.amount) == [Decimal(string: "5.10"), Decimal(string: "1.10")])

        let branch = ledger.categoryBreakdown(report, kind: .expense, depth: 2, branch: parent.id)
        #expect(branch.total == root.total)
        #expect(branch.items.map(\.category.id) == [parent.id, child.id, grandchild.id])
        #expect(branch.items.map(\.id.includesDescendants) == [false, false, false])
        #expect(branch.items.map(\.amount) == [Decimal(string: "5.10"), Decimal(1), Decimal(string: "0.10")])
        let siblingExcluded = ledger.categoryBreakdown(report, kind: .expense, depth: 1, branch: child.id)
        #expect(siblingExcluded.total == Decimal(string: "1.10"))

        let earnings = ledger.categoryBreakdown(report, kind: .income, depth: 1)
        #expect(earnings.total == Decimal(string: "7.20"))
        #expect(earnings.items.map(\.category.id) == [income.id])
    }

    @Test func activityBucketsCombineExactDailyValuesAndClipJournalDates() throws {
        var ledger = BudgetLedger()
        let expense = BudgetCategory(name: "Food", kind: .expense)
        let income = BudgetCategory(name: "Salary", kind: .income)
        try ledger.saveCategory(expense)
        try ledger.saveCategory(income)
        try add("0.10", to: expense, date: "2024-02-28", in: &ledger)
        try add("0.20", to: income, date: "2024-02-29", in: &ledger)
        try add("0.30", to: expense, date: "2024-03-01", in: &ledger)
        try add("99", to: expense, date: "2024-03-04", in: &ledger)

        let dates = "2024-02-28"..."2024-03-02"
        let report = ledger.report(from: dates.lowerBound, through: dates.upperBound)
        let week = try #require(report.buckets(groupedBy: .week).first)
        #expect(week.dates == "2024-02-26"..."2024-03-03")
        #expect(week.journalDates(within: dates) == dates)
        #expect(week.journalDates(within: "2024-03-04"..."2024-03-05") == nil)
        #expect(week.totals.net == Decimal(string: "-0.20"))
        #expect(week.totals.expense == Decimal(string: "0.40"))

        let months = report.buckets(groupedBy: .month)
        #expect(months.map(\.dates) == ["2024-02-01"..."2024-02-29", "2024-03-01"..."2024-03-31"])
        #expect(months.map { $0.journalDates(within: dates) } == ["2024-02-28"..."2024-02-29", "2024-03-01"..."2024-03-02"])
        #expect(report.buckets(groupedBy: .day).count == 3)
    }

    @Test func intervalBoundariesMatchTheWebCalendar() {
        #expect(BudgetReportInterval.day.bounds(for: "2024-02-29") == "2024-02-29"..."2024-02-29")
        #expect(BudgetReportInterval.fortnight.bounds(for: "1970-01-04") == "1969-12-22"..."1970-01-04")
        #expect(BudgetReportInterval.fortnight.bounds(for: "1970-01-05") == "1970-01-05"..."1970-01-18")
        #expect(BudgetReportInterval.fortnight.bounds(for: "2024-03-03") == "2024-02-19"..."2024-03-03")
        #expect(BudgetReportInterval.quarter.bounds(for: "2024-06-18") == "2024-04-01"..."2024-06-30")
        #expect(BudgetReportInterval.year.bounds(for: "2024-12-31") == "2024-01-01"..."2024-12-31")
        #expect(BudgetReportInterval.month.bounds(for: "2024-04-31") == nil)
    }

    private func add(_ amount: String, to category: BudgetCategory, date: String, in ledger: inout BudgetLedger) throws {
        try ledger.saveTransaction(BudgetTransaction(categoryID: category.id, kind: category.kind, amount: amount,
                                                     currency: "USD", date: date))
    }
}
