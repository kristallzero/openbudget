import CryptoKit
import Foundation
import Testing
@testable import OpenBudgetCore

struct BudgetFilesTests {
    @Test(arguments: BudgetFileFormat.allCases)
    func roundTripPreservesTextAndExactForeignAmounts(_ format: BudgetFileFormat) throws {
        var original = BudgetLedger()
        let parent = BudgetCategory(name: "Еда, поездки", kind: .expense)
        let child = BudgetCategory(name: "Cafés and drinks", kind: .expense, parentID: parent.id)
        try original.saveCategory(parent)
        try original.saveCategory(child)
        let identity = BudgetPortableIdentity(source: "web-installation", account: "9007199254740993",
                                              id: "9007199254740995")
        let note = "=2+2 \\path\r\nКофе"
        try original.saveTransaction(BudgetTransaction(categoryID: child.id, kind: .expense,
            amount: "12.345", currency: "KWD", date: "2024-02-29", note: note,
            rate: "1.123456789012345678", portableIdentity: identity))

        let file = try BudgetFiles.export(original, format: format)
        if format != .xlsx {
            #expect(String(decoding: file, as: UTF8.self).contains("'=2+2"))
        }
        // The server converts quoted LF to CRLF independently of the portable \\r escape.
        let serverStyle = format == .xlsx ? file : Data(String(decoding: file, as: UTF8.self)
            .replacingOccurrences(of: "\\r\nКофе", with: "\\r\r\nКофе").utf8)
        let sheet = try #require(BudgetFiles.inspect(serverStyle, format: format).first)
        var target = BudgetLedger()
        let preview = try BudgetFiles.preview(sheet, ledger: target)
        #expect(preview.issues.isEmpty)
        let item = try #require(preview.items.first)
        #expect(item.categoryPath == [parent.name, child.name])
        #expect(item.amount == "12.345")
        #expect(item.description == note)
        #expect(item.conversion?.rate == "1.123456789012345678")
        #expect(try BudgetFiles.apply(preview, to: &target, includeDuplicates: [], allowPartial: false) == 1)

        let saved = try #require(target.transactions.first)
        #expect(saved.portableIdentity == identity)
        #expect(saved.note == note)
        #expect(saved.isManualRate(to: "USD"))
        #expect(target.report().expense == original.report().expense)
        let second = try BudgetFiles.preview(sheet, ledger: target)
        #expect(second.items.map(\.match) == [.alreadyImported])
    }

    @Test
    func mappedRowsRequirePartialAndDuplicateReview() throws {
        let file = Data("""
            Kind\tPath\tPrice\tMoney\tDay\tDetails
            expense\tMarket → Produce\t1.50\tUSD\t2024-02-29\tHello
            expense\tMarket → Produce\tnope\tUSD\t2024-02-29\tRejected
            expense\tMarket → Produce\t1.50\tUSD\t2024-02-29\tHello
            """.utf8)
        let sheet = try #require(BudgetFiles.inspect(file, format: .tsv).first)
        var ledger = BudgetLedger()
        #expect(throws: BudgetFileError.missingMapping) { try BudgetFiles.preview(sheet, ledger: ledger) }
        let mapping: [BudgetImportField: String] = [
            .type: "Kind", .category: "Path", .amount: "Price", .currency: "Money", .date: "Day", .description: "Details",
        ]
        let preview = try BudgetFiles.preview(sheet, ledger: ledger, mapping: mapping)
        #expect(preview.issues.map(\.row) == [3])
        #expect(preview.items.map(\.match) == [.new, .possibleDuplicate])
        #expect(throws: BudgetFileError.partialApprovalRequired) {
            try BudgetFiles.apply(preview, to: &ledger, includeDuplicates: [4], allowPartial: false)
        }
        #expect(ledger.categories.isEmpty)
        #expect(try BudgetFiles.apply(preview, to: &ledger, includeDuplicates: [4], allowPartial: true) == 2)
        #expect(ledger.categories.count == 2)
        #expect(ledger.report().expense == 3)
        #expect(throws: BudgetFileError.reviewChanged) {
            try BudgetFiles.apply(preview, to: &ledger, includeDuplicates: [4], allowPartial: true)
        }
        let refreshed = try BudgetFiles.preview(sheet, ledger: ledger, mapping: mapping)
        #expect(refreshed.items.map(\.match) == [.alreadyImported, .alreadyImported])
    }

    @Test
    func spreadsheetFormulasAndUnboundedArchiveAreRejected() throws {
        let original = try PortableWorkbook.write([["name", "value"], ["cash", "123"]])
        let files = try WorkbookZIP.read(original)
        var edited = files
        edited["xl/worksheets/sheet1.xml"] = Data("""
            <worksheet><sheetData><row><c t="inlineStr"><is><t>Amount</t></is></c></row>
            <row><c><f>1+1</f><v>2</v></c></row></sheetData></worksheet>
            """.utf8)
        let formula = try WorkbookZIP.write(edited.sorted { $0.key < $1.key }.map { ($0.key, $0.value) })
        #expect(throws: BudgetFileError.workbookFormula) { try PortableWorkbook.read(formula) }

        let bytes = Array(original)
        let directory = try #require((0...(bytes.count - 4)).first { bytes[$0..<($0 + 4)].elementsEqual([0x50, 0x4b, 0x01, 0x02]) })
        var expanded = original
        expanded.replaceSubrange((directory + 24)..<(directory + 28), with: [0xff, 0xff, 0xff, 0x7f])
        #expect(throws: BudgetFileError.tooLarge) { try BudgetFiles.inspect(expanded, format: .xlsx) }
    }

    @Test
    func externalWorkbookSupportsSharedStringsAndExcelDates() throws {
        let original = try PortableWorkbook.write([["unused"]])
        var files = try WorkbookZIP.read(original)
        files["xl/workbook.xml"] = Data("""
            <workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
              <workbookPr date1904="1"/><sheets><sheet name="Test" sheetId="1" r:id="rId1"/></sheets>
            </workbook>
            """.utf8)
        files["xl/sharedStrings.xml"] = Data("""
            <sst><si><r><t>record_</t></r><r><t>type</t></r></si><si><t>category_path</t></si>
            <si><t>amount</t></si><si><t>currency</t></si><si><t>occurred_on</t></si>
            <si><t>income</t></si><si><t>Salary</t></si><si><t>USD</t></si></sst>
            """.utf8)
        files["xl/worksheets/sheet1.xml"] = Data("""
            <worksheet><sheetData>
            <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>
            <c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row>
            <row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2" t="s"><v>6</v></c><c r="C2"><v>10.50</v></c>
            <c r="D2" t="s"><v>7</v></c><c r="E2"><v>1</v></c></row>
            </sheetData></worksheet>
            """.utf8)
        let rebuilt = try WorkbookZIP.write(files.sorted { $0.key < $1.key }.map { ($0.key, $0.value) })
        let sheet = try #require(BudgetFiles.inspect(rebuilt, format: .xlsx).first)
        let reviewed = try BudgetFiles.preview(sheet, ledger: BudgetLedger())
        #expect(reviewed.issues.isEmpty)
        #expect(reviewed.items.first?.date == "1904-01-02")
        #expect(reviewed.items.first?.amount == "10.50")
    }

    @Test
    func filteredExportHonorsDateRangeAndOrder() throws {
        var ledger = BudgetLedger()
        let category = BudgetCategory(name: "Meals", kind: .expense)
        try ledger.saveCategory(category)
        let later = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "5",
                                      currency: "USD", date: "2026-11-21")
        let earlier = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "1",
                                        currency: "USD", date: "2026-11-17")
        let excluded = BudgetTransaction(categoryID: category.id, kind: .expense, amount: "3",
                                         currency: "USD", date: "2026-11-22")
        for item in [excluded, later, earlier] { try ledger.saveTransaction(item) }
        let provenance = BudgetFileSource(source: "ios:installation", account: "guest")
        let contents = try BudgetFiles.export(ledger, format: .csv, ids: [earlier.id, later.id, excluded.id],
                                             dates: "2026-11-16"..."2026-11-21", oldestFirst: true, source: provenance)
        let sheet = try #require(BudgetFiles.inspect(contents, format: .csv).first)
        #expect(try BudgetFiles.preview(sheet, ledger: BudgetLedger()).items.map(\.date) ==
                ["2026-11-17", "2026-11-21"])
        #expect(try BudgetFiles.preview(sheet, ledger: ledger, source: provenance).items.map(\.match) ==
                [.alreadyImported, .alreadyImported])
    }

    @Test
    func draftSurvivesReopenWithoutCrossingWorkspaceBoundaries() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let key = SymmetricKey(size: .bits256)
        let backing = LedgerStore(fileURL: root.appendingPathComponent("guest-ledger"), key: key)
        let savedGuest = BudgetImportDraft(filename: "private-guest.csv", format: .csv,
                                            contents: Data("expense,private category".utf8))
        let savedAccount = BudgetImportDraft(filename: "private-account.tsv", format: .tsv,
                  contents: Data("Private account data".utf8), sheetIndex: 1, mapping: [.type: "Kind"],
                  reviewKey: "review", duplicateRows: [4, 7], allowPartial: true)
        try BudgetImportDraftStore(scope: "guest", store: backing).save(savedGuest)
        let account = BudgetImportDraftStore(scope: "https://test.example#7", store: backing)
        try account.save(savedAccount)
        let files = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        #expect(files.count == 2)
        for file in files {
            let encrypted = try Data(contentsOf: file)
            #expect(encrypted.range(of: Data("private".utf8)) == nil)
            #expect(!file.lastPathComponent.contains("test.example"))
        }
        let reopened = LedgerStore(fileURL: root.appendingPathComponent("guest-ledger"), key: key)
        #expect(try BudgetImportDraftStore(scope: "https://other.example#7", store: reopened).load() == nil)
        #expect(try BudgetImportDraftStore(scope: "https://test.example#8", store: reopened).load() == nil)
        #expect(try BudgetImportDraftStore(scope: "https://test.example#7", store: reopened).load() == savedAccount)
        #expect(try BudgetImportDraftStore(scope: "guest", store: reopened).load() == savedGuest)
        try account.save(nil)
        #expect(try account.load() == nil)
        #expect(try BudgetImportDraftStore(scope: "guest", store: reopened).load() == savedGuest)
    }
}
