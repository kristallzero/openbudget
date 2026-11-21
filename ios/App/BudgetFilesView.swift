import Foundation
import OpenBudgetCore
import SwiftUI
import UniformTypeIdentifiers

struct BudgetFilesView: View {
    enum Action: Equatable { case importFile, exportFile }

    let ledger: BudgetLedger
    let copy: BudgetCopy
    let apply: ((inout BudgetLedger) throws -> Void) throws -> Void
    var exportIDs: Set<UUID>? = nil
    var initialAction: Action = .importFile
    var draftScope: String = "guest"
    var fileSource: BudgetFileSource = .local

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var choosingFile = false
    @State private var savingFile = false
    @State private var busy = false
    @State private var failure: String?
    @State private var draftStore: BudgetImportDraftStore?
    @State private var sourceDraft: BudgetImportDraft?
    @State private var sheets: [BudgetImportSheet] = []
    @State private var sheetIndex = 0
    @State private var mapping: [BudgetImportField: String] = [:]
    @State private var preview: BudgetImportPreview?
    @State private var includeDuplicates: Set<Int> = []
    @State private var allowPartial = false
    @State private var resultCount: Int?
    @State private var format: BudgetFileFormat = .csv
    @State private var filtered = false
    @State private var usePeriod = false
    @State private var startDate = Calendar.current.startOfDay(for: .now)
    @State private var endDate = Calendar.current.startOfDay(for: .now)
    @State private var oldestFirst = false
    @State private var file: BudgetFileDocument?

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    private var exportDates: ClosedRange<String>? {
        guard usePeriod, startDate <= endDate else { return nil }
        return ISODate.string(startDate)...ISODate.string(endDate)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if initialAction == .exportFile {
                    exportForm
                } else if let resultCount {
                    BudgetPanel {
                        Text(copy("Import complete", "Импорт завершён")).font(.title3.weight(.semibold))
                        Text(copy("Transactions imported: \(resultCount)", "Операций импортировано: \(resultCount)"))
                            .foregroundStyle(palette.muted)
                            .accessibilityIdentifier("files-import-result")
                        Button(copy("Done", "Готово")) { dismiss() }
                            .buttonStyle(BudgetButtonStyle())
                    }
                } else if let preview {
                    review(preview)
                } else if sheets.indices.contains(sheetIndex) {
                    mappingForm(sheets[sheetIndex])
                } else {
                    chooseFile
                }

                if busy {
                    ProgressView(copy("Reading file…", "Чтение файла…"))
                        .frame(maxWidth: .infinity)
                }
                if let failure {
                    Text(failure)
                        .foregroundStyle(palette.expense)
                        .accessibilityIdentifier("files-error")
                }
            }
            .foregroundStyle(palette.ink)
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .background(palette.surface)
        .navigationTitle(initialAction == .importFile ? copy("Import transactions", "Импорт операций")
                         : copy("Export transactions", "Экспорт операций"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(copy("Close", "Закрыть")) { dismiss() }.disabled(busy)
            }
        }
        .interactiveDismissDisabled(busy)
        .task(id: draftScope) { await restoreDraft() }
        .fileImporter(
            isPresented: $choosingFile,
            allowedContentTypes: [.commaSeparatedText, .tabSeparatedText, .plainText, BudgetFileFormat.xlsx.contentType]
        ) { selection in
            switch selection {
            case .success(let url): open(url)
            case .failure(let error): show(error)
            }
        }
        .fileExporter(
            isPresented: $savingFile,
            document: file,
            contentType: format.contentType,
            defaultFilename: "OpenBudget-\(ISODate.string(.now)).\(format.rawValue)"
        ) { result in
            switch result {
            case .success: dismiss()
            case .failure(let error): show(error)
            }
        }
    }

    private var chooseFile: some View {
        BudgetPanel {
            Text(copy("1. Choose a file", "1. Выберите файл")).font(.title3.weight(.semibold))
            Text(copy("Choose a CSV, TSV or Excel (.xlsx) file.",
                      "Выберите файл CSV, TSV или Excel (.xlsx)."))
                .foregroundStyle(palette.muted)
            Text(copy("Then match its columns and review the transactions before importing.",
                      "Затем сопоставьте столбцы и проверьте операции перед импортом."))
                .font(.subheadline).foregroundStyle(palette.muted)
            Button(copy("Choose file", "Выбрать файл")) { choosingFile = true }
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .disabled(busy)
                .accessibilityIdentifier("files-choose")
            Button(copy("Cancel", "Отмена"), role: .cancel) { dismiss() }.disabled(busy)
        }
    }

    private func mappingForm(_ sheet: BudgetImportSheet) -> some View {
        BudgetPanel {
            Text(copy("1. File and columns", "1. Файл и столбцы")).font(.title3.weight(.semibold))
            fileSummary(sheet)
            if sheets.count > 1 {
                selection(copy("Worksheet", "Лист"), value: sheetSelection) {
                    ForEach(sheets.indices, id: \.self) { index in
                        Text(sheets[index].name).tag(index)
                    }
                }
            }
            if sheet.hasPortableHeader {
                Text(copy("OpenBudget file. Columns are matched automatically.",
                          "Файл OpenBudget. Столбцы сопоставлены автоматически."))
                    .foregroundStyle(palette.muted)
            } else {
                ForEach(BudgetImportField.allCases) { field in
                    selection(fieldTitle(field), value: binding(for: field)) {
                        Text(copy("Choose a column", "Выберите столбец")).tag("")
                        ForEach(sheet.columns, id: \.self) { name in Text(name).tag(name) }
                    }
                    .accessibilityIdentifier("files-column-\(field.rawValue)")
                }
            }
            Button(copy("Validate data", "Проверить данные"), action: validate)
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .disabled(busy || !hasRequiredMapping(sheet))
                .accessibilityIdentifier("files-validate")
            Button(copy("Choose a different file", "Выбрать другой файл")) { choosingFile = true }.disabled(busy)
            Button(copy("Discard draft", "Удалить черновик"), role: .destructive, action: discardDraft)
                .disabled(busy)
        }
    }

    private func fileSummary(_ sheet: BudgetImportSheet) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(sourceDraft?.filename ?? sheet.name).font(.headline)
                .accessibilityIdentifier("files-selected-filename")
            Text(copy("Rows: \(sheet.rowCount) · Columns: \(sheet.columns.count)",
                      "Строк: \(sheet.rowCount) · Столбцов: \(sheet.columns.count)"))
                .font(.subheadline)
        }
        .foregroundStyle(palette.onSelection)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.selection, in: RoundedRectangle(cornerRadius: 12))
    }

    private func review(_ draft: BudgetImportPreview) -> some View {
        let candidates = draft.items.filter { $0.match == .possibleDuplicate }
        let already = draft.items.count { $0.match == .alreadyImported }
        let new = draft.items.count { $0.match == .new }
        let total = new + candidates.count { includeDuplicates.contains($0.row) }

        return BudgetPanel {
            Text(copy("2. Review before import", "2. Проверка перед импортом")).font(.title3.weight(.semibold))
            VStack(alignment: .leading, spacing: 6) {
                Text(copy("Ready to import: \(new)", "Готово к импорту: \(new)"))
                Text(copy("Possible duplicates: \(candidates.count)", "Возможные дубли: \(candidates.count)"))
                if already > 0 { Text(copy("Already imported: \(already)", "Уже импортировано: \(already)")) }
                if !draft.issues.isEmpty {
                    Text(copy("Rows with errors: \(draft.issues.count)", "Строк с ошибками: \(draft.issues.count)"))
                        .foregroundStyle(palette.expense)
                }
            }
            .accessibilityIdentifier("files-preview-summary")

            if !draft.issues.isEmpty {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(draft.issues) { issue in
                            Text(copy("Row \(issue.row) · \(errorTitle(issue.reason))",
                                      "Строка \(issue.row) · \(errorTitle(issue.reason))"))
                                .font(.subheadline)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 180)
                Toggle(copy("Import valid rows only", "Импортировать только корректные строки"), isOn: partialApproval)
                    .accessibilityIdentifier("files-allow-partial")
            }

            if !candidates.isEmpty {
                Text(copy("Select the duplicates to import as separate transactions.",
                          "Отметьте дубли, которые нужно импортировать как отдельные операции."))
                    .foregroundStyle(palette.muted).font(.subheadline)
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        ForEach(candidates) { item in
                            Toggle(isOn: include(item.row)) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(item.categoryPath.joined(separator: " → ")).font(.subheadline.weight(.medium))
                                    Text("\(item.date) · \(item.amount) \(item.currency)").font(.caption)
                                    if !item.description.isEmpty {
                                        Text(item.description).font(.caption).foregroundStyle(palette.muted)
                                    }
                                }
                            }
                            .accessibilityIdentifier("files-duplicate-\(item.row)")
                        }
                    }
                }
                .frame(maxHeight: 250)
            }

            Button(copy("Start import", "Начать импорт")) { commit(draft) }
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .disabled(busy || total == 0 || (!draft.issues.isEmpty && !allowPartial))
                .accessibilityIdentifier("files-commit")
            Button(copy("Back to columns", "Назад к столбцам")) {
                preview = nil
                failure = nil
                checkpoint()
            }
            .disabled(busy)
            Button(copy("Discard draft", "Удалить черновик"), role: .destructive, action: discardDraft)
                .disabled(busy)
        }
    }

    private var exportForm: some View {
        BudgetPanel {
            Text(copy("Export transactions", "Экспорт операций")).font(.title3.weight(.semibold))
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { formatButtons }
                VStack(alignment: .leading, spacing: 6) { formatButtons }
            }
            selection(copy("Scope", "Область"), value: $filtered) {
                Text(copy("All transactions", "Все операции")).tag(false)
                if exportIDs != nil { Text(copy("Current selection", "Текущая выборка")).tag(true) }
            }
            selection(copy("Period", "Период"), value: $usePeriod) {
                Text(copy("All time", "За всё время")).tag(false)
                Text(copy("Custom period", "Выбранный период")).tag(true)
            }
            if usePeriod {
                DatePicker(copy("From", "С"), selection: $startDate, in: ...endDate, displayedComponents: .date)
                    .disabled(busy)
                DatePicker(copy("Through", "По"), selection: $endDate, in: startDate..., displayedComponents: .date)
                    .disabled(busy)
            }
            selection(copy("Order", "Порядок"), value: $oldestFirst) {
                Text(copy("Newest first", "Сначала новые")).tag(false)
                Text(copy("Oldest first", "Сначала старые")).tag(true)
            }
            VStack(alignment: .leading, spacing: 5) {
                let ids = filtered ? exportIDs : nil
                let dates = exportDates
                let count = ledger.transactions.count {
                    (ids?.contains($0.id) ?? true) && (dates?.contains($0.date) ?? true)
                }
                Text(copy("Transactions in file: \(count)", "Операций в файле: \(count)"))
                    .font(.subheadline.weight(.semibold))
                Text(copy("The export includes original amounts, currencies, and category paths.",
                          "Файл содержит исходные суммы, валюты и пути категорий."))
                    .font(.subheadline)
            }
            .foregroundStyle(palette.onSelection)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.selection, in: RoundedRectangle(cornerRadius: 12))
            Button(copy("Download file", "Скачать файл"), action: export)
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .disabled(busy)
                .accessibilityIdentifier("files-export")
        }
    }

    @ViewBuilder private var formatButtons: some View {
        ForEach(BudgetFileFormat.allCases) { item in
            let title = item == .xlsx ? "Excel" : item.rawValue.uppercased()
            Button {
                format = item
                failure = nil
            } label: {
                if item == format { Label(title, systemImage: "checkmark") }
                else { Text(title) }
            }
                .buttonStyle(BudgetChipStyle(selected: item == format))
                .disabled(busy)
                .accessibilityIdentifier("files-format-\(item.rawValue)")
        }
    }

    private func selection<Value: Hashable, Content: View>(
        _ label: String, value: Binding<Value>, @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        BudgetOutlinedField(label) {
            HStack {
                Picker(selection: value, content: content) { Text(label) }
                    .pickerStyle(.menu)
                    .labelsHidden()
                    .accessibilityLabel(label)
                    .disabled(busy)
                Spacer(minLength: 0)
            }
        }
    }

    private func hasRequiredMapping(_ sheet: BudgetImportSheet) -> Bool {
        guard !sheet.hasPortableHeader else { return true }
        let values = mapping.values.filter { !$0.isEmpty }
        return BudgetImportField.allCases.filter(\.required).allSatisfy { !(mapping[$0] ?? "").isEmpty }
            && Set(values).count == values.count
    }

    private func binding(for field: BudgetImportField) -> Binding<String> {
        Binding(get: { mapping[field] ?? "" }, set: { column in
            mapping[field] = column
            failure = nil
            checkpoint()
        })
    }

    private func include(_ row: Int) -> Binding<Bool> {
        Binding(get: { includeDuplicates.contains(row) }, set: { chosen in
            if chosen { includeDuplicates.insert(row) } else { includeDuplicates.remove(row) }
            checkpoint()
        })
    }

    private var partialApproval: Binding<Bool> {
        Binding(get: { allowPartial }, set: { approved in
            allowPartial = approved
            checkpoint()
        })
    }

    private var sheetSelection: Binding<Int> {
        Binding(get: { sheetIndex }, set: { index in
            sheetIndex = index
            resetMapping()
            checkpoint()
        })
    }

    private func resetMapping() {
        guard sheets.indices.contains(sheetIndex) else { return }
        let columns = Set(sheets[sheetIndex].columns)
        mapping = Dictionary(uniqueKeysWithValues: BudgetImportField.allCases.compactMap { field in
            columns.contains(field.rawValue) ? (field, field.rawValue) : nil
        })
        preview = nil
        includeDuplicates = []
        allowPartial = false
        failure = nil
    }

    private func restoreDraft() async {
        guard initialAction == .importFile else { return }
        let scope = draftScope
        draftStore = nil
        sourceDraft = nil
        sheets = []
        resultCount = nil
        preview = nil
        failure = nil
        busy = true
        defer { busy = false }
        do {
            let snapshot = ledger
            let source = fileSource
            let storage = try await Task.detached { try BudgetImportDraftStore(scope: scope) }.value
            if Task.isCancelled { return }
            draftStore = storage
            let restored = try await Task.detached(priority: .userInitiated) {
                guard let draft = try storage.load() else {
                    return (BudgetImportDraft?.none, [BudgetImportSheet](), BudgetImportPreview?.none)
                }
                let sheets = try BudgetFiles.inspect(draft.contents, format: draft.format)
                guard sheets.indices.contains(draft.sheetIndex) else { throw BudgetFileError.invalidWorkbook }
                let review = draft.reviewKey == nil ? nil : try BudgetFiles.preview(
                    sheets[draft.sheetIndex], ledger: snapshot, mapping: draft.mapping, source: source
                )
                return (Optional(draft), sheets, review)
            }.value
            if Task.isCancelled { return }
            sourceDraft = restored.0
            sheets = restored.1
            preview = restored.2
            sheetIndex = restored.0?.sheetIndex ?? 0
            mapping = restored.0?.mapping ?? [:]
            let sameReview = restored.2?.reviewKey == restored.0?.reviewKey
            includeDuplicates = sameReview ? restored.0?.duplicateRows ?? [] : []
            allowPartial = sameReview && restored.0?.allowPartial == true
        } catch { show(error) }
    }

    private func checkpoint() {
        guard var draft = sourceDraft else { return }
        draft.sheetIndex = sheetIndex
        draft.mapping = mapping
        draft.reviewKey = preview?.reviewKey
        draft.duplicateRows = includeDuplicates
        draft.allowPartial = allowPartial
        do {
            try draftStore?.save(draft)
            sourceDraft = draft
        } catch { show(error) }
    }

    private func discardDraft() {
        do {
            try draftStore?.save(nil)
            sourceDraft = nil
            sheets = []
            preview = nil
            failure = nil
        } catch { show(error) }
    }

    private func open(_ url: URL) {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                let loaded = try await Task.detached(priority: .userInitiated) {
                    guard let format = BudgetFileFormat(rawValue: url.pathExtension.lowercased()) else {
                        throw BudgetFileError.unsupportedFormat
                    }
                    let access = url.startAccessingSecurityScopedResource()
                    defer { if access { url.stopAccessingSecurityScopedResource() } }
                    let handle = try FileHandle(forReadingFrom: url)
                    defer { try? handle.close() }
                    var data = Data()
                    while let chunk = try handle.read(upToCount: 64 * 1024), !chunk.isEmpty {
                        guard chunk.count <= BudgetFiles.byteLimit - data.count else { throw BudgetFileError.tooLarge }
                        data.append(chunk)
                    }
                    let draft = BudgetImportDraft(filename: url.lastPathComponent, format: format, contents: data)
                    return (draft, try BudgetFiles.inspect(data, format: format))
                }.value
                sourceDraft = loaded.0
                sheets = loaded.1
                sheetIndex = 0
                resultCount = nil
                resetMapping()
                checkpoint()
            } catch { show(error) }
        }
    }

    private func validate() {
        guard sheets.indices.contains(sheetIndex) else { return }
        let sheet = sheets[sheetIndex]
        let snapshot = ledger
        let selected = mapping
        let source = fileSource
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                preview = try await Task.detached(priority: .userInitiated) {
                    try BudgetFiles.preview(sheet, ledger: snapshot, mapping: selected, source: source)
                }.value
                includeDuplicates = []
                allowPartial = false
                checkpoint()
            } catch { show(error) }
        }
    }

    private func commit(_ draft: BudgetImportPreview) {
        do {
            var added = 0
            try apply {
                added = try BudgetFiles.apply(draft, to: &$0, includeDuplicates: includeDuplicates, allowPartial: allowPartial)
            }
            resultCount = added
            discardDraft()
        } catch {
            if error as? BudgetFileError == .reviewChanged { preview = nil; checkpoint() }
            show(error)
        }
    }

    private func export() {
        let selected = format
        let snapshot = ledger
        let ids = filtered ? exportIDs : nil
        let dates = exportDates
        let ascending = oldestFirst
        let source = fileSource
        failure = nil
        busy = true
        Task {
            defer { busy = false }
            do {
                let contents = try await Task.detached(priority: .userInitiated) {
                    try BudgetFiles.export(snapshot, format: selected, ids: ids, dates: dates,
                                           oldestFirst: ascending, source: source)
                }.value
                file = BudgetFileDocument(data: contents)
                savingFile = true
            } catch { show(error) }
        }
    }

    private func fieldTitle(_ field: BudgetImportField) -> String {
        switch field {
        case .type: copy("Type", "Тип")
        case .category: copy("Category", "Категория")
        case .amount: copy("Amount", "Сумма")
        case .currency: copy("Currency", "Валюта")
        case .date: copy("Date", "Дата")
        case .description: copy("Note (optional)", "Описание (необязательно)")
        }
    }

    private func show(_ error: Error) {
        if (error as? CocoaError)?.code == .userCancelled { return }
        if let issue = error as? BudgetFileError { failure = errorTitle(issue) }
        else if let ledgerError = error as? BudgetLedgerError { failure = copy.validation(ledgerError) }
        else { failure = copy("The file operation could not be finished.", "Не удалось завершить операцию с файлом.") }
    }

    private func errorTitle(_ error: BudgetFileError) -> String {
        let russian: String = switch error {
        case .unsupportedFormat: "Выберите файл CSV, TSV или XLSX."
        case .tooLarge: "Файл превышает допустимый размер."
        case .invalidText: "Файл содержит неподдерживаемый текст."
        case .invalidDelimitedCell: "Кавычки в ячейке оформлены неверно."
        case .invalidHeader: "Укажите неповторяющиеся названия столбцов."
        case .incompletePortableHeader: "В заголовке файла OpenBudget отсутствуют столбцы."
        case .missingMapping: "Сопоставьте обязательные поля с разными столбцами."
        case .invalidWorkbook: "Структура книги Excel некорректна или не поддерживается."
        case .workbookFormula: "Перед импортом замените формулы значениями."
        case .tooManyRows: "На листе может быть не более 10 000 операций."
        case .tooManyColumns: "В файле может быть не более 256 столбцов."
        case .invalidVersion: "Версия файла OpenBudget не поддерживается."
        case .invalidEncoding: "Кодировка текста не поддерживается."
        case .invalidType: "Укажите тип income или expense."
        case .invalidCategory: "Укажите допустимый путь из 1–5 категорий."
        case .invalidCurrency: "Выберите поддерживаемую валюту."
        case .invalidAmount: "Укажите положительную сумму с допустимой точностью."
        case .invalidDate: "Укажите дату в формате ГГГГ-ММ-ДД."
        case .invalidDescription: "Описание может содержать до 128 символов."
        case .invalidIdentity: "Идентификатор исходной операции неполон или слишком длинный."
        case .invalidConversion: "Пересчёт некорректен или не совпадает с исходной суммой."
        case .reviewChanged: "Бюджет изменился. Проверьте строки ещё раз."
        case .partialApprovalRequired: "Подтвердите импорт только корректных строк."
        }
        return copy(error.localizedDescription, russian)
    }
}

private extension BudgetFileFormat {
    var contentType: UTType {
        switch self {
        case .csv: .commaSeparatedText
        case .tsv: .tabSeparatedText
        case .xlsx: UTType(filenameExtension: "xlsx") ?? UTType(importedAs: "org.openxmlformats.spreadsheetml.sheet")
        }
    }
}

private struct BudgetFileDocument: FileDocument {
    static let readableContentTypes = BudgetFileFormat.allCases.map(\.contentType)
    let data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let contents = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        data = contents
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}
