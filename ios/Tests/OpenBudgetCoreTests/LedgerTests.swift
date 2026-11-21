import CryptoKit
import Foundation
import Testing
@testable import OpenBudgetCore

struct LedgerTests {
    @Test func testEncryptedGuestReopensAndEditsForeignAmountWithoutRate() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("ledger")
        let key = SymmetricKey(size: .bits256)
        let store = LedgerStore(fileURL: fileURL, key: key)
        var ledger = try store.load()
        #expect(ledger == BudgetLedger())

        let category = BudgetCategory(name: "Food", kind: .expense)
        try ledger.saveCategory(category)
        var row = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "12,34",
                                    currency: "EUR", date: "2026-11-21", note: "Offline guest fixture")
        try ledger.saveTransaction(row)
        try store.save(ledger)
        let encrypted = try Data(contentsOf: fileURL)
        #expect(encrypted.range(of: Data("Offline guest fixture".utf8)) == nil)
        #expect(throws: (any Error).self) { try LedgerStore(fileURL: fileURL, key: SymmetricKey(size: .bits256)).load() }

        let reopened = LedgerStore(fileURL: fileURL, key: key)
        ledger = try reopened.load()
        #expect(ledger.transactions.single?.amount == "12.34")
        row.amount = "25"
        try ledger.saveTransaction(row)
        try reopened.save(ledger)
        let refreshed = try store.load()
        #expect(refreshed.transactions.single?.amount == "25.00")
        #expect(refreshed.transactions.single?.rate == nil)
        #expect(refreshed.report().missingCount == 1)
        #expect(refreshed.report().expense == .zero)
        #expect(refreshed.report().originals["EUR"]?.expense == Decimal(25))
    }

    @Test func testRatesUseBankersRoundingAndPreserveAnUnchangedDay() throws {
        var ledger = BudgetLedger()
        let category = BudgetCategory(name: "Food", kind: .expense)
        try ledger.saveCategory(category)
        var row = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "10.03",
                                    currency: "EUR", date: "2026-11-21", rate: "1.5")
        try ledger.saveTransaction(row)
        #expect(ledger.report().expense == Decimal(string: "15.04"))

        row.amount = "10.05"
        row.rate = nil
        try ledger.saveTransaction(row)
        #expect(ledger.transactions.single?.rate == "1.5")
        #expect(ledger.report().expense == Decimal(string: "15.08"))

        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: "2026-11-22", rate: "2"))
        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: "2026-11-24", rate: "3"))
        row.date = "2026-11-23"
        try ledger.saveTransaction(row)
        let report = ledger.report(from: "2026-11-23", through: "2026-11-23")
        #expect(ledger.transactions.single?.rateDate == "2026-11-22")
        #expect(report.provisionalCount == 1)
        #expect(report.expense == Decimal(string: "20.10"))
        #expect(report.originals["EUR"]?.expense == Decimal(string: "10.05"))
        #expect(report.dailyTotals["2026-11-23"]?.expense == report.expense)
        #expect(report.categoryTotals[category.id]?.expense == report.expense)
        #expect(ledger.report(through: "2026-11-22").expense == .zero)

        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: row.date, rate: "4"))
        #expect(ledger.transactions.single?.rateDate == row.date)
        #expect(ledger.report().expense == Decimal(string: "40.20"))
        #expect(ledger.report().provisionalCount == 0)
    }

    @Test func testOriginalCurrenciesAndPrecisionValidation() throws {
        var ledger = BudgetLedger()
        let salary = BudgetCategory(name: "Salary", kind: .income)
        try ledger.saveCategory(salary)
        var row = BudgetTransaction(categoryID: salary.id, kind: .income, amount: "100.01", currency: "JPY", date: "2026-11-21")
        #expect(throws: BudgetLedgerError.amount) { try ledger.saveTransaction(row) }
        row.amount = "100.00"
        row.date = "1900-02-29"
        #expect(throws: BudgetLedgerError.date) { try ledger.saveTransaction(row) }
        row.date = "2000-02-29"
        try ledger.saveTransaction(row)
        #expect(ledger.transactions.single?.amount == "100")

        try ledger.updatePreferences(BudgetPreferences(mainCurrency: "JPY", language: "ru", theme: "dark", dateFormat: "YYYY-MM-DD"))
        #expect(ledger.preferences.dateFormat == "YYYY-MM-DD")
        #expect(ledger.report().income == Decimal(100))
        #expect(ledger.report().missingCount == 0)
    }

    @Test func testEditingRetainsRatesWhenReportingCurrencyChanges() throws {
        var ledger = BudgetLedger()
        let category = BudgetCategory(name: "Food", kind: .expense)
        try ledger.saveCategory(category)
        var row = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "10",
                                    currency: "EUR", date: "2026-11-21", rate: "1.25")
        try ledger.saveTransaction(row)

        try ledger.updatePreferences(BudgetPreferences(mainCurrency: "EUR"))
        row.note = "Edited while showing EUR"
        row.rate = nil
        try ledger.saveTransaction(row)
        #expect(ledger.report().expense == Decimal(10))
        #expect(ledger.transactions.single?.savedRate(to: "USD")?.rate == "1.25")

        try ledger.updatePreferences(BudgetPreferences(mainCurrency: "JPY"))
        row.rate = "160"
        try ledger.saveTransaction(row)
        #expect(ledger.report().expense == Decimal(1600))

        ledger = try JSONDecoder().decode(BudgetLedger.self, from: JSONEncoder().encode(ledger))
        try ledger.updatePreferences(BudgetPreferences(mainCurrency: "USD"))
        #expect(ledger.report().expense == Decimal(string: "12.50"))
        #expect(ledger.report().missingCount == 0)

        row.date = "2026-11-22"
        row.rate = nil
        try ledger.saveTransaction(row)
        #expect(ledger.transactions.single?.savedRate(to: "USD") == nil)
        #expect(ledger.transactions.single?.savedRate(to: "JPY") == nil)
    }

    @Test func testBranchMoveRejectsCyclesAndDepthThenDeletesRecordsInBranch() throws {
        var ledger = BudgetLedger()
        let root = BudgetCategory(name: "Food", kind: .expense)
        try ledger.saveCategory(root)
        var parent = root
        for level in 2...5 {
            let child = BudgetCategory(name: "Level \(level)", kind: .expense, parentID: parent.id)
            try ledger.saveCategory(child)
            parent = child
        }
        #expect(throws: BudgetLedgerError.categoryTree) {
            try ledger.saveCategory(BudgetCategory(name: "Too deep", kind: .expense, parentID: parent.id))
        }
        var invalidRoot = root
        invalidRoot.parentID = parent.id
        #expect(throws: BudgetLedgerError.categoryTree) { try ledger.saveCategory(invalidRoot) }
        let stillPresent = BudgetCategory(name: "Salary", kind: .income)
        try ledger.saveCategory(stillPresent)
        try ledger.saveTransaction(BudgetTransaction(categoryID: parent.id, kind: .expense, amount: "1", currency: "USD", date: "2026-11-21"))
        #expect(ledger.categoryBranch(id: root.id).count == 5)
        ledger.deleteCategory(id: root.id)
        #expect(ledger.categories == [stillPresent])
        #expect(ledger.transactions.isEmpty)
    }
}

private extension Array {
    var single: Element? { count == 1 ? first : nil }
}
