import CryptoKit
import Foundation

public struct BudgetPortableIdentity: Codable, Equatable, Hashable, Sendable {
    public let source: String
    public let account: String
    public let id: String

    public init(source: String, account: String, id: String) {
        self.source = source
        self.account = account
        self.id = id
    }
}

public struct BudgetFileSource: Sendable {
    let source: String
    let account: String

    public init(source: String, account: String) {
        self.source = source
        self.account = account
    }

    public static let local = Self(source: "ios", account: "local")
}

public enum BudgetFileFormat: String, CaseIterable, Codable, Identifiable, Sendable {
    case csv, tsv, xlsx

    public var id: String { rawValue }
}

public enum BudgetFileError: LocalizedError, Equatable, Sendable {
    case unsupportedFormat
    case tooLarge
    case invalidText
    case invalidDelimitedCell
    case invalidHeader
    case incompletePortableHeader
    case missingMapping
    case invalidWorkbook
    case workbookFormula
    case tooManyRows
    case tooManyColumns
    case invalidVersion
    case invalidEncoding
    case invalidType
    case invalidCategory
    case invalidCurrency
    case invalidAmount
    case invalidDate
    case invalidDescription
    case invalidIdentity
    case invalidConversion
    case reviewChanged
    case partialApprovalRequired

    public var errorDescription: String? {
        switch self {
        case .unsupportedFormat: "Choose a CSV, TSV, or XLSX file."
        case .tooLarge: "The file exceeds the supported size limit."
        case .invalidText: "The file contains unsupported text."
        case .invalidDelimitedCell: "A quoted cell is malformed."
        case .invalidHeader: "The file needs a header with unique column names."
        case .incompletePortableHeader: "The OpenBudget file header is incomplete."
        case .missingMapping: "Map the required fields to different columns."
        case .invalidWorkbook: "The spreadsheet has an invalid or unsupported structure."
        case .workbookFormula: "Replace spreadsheet formulas with values before importing."
        case .tooManyRows: "The file exceeds the limit of 10,000 transactions per sheet."
        case .tooManyColumns: "The file exceeds the limit of 256 columns."
        case .invalidVersion: "The OpenBudget file version is not supported."
        case .invalidEncoding: "The file uses an unsupported text encoding."
        case .invalidType: "Choose income or expense."
        case .invalidCategory: "Use one to five category names of up to 128 characters each."
        case .invalidCurrency: "Choose a supported currency."
        case .invalidAmount: "Enter a positive amount with the currency’s supported precision."
        case .invalidDate: "Enter a valid date in YYYY-MM-DD format."
        case .invalidDescription: "Use a description of up to 128 characters."
        case .invalidIdentity: "The portable record identity is incomplete or too long."
        case .invalidConversion: "The conversion is invalid or does not match the original amount."
        case .reviewChanged: "The budget changed. Review the import again."
        case .partialApprovalRequired: "Confirm importing valid rows only."
        }
    }
}

public enum BudgetImportField: String, CaseIterable, Codable, Identifiable, Sendable {
    case type = "record_type"
    case category = "category_path"
    case amount
    case currency
    case date = "occurred_on"
    case description

    public var id: String { rawValue }
    public var required: Bool { self != .description }
}

public struct BudgetImportSheet: Identifiable, Sendable {
    public let id: String
    public let name: String
    public let columns: [String]

    let table: [[String]]
    let dateSystem: ExcelDateSystem?
    var isPortable: Bool { columns.contains("schema_version") }
    public var hasPortableHeader: Bool { isPortable }
    public var rowCount: Int { table.count }
}

public struct BudgetImportItem: Identifiable, Equatable, Sendable {
    public enum Match: String, Equatable, Sendable { case new, possibleDuplicate, alreadyImported }

    public let row: Int
    public let kind: TransactionKind
    public let categoryPath: [String]
    public let amount: String
    public let currency: String
    public let date: String
    public let description: String
    let identity: BudgetPortableIdentity
    let conversion: BudgetRateObservation?
    let manualConversion: Bool
    let provisionalConversion: Bool
    let conversionSource: String?
    public fileprivate(set) var match: Match = .new

    public var id: Int { row }
}

public struct BudgetImportIssue: Identifiable, Sendable {
    public let row: Int
    public let reason: BudgetFileError

    public var id: Int { row }
}

public struct BudgetImportPreview: Sendable {
    public let items: [BudgetImportItem]
    public let issues: [BudgetImportIssue]
    let source: BudgetFileSource

    public var reviewKey: String {
        let items = items.map { "\($0.row):\($0.match.rawValue)" }
        let issues = issues.map { "\($0.row):\($0.reason)" }
        let bytes = Data((items + issues).joined(separator: "\n").utf8)
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

public struct BudgetImportDraft: Codable, Equatable, Sendable {
    public let filename: String
    public let format: BudgetFileFormat
    public let contents: Data
    public var sheetIndex: Int
    public var mapping: [BudgetImportField: String]
    public var reviewKey: String?
    public var duplicateRows: Set<Int>
    public var allowPartial: Bool

    public init(filename: String, format: BudgetFileFormat, contents: Data, sheetIndex: Int = 0,
                mapping: [BudgetImportField: String] = [:], reviewKey: String? = nil,
                duplicateRows: Set<Int> = [], allowPartial: Bool = false) {
        self.filename = filename
        self.format = format
        self.contents = contents
        self.sheetIndex = sheetIndex
        self.mapping = mapping
        self.reviewKey = reviewKey
        self.duplicateRows = duplicateRows
        self.allowPartial = allowPartial
    }
}

public struct BudgetImportDraftStore: Sendable {
    private struct Envelope: Codable { let draft: BudgetImportDraft? }
    private let store: LedgerStore

    public init(scope: String) throws {
        self.init(scope: scope, store: try LedgerStore.appStore())
    }

    init(scope: String, store: LedgerStore) {
        let filename = SHA256.hash(data: Data(scope.utf8)).map { String(format: "%02x", $0) }.joined()
        self.store = store.companion("import-draft-" + filename)
    }

    public func load() throws -> BudgetImportDraft? { try store.load(Envelope.self)?.draft }

    public func save(_ draft: BudgetImportDraft?) throws {
        if let draft, draft.contents.count > BudgetFiles.byteLimit { throw BudgetFileError.tooLarge }
        try store.saveValue(Envelope(draft: draft))
    }
}

enum ExcelDateSystem { case standard, beginning1904 }

public enum BudgetFiles {
    public static let byteLimit = 10 * 1024 * 1024
    static let expandedLimit = 64 * 1024 * 1024
    static let rowLimit = 10_000
    static let columnLimit = 256
    private static let schema = "openbudget/1"
    private static let escapedText = "spreadsheet-safe-v1"
    private static let header = [
        "schema_version", "text_encoding", "source", "source_account", "source_id", "record_type",
        "category_path", "amount", "currency", "occurred_on", "description", "conversion",
    ]

    public static func inspect(_ data: Data, format: BudgetFileFormat) throws -> [BudgetImportSheet] {
        guard data.count <= byteLimit else { throw BudgetFileError.tooLarge }
        let fingerprint = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let tables: [WorkbookTable]
        switch format {
        case .csv, .tsv:
            tables = [WorkbookTable(name: format.rawValue.uppercased(),
                                    rows: try parseDelimited(data, separator: format == .csv ? 44 : 9), dateSystem: nil)]
        case .xlsx:
            tables = try PortableWorkbook.read(data)
        }
        let available = tables.enumerated().filter { !$0.element.rows.isEmpty }
        guard !available.isEmpty else { throw BudgetFileError.invalidHeader }
        return try available.map { index, table in
            let columns = table.rows.first?.map(trim) ?? []
            guard !columns.isEmpty, columns.allSatisfy({ !$0.isEmpty }),
                  Set(columns).count == columns.count else { throw BudgetFileError.invalidHeader }
            return BudgetImportSheet(id: "\(fingerprint):\(index)", name: table.name,
                                     columns: columns, table: Array(table.rows.dropFirst()), dateSystem: table.dateSystem)
        }
    }

    public static func preview(
        _ sheet: BudgetImportSheet, ledger: BudgetLedger, mapping: [BudgetImportField: String] = [:],
        source: BudgetFileSource = .local
    ) throws -> BudgetImportPreview {
        let columns = Dictionary(uniqueKeysWithValues: sheet.columns.enumerated().map { ($0.element, $0.offset) })
        var indexes = columns
        if sheet.isPortable {
            guard header.allSatisfy({ columns[$0] != nil }) else { throw BudgetFileError.incompletePortableHeader }
        } else {
            indexes = [:]
            for field in BudgetImportField.allCases {
                indexes[field.rawValue] = columns[mapping[field] ?? field.rawValue]
            }
            guard BudgetImportField.allCases.filter(\.required).allSatisfy({ indexes[$0.rawValue] != nil }),
                  Set(indexes.values).count == indexes.count else { throw BudgetFileError.missingMapping }
        }

        var parsed: [BudgetImportItem] = []
        var issues: [BudgetImportIssue] = []
        for (index, cells) in sheet.table.enumerated() {
            let row = index + 2
            do {
                parsed.append(try item(cells, indexes: indexes, sheet: sheet, row: row))
            } catch let error as BudgetFileError {
                issues.append(BudgetImportIssue(row: row, reason: error))
            }
        }
        var validator = ImportCategories(ledger: ledger)
        var knownIdentities = Set(ledger.transactions.map { portableIdentity(for: $0, source: source) })
        let validated = parsed.filter { item in
            guard !knownIdentities.contains(item.identity) else { return true }
            do {
                try validator.check(path: item.categoryPath, kind: item.kind)
                knownIdentities.insert(item.identity)
                return true
            } catch {
                issues.append(BudgetImportIssue(row: item.row, reason: .invalidCategory))
                return false
            }
        }
        return BudgetImportPreview(items: try classified(validated, ledger: ledger, source: source),
                                   issues: issues.sorted { $0.row < $1.row }, source: source)
    }

    @discardableResult
    public static func apply(
        _ preview: BudgetImportPreview, to ledger: inout BudgetLedger,
        includeDuplicates: Set<Int>, allowPartial: Bool
    ) throws -> Int {
        guard preview.issues.isEmpty || allowPartial else { throw BudgetFileError.partialApprovalRequired }
        let latest = try classified(preview.items, ledger: ledger, source: preview.source)
        guard latest == preview.items else { throw BudgetFileError.reviewChanged }

        var candidate = ledger
        var imported = 0
        var categories = ImportCategories(ledger: ledger)
        for item in latest where item.match == .new || (item.match == .possibleDuplicate && includeDuplicates.contains(item.row)) {
            var parentID: UUID?
            for component in item.categoryPath {
                if let existing = categories.category(named: component, kind: item.kind) {
                    guard existing.parentID == parentID else { throw BudgetFileError.reviewChanged }
                    parentID = existing.id
                } else {
                    let new = BudgetCategory(name: component, kind: item.kind, parentID: parentID)
                    try candidate.saveCategory(new)
                    categories.add(new)
                    parentID = new.id
                }
            }
            guard let categoryID = parentID else { throw BudgetFileError.invalidCategory }
            try candidate.saveTransaction(BudgetTransaction(
                categoryID: categoryID, kind: item.kind, amount: item.amount,
                currency: item.currency, date: item.date, note: item.description, portableIdentity: item.identity
            ), importedRate: item.conversion, importedRateIsManual: item.manualConversion,
               importedRateIsProvisional: item.provisionalConversion, importedRateSource: item.conversionSource)
            imported += 1
        }
        ledger = candidate
        return imported
    }

    public static func export(
        _ ledger: BudgetLedger, format: BudgetFileFormat, ids: Set<UUID>? = nil,
        dates: ClosedRange<String>? = nil, oldestFirst: Bool? = nil, source: BudgetFileSource = .local
    ) throws -> Data {
        var records = ledger.transactions.filter { (ids?.contains($0.id) ?? true) && (dates?.contains($0.date) ?? true) }
        if let oldestFirst {
            records.sort { oldestFirst ? $0.date < $1.date : $0.date > $1.date }
        }
        guard records.count <= rowLimit else { throw BudgetFileError.tooManyRows }
        let categories = ImportCategories(ledger: ledger)
        let encoder = JSONEncoder()
        var rows = [header]
        for record in records {
            let path = try categories.path(of: record.categoryID)
            let identity = portableIdentity(for: record, source: source)
            let conversion = try fileConversion(for: record, target: ledger.preferences.mainCurrency)
            let values = [
                identity.source, identity.account, identity.id, record.kind.rawValue,
                String(decoding: try encoder.encode(path), as: UTF8.self), record.amount, record.currency,
                record.date, record.note, String(decoding: try encoder.encode(conversion), as: UTF8.self),
            ]
            let safe = format != .xlsx || values.contains { $0.utf8.contains(13) }
            rows.append([schema, safe ? escapedText : "plain"] + (safe ? values.map(escape) : values))
        }
        if format == .xlsx { return try PortableWorkbook.write(rows) }

        let separator = format == .csv ? "," : "\t"
        var data = Data()
        for row in rows {
            let fields = row.map { "\"" + $0.replacingOccurrences(of: "\"", with: "\"\"") + "\"" }
            data.append(contentsOf: (fields.joined(separator: separator) + "\r\n").utf8)
            guard data.count <= byteLimit else { throw BudgetFileError.tooLarge }
        }
        return data
    }

    private static func portableIdentity(for record: BudgetTransaction, source: BudgetFileSource) -> BudgetPortableIdentity {
        record.portableIdentity ?? BudgetPortableIdentity(source: source.source, account: source.account, id: record.id.uuidString)
    }

    private static func item(
        _ values: [String], indexes: [String: Int], sheet: BudgetImportSheet, row: Int
    ) throws -> BudgetImportItem {
        func value(_ key: String) -> String {
            guard let index = indexes[key], index < values.count else { return "" }
            return values[index]
        }
        let encoding = value("text_encoding")
        if sheet.isPortable {
            guard value("schema_version") == schema else { throw BudgetFileError.invalidVersion }
            guard encoding == escapedText || encoding == "plain" else { throw BudgetFileError.invalidEncoding }
        }
        func text(_ key: String) -> String {
            let raw = value(key)
            return sheet.isPortable && encoding == escapedText ? unescape(raw) : raw
        }
        guard let kind = TransactionKind(rawValue: trim(text("record_type")).lowercased()) else {
            throw BudgetFileError.invalidType
        }
        let category = trim(text("category_path"))
        let path: [String]
        if category.hasPrefix("[") {
            guard let entries = try? JSONDecoder().decode([String].self, from: Data(category.utf8)) else {
                throw BudgetFileError.invalidCategory
            }
            path = entries.map(trim)
        } else {
            path = category.components(separatedBy: " → ").map(trim)
        }
        guard (1...5).contains(path.count), path.allSatisfy({ !$0.isEmpty && $0.unicodeScalars.count <= 128 }) else {
            throw BudgetFileError.invalidCategory
        }
        let currency = trim(text("currency")).uppercased()
        guard let precision = BudgetLedger.currencyPrecision(currency) else { throw BudgetFileError.invalidCurrency }
        guard let amount = BudgetDecimal.normalize(text("amount"), maxScale: precision, fixedScale: true) else {
            throw BudgetFileError.invalidAmount
        }
        let date = try fileDate(trim(text("occurred_on")), system: sheet.dateSystem)
        let description = text("description")
        guard description.unicodeScalars.count <= 128 else { throw BudgetFileError.invalidDescription }
        let provenance = [text("source"), text("source_account"), text("source_id")]
        let identity: BudgetPortableIdentity
        if provenance.allSatisfy({ trim($0).isEmpty }) {
            identity = BudgetPortableIdentity(source: "ios-import", account: sheet.id, id: String(row))
        } else {
            guard provenance.allSatisfy({ !trim($0).isEmpty && $0.utf8.count <= 256 && !$0.utf8.contains(0) }) else {
                throw BudgetFileError.invalidIdentity
            }
            identity = BudgetPortableIdentity(source: provenance[0], account: provenance[1], id: provenance[2])
        }

        let conversion = try parseConversion(text("conversion"), source: currency, amount: amount)
        return BudgetImportItem(row: row, kind: kind, categoryPath: path, amount: amount, currency: currency,
                                date: date, description: description, identity: identity,
                                conversion: conversion?.rate, manualConversion: conversion?.source == "manual",
                                provisionalConversion: conversion?.provisional ?? false, conversionSource: conversion?.source)
    }

    private struct Fingerprint: Hashable {
        let kind: TransactionKind
        let path: [String]
        let amount: String
        let currency: String
        let date: String
        let description: String
    }

    private static func classified(
        _ items: [BudgetImportItem], ledger: BudgetLedger, source: BudgetFileSource
    ) throws -> [BudgetImportItem] {
        let categories = ImportCategories(ledger: ledger)
        var identities = Set(ledger.transactions.map { portableIdentity(for: $0, source: source) })
        var existing: Set<Fingerprint> = []
        for record in ledger.transactions {
            let path = try categories.path(of: record.categoryID)
            existing.insert(Fingerprint(kind: record.kind, path: path.map(fold),
                                        amount: record.amount, currency: record.currency, date: record.date,
                                        description: trim(record.note)))
        }
        return items.map { entry in
            var item = entry
            if !identities.insert(item.identity).inserted {
                item.match = .alreadyImported
            } else {
                let key = Fingerprint(kind: item.kind, path: item.categoryPath.map(fold), amount: item.amount,
                                      currency: item.currency, date: item.date, description: trim(item.description))
                item.match = existing.insert(key).inserted ? .new : .possibleDuplicate
            }
            return item
        }
    }

    private struct ImportCategories {
        private struct Name: Hashable { let kind: TransactionKind; let text: String }

        private var byID: [UUID: BudgetCategory] = [:]
        private var byName: [Name: BudgetCategory] = [:]

        init(ledger: BudgetLedger) {
            for category in ledger.categories { add(category) }
        }

        mutating func add(_ category: BudgetCategory) {
            byID[category.id] = category
            byName[Name(kind: category.kind, text: fold(category.name))] = category
        }

        func category(named name: String, kind: TransactionKind) -> BudgetCategory? {
            byName[Name(kind: kind, text: fold(name))]
        }

        func path(of categoryID: UUID) throws -> [String] {
            var result: [String] = []
            var id: UUID? = categoryID
            while let current = id {
                guard result.count < 5, let category = byID[current] else { throw BudgetFileError.invalidCategory }
                result.append(category.name)
                id = category.parentID
            }
            return result.reversed()
        }

        mutating func check(path: [String], kind: TransactionKind) throws {
            var additions: [BudgetCategory] = []
            var parentID: UUID?
            for name in path {
                if let existing = category(named: name, kind: kind)
                    ?? additions.first(where: { fold($0.name) == fold(name) }) {
                    guard existing.parentID == parentID else { throw BudgetFileError.invalidCategory }
                    parentID = existing.id
                } else {
                    let category = BudgetCategory(name: name, kind: kind, parentID: parentID)
                    additions.append(category)
                    parentID = category.id
                }
            }
            for category in additions { add(category) }
        }
    }

    private struct FileConversion: Codable {
        var sourceCurrency: String
        var sourceAmount: String
        var sourcePrecision: Int?
        var targetCurrency: String
        var rate: String
        var effectiveDate: String?
        var requestedDate: String
        var source: String?
        var status: String?
        var convertedAmount: String?

        enum CodingKeys: String, CodingKey {
            case rate, source, status
            case sourceCurrency = "source_currency", sourceAmount = "source_amount", sourcePrecision = "source_precision"
            case targetCurrency = "target_currency", effectiveDate = "effective_date", requestedDate = "requested_date"
            case convertedAmount = "converted_amount"
        }
    }

    private static func fileConversion(for row: BudgetTransaction, target: String) throws -> FileConversion? {
        guard let precision = BudgetLedger.currencyPrecision(row.currency) else { throw BudgetFileError.invalidCurrency }
        if row.currency == target {
            return FileConversion(sourceCurrency: row.currency, sourceAmount: row.amount, sourcePrecision: precision,
                                  targetCurrency: target, rate: "1", effectiveDate: row.date, requestedDate: row.date,
                                  source: "identity", convertedAmount: row.amount)
        }
        guard let rate = row.savedRate(to: target),
              let converted = BudgetDecimal.convert(row.amount, source: row.currency, target: target, rate: rate.rate) else {
            return nil
        }
        let number = NSDecimalNumber(decimal: converted).stringValue
        let status = row.isProvisionalRate(to: target) ? "provisional" : nil
        return FileConversion(sourceCurrency: row.currency, sourceAmount: row.amount, sourcePrecision: precision,
                              targetCurrency: target, rate: rate.rate, effectiveDate: rate.date, requestedDate: row.date,
                              source: row.conversionSource(to: target) ?? "cached",
                              status: status, convertedAmount: number)
    }

    private static func parseConversion(
        _ raw: String, source: String, amount: String
    ) throws -> (rate: BudgetRateObservation, source: String, provisional: Bool)? {
        guard !trim(raw).isEmpty && trim(raw) != "null" else { return nil }
        guard let value = try? JSONDecoder().decode(FileConversion.self, from: Data(raw.utf8)),
              value.sourceCurrency == source, let precision = BudgetLedger.currencyPrecision(source),
              BudgetDecimal.normalize(value.sourceAmount, maxScale: precision, fixedScale: true) == amount,
              BudgetLedger.currencyPrecision(value.targetCurrency) != nil,
              BudgetLedger.calendarDay(value.requestedDate) != nil else { throw BudgetFileError.invalidConversion }
        if value.rate.isEmpty && value.status == "missing" { return nil }
        guard let rate = BudgetDecimal.normalize(value.rate, maxScale: 18, fixedScale: false),
              let observed = value.effectiveDate, BudgetLedger.calendarDay(observed) != nil,
              BudgetDecimal.convert(amount, source: source, target: value.targetCurrency, rate: rate) != nil else {
            throw BudgetFileError.invalidConversion
        }
        if source == value.targetCurrency {
            guard rate == "1" else { throw BudgetFileError.invalidConversion }
            return nil
        }
        let knownSources: Set<String> = ["frankfurter", "manual", "imported", "cached"]
        let provenance = value.source.flatMap { knownSources.contains($0) ? $0 : nil } ?? "imported"
        return (BudgetRateObservation(source: source, target: value.targetCurrency, date: observed, rate: rate),
                provenance, value.status == "provisional")
    }

    private static func fileDate(_ raw: String, system: ExcelDateSystem?) throws -> String {
        if BudgetLedger.calendarDay(raw) != nil { return raw }
        guard let system, let number = Decimal(string: raw, locale: Locale(identifier: "en_US_POSIX")),
              raw.range(of: #"^[0-9]+(?:\.0+)?$"#, options: .regularExpression) != nil else {
            throw BudgetFileError.invalidDate
        }
        let day = NSDecimalNumber(decimal: number).intValue
        guard Decimal(day) == number, (1...2_958_465).contains(day) else { throw BudgetFileError.invalidDate }
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let origin = system == .beginning1904 ? DateComponents(year: 1904, month: 1, day: 1)
            : DateComponents(year: 1899, month: 12, day: day < 60 ? 31 : 30)
        guard let start = calendar.date(from: origin), let value = calendar.date(byAdding: .day, value: day, to: start) else {
            throw BudgetFileError.invalidDate
        }
        let parts = calendar.dateComponents([.year, .month, .day], from: value)
        guard let year = parts.year, let month = parts.month, let date = parts.day, (1...9999).contains(year) else {
            throw BudgetFileError.invalidDate
        }
        return String(format: "%04d-%02d-%02d", year, month, date)
    }

    private static func parseDelimited(_ data: Data, separator: UInt8) throws -> [[String]] {
        enum Position { case bare, quoted, closed }
        let bytes = Array(data)
        var offset = bytes.starts(with: [239, 187, 191]) ? 3 : 0
        var position = Position.bare
        var value: [UInt8] = []
        var row: [String] = []
        var result: [[String]] = []

        func field() throws {
            guard row.count < columnLimit else { throw BudgetFileError.tooManyColumns }
            guard let decoded = String(bytes: value, encoding: .utf8), !decoded.utf8.contains(0) else {
                throw BudgetFileError.invalidText
            }
            row.append(decoded)
            value.removeAll(keepingCapacity: true)
            position = .bare
        }
        func line() throws {
            try field()
            if row.contains(where: { !trim($0).isEmpty }) { result.append(row) }
            guard result.count <= rowLimit + 1 else { throw BudgetFileError.tooManyRows }
            row.removeAll(keepingCapacity: true)
        }

        while offset < bytes.count {
            let byte = bytes[offset]
            offset += 1
            if position == .quoted {
                if byte == 34 {
                    if offset < bytes.count, bytes[offset] == 34 {
                        value.append(34)
                        offset += 1
                    } else { position = .closed }
                } else { value.append(byte) }
            } else if byte == separator {
                try field()
            } else if byte == 13 || byte == 10 {
                if byte == 13, offset < bytes.count, bytes[offset] == 10 { offset += 1 }
                try line()
            } else if byte == 34, position == .bare, value.isEmpty {
                position = .quoted
            } else {
                guard byte != 34, position == .bare else { throw BudgetFileError.invalidDelimitedCell }
                value.append(byte)
            }
        }
        guard position != .quoted else { throw BudgetFileError.invalidDelimitedCell }
        if !row.isEmpty || !value.isEmpty || position == .closed { try line() }
        return result
    }

    private static func escape(_ text: String) -> String {
        let escaped = text.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\r", with: "\\r")
        let trimmed = escaped.unicodeScalars.drop(while: {
            CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0) || $0 == "\u{FEFF}"
        })
        if escaped.hasPrefix("'") || trimmed.first.map({ "=+@-".unicodeScalars.contains($0) }) == true {
            return "'" + escaped
        }
        return escaped
    }

    private static func unescape(_ text: String) -> String {
        // Go's CSV writer uses CRLF for physical lines, including quoted newlines.
        // Original carriage returns are already encoded as a literal \\r escape.
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        let input = Array(normalized.hasPrefix("'") ? normalized.utf8.dropFirst() : normalized.utf8[...])
        var bytes: [UInt8] = []
        var index = 0
        while index < input.count {
            let byte = input[index]
            if byte == 92 && index + 1 < input.count {
                switch input[index + 1] {
                case 92: bytes.append(92); index += 2; continue
                case 114: bytes.append(13); index += 2; continue
                default: break
                }
            }
            bytes.append(byte)
            index += 1
        }
        return String(decoding: bytes, as: UTF8.self)
    }

    private static func trim(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private static func fold(_ text: String) -> String { trim(text).lowercased() }
}
