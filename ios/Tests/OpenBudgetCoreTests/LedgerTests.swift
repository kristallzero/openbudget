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

    @Test func manualRateSurvivesAmountAndDateEdits() throws {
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
        #expect(ledger.transactions.single?.rateDate == "2026-11-21")
        #expect(report.provisionalCount == 0)
        #expect(report.expense == Decimal(string: "15.08"))
        #expect(report.originals["EUR"]?.expense == Decimal(string: "10.05"))
        #expect(report.dailyTotals["2026-11-23"]?.expense == report.expense)
        #expect(report.categoryTotals[category.id]?.expense == report.expense)
        #expect(ledger.report(through: "2026-11-22").expense == .zero)

        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: row.date, rate: "4"))
        #expect(ledger.transactions.single?.rateDate == "2026-11-21")
        #expect(ledger.report().expense == Decimal(string: "15.08"))
        #expect(ledger.report().provisionalCount == 0)
    }

    @Test func provisionalRatesResolveToAConfirmedPreviousPublicationAndStayWithTheRecord() throws {
        var ledger = BudgetLedger()
        let category = BudgetCategory(name: "Food", kind: .expense)
        try ledger.saveCategory(category)
        let row = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "10", currency: "EUR", date: "2026-11-22")
        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: "2026-11-20", rate: "1"))
        try ledger.saveTransaction(row)
        #expect(ledger.report().provisionalCount == 1)
        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: "2026-11-21", rate: "2",
                                                  requestedDate: "2026-11-22"))
        #expect(ledger.transactions.single?.rateDate == "2026-11-21")
        #expect(ledger.transactions.single?.conversionSource(to: "USD") == "frankfurter")
        #expect(ledger.report().provisionalCount == 0)
        try ledger.moveTransaction(id: row.id, to: "2026-11-24", placement: .end)
        try ledger.cacheRate(BudgetRateObservation(source: "EUR", target: "USD", date: "2026-11-24", rate: "3"))
        #expect(ledger.report().expense == Decimal(20))
        #expect(ledger.report(from: "2026-11-24", through: "2026-11-24").expense == Decimal(20))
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
        #expect(ledger.transactions.single?.savedRate(to: "USD")?.date == "2026-11-21")
        #expect(ledger.transactions.single?.savedRate(to: "JPY")?.date == "2026-11-21")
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
        #expect(ledger.categories.map(\.id) == [stillPresent.id])
        #expect(ledger.transactions.isEmpty)
    }

    @Test func manualPlacementSurvivesRoundTripAndRejectsWrongAnchors() throws {
        var ledger = BudgetLedger()
        let parent = BudgetCategory(name: "Home", kind: .expense)
        let first = BudgetCategory(name: "Transport", kind: .expense)
        let second = BudgetCategory(name: "Food", kind: .expense)
        for row in [parent, first, second] { try ledger.saveCategory(row) }
        let a = BudgetTransaction(categoryID: first.id, kind: .expense, amount: "10", currency: "USD", date: "2026-11-22",
                                  createdAt: Date(timeIntervalSince1970: 2))
        let b = BudgetTransaction(categoryID: first.id, kind: .expense, amount: "15", currency: "USD", date: "2026-11-22",
                                  createdAt: Date(timeIntervalSince1970: 1))
        let c = BudgetTransaction(categoryID: second.id, kind: .expense, amount: "5", currency: "USD", date: "2026-11-21")
        for row in [a, b, c] { try ledger.saveTransaction(row) }
        #expect(throws: BudgetLedgerError.placement) { try ledger.moveTransaction(id: a.id, to: a.date, placement: .before(c.id)) }
        let before = ledger.transactions.first { $0.id == a.id }?.updatedAt
        try ledger.moveTransaction(id: a.id, to: a.date, placement: .after(b.id))
        #expect(ledger.transactions.first { $0.id == a.id }?.updatedAt == before)
        try ledger.moveCategory(id: second.id, under: parent.id, placement: .end)
        #expect(throws: BudgetLedgerError.placement) { try ledger.moveCategory(id: first.id, under: nil, placement: .before(second.id)) }
        try ledger.moveCategory(id: first.id, under: parent.id, placement: .before(second.id))
        ledger = try JSONDecoder().decode(BudgetLedger.self, from: JSONEncoder().encode(ledger))
        #expect(ledger.orderedTransactions().map(\.id) == [b.id, a.id, c.id])
        #expect(ledger.orderedCategories(kind: .expense, parentID: parent.id).map(\.id) == [first.id, second.id])
        var preferences = ledger.preferences
        preferences.recordSort = .created
        preferences.recordAscending = true
        try ledger.updatePreferences(preferences)
        #expect(ledger.orderedTransactions([a, b]).map(\.id) == [b.id, a.id])
    }

    @Test func currencyReviewNeedsExplicitApprovalAndRejectsAChangedLedger() throws {
        var ledger = BudgetLedger()
        let category = BudgetCategory(name: "Food", kind: .expense)
        try ledger.saveCategory(category)
        let eur = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "10", currency: "EUR",
                                    date: "2026-11-22", rate: "1.4")
        let cad = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "10", currency: "CAD", date: "2026-11-22")
        try ledger.saveTransaction(eur)
        try ledger.saveTransaction(cad)
        let review = try ledger.reviewMainCurrency("JPY", manualRates: [eur.id: "150"])
        #expect(review.rows.first { $0.id == eur.id }?.requiresApproval == true)
        #expect(review.missing == 1)
        #expect(throws: BudgetLedgerError.currencyReview) { try ledger.applyMainCurrency(review, approved: [], allowMissing: true) }
        #expect(throws: BudgetLedgerError.currencyReview) { try ledger.applyMainCurrency(review, approved: [eur.id], allowMissing: false) }
        var changed = eur
        changed.note = "Updated from another device"
        var changedLedger = ledger
        try changedLedger.saveTransaction(changed)
        #expect(throws: BudgetLedgerError.staleReview) { try changedLedger.applyMainCurrency(review, approved: [eur.id], allowMissing: true) }
        try ledger.applyMainCurrency(review, approved: [eur.id], allowMissing: true)
        #expect(ledger.report().expense == Decimal(1500))
        #expect(ledger.report().missingCount == 1)
    }
}

private extension Array {
    var single: Element? { count == 1 ? first : nil }
}
