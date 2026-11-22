import CoreTransferable
import OpenBudgetCore
import SwiftUI
import UniformTypeIdentifiers

struct BudgetJournalFilter {
    var kind: TransactionKind?
    var categoryID: UUID?
    var includesDescendants = false
    var dates: ClosedRange<String>?
    var created: ClosedRange<String>?
    var currency: String?
    var minimum: Decimal?
    var maximum: Decimal?
    var search = ""

    var hasDetails: Bool {
        dates != nil || created != nil || categoryID != nil || currency != nil || minimum != nil || maximum != nil
    }
}

struct BudgetJournal: View {
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let add: () -> Void
    let edit: (BudgetTransaction) -> Void
    let budget: BudgetModel
    @Binding var selection: BudgetJournalFilter
    @Environment(\.colorScheme) private var scheme
    @State private var showFilters = false
    @State private var files: FileAction?
    @State private var showCategories = false
    @State private var deleting: BudgetTransaction?
    @State private var moving: BudgetTransaction?
    @State private var failure: String?

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }
    private var dateSort: Bool { (ledger.preferences.recordSort ?? .date) == .date }

    private var rows: [BudgetTransaction] {
        let categoryIDs = selection.categoryID.map { id in
            selection.includesDescendants ? ledger.categoryBranch(id: id) : Set([id])
        }
        let creationDay = ISODate.formatter(timezone: ledger.preferences.timezone)
        let matches = ledger.transactions.filter { record in
            guard selection.kind.map({ $0 == record.kind }) ?? true,
                  categoryIDs?.contains(record.categoryID) ?? true,
                  selection.dates?.contains(record.date) ?? true,
                  selection.currency.map({ $0 == record.currency }) ?? true,
                  selection.search.isEmpty || record.note.localizedCaseInsensitiveContains(selection.search) else { return false }
            if let bounds = selection.created {
                guard let created = record.createdAt, bounds.contains(creationDay.string(from: created)) else { return false }
            }
            if selection.minimum != nil || selection.maximum != nil {
                guard let amount = ledger.convertedAmount(for: record) else { return false }
                return (selection.minimum.map { amount >= $0 } ?? true) && (selection.maximum.map { amount <= $0 } ?? true)
            }
            return true
        }
        return ledger.orderedTransactions(matches)
    }

    var body: some View {
        let rows = rows
        List {
            controls
                .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 8, trailing: 20))
                .listRowSeparator(.hidden)
                .listRowBackground(palette.surface)
            if rows.isEmpty {
                Text(copy("No transactions", "Нет операций"))
                    .foregroundStyle(palette.muted)
                    .listRowBackground(palette.surface)
                    .listRowSeparator(.hidden)
            }
            if dateSort {
                let byDay = Dictionary(grouping: rows, by: \.date)
                let days = byDay.keys.sorted(by: ledger.preferences.recordAscending == true ? (<) : (>))
                ForEach(days, id: \.self) { day in
                    Section {
                        ForEach(byDay[day] ?? [], content: journalRow)
                    } header: {
                        Text(copy.day(day, format: ledger.preferences.dateFormat))
                            .font(.subheadline).foregroundStyle(palette.muted)
                            .padding(.vertical, 4)
                    }
                }
            } else {
                ForEach(rows, content: journalRow)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationDestination(isPresented: $showCategories) { BudgetCategories(budget: budget, copy: copy) }
        .refreshable { await budget.workspace.sync() }
        .sheet(item: $files) { selection in
            NavigationStack {
                BudgetFilesView(ledger: ledger, copy: copy, apply: budget.apply,
                                exportIDs: Set(rows.map(\.id)), initialAction: selection.action, draftScope: fileScope,
                                fileSource: BudgetFileSource(source: budget.workspace.sourceIdentity,
                                                             account: budget.workspace.account.map { String($0.id) } ?? "guest"))
            }
        }
        .sheet(isPresented: $showFilters) {
            NavigationStack {
                JournalFilterEditor(copy: copy, categories: ledger.categories, mainCurrency: ledger.preferences.mainCurrency,
                                    selection: selection) { self.selection = $0 }
            }
        }
        .sheet(item: $moving) { row in
            NavigationStack {
                TransactionMoveEditor(row: row, ledger: budget.ledger ?? ledger, copy: copy) { date, placement in
                    try budget.moveTransaction(row.id, to: date, placement: placement)
                }
            }
        }
        .onChange(of: ledger.categories.map(\.id), initial: true) { _, categories in
            if let categoryID = selection.categoryID, !categories.contains(categoryID) { clearCategory() }
        }
        .alert(copy("Delete transaction?", "Удалить операцию?"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { row in
            Button(copy("Delete", "Удалить"), role: .destructive) {
                do { try budget.apply { $0.deleteTransaction(id: row.id) } }
                catch { failure = copy.validation(error) }
            }
            Button(copy("Cancel", "Отмена"), role: .cancel) {}
        } message: { row in
            Text(row.note)
        }
        .alert(copy("Could not update the journal", "Не удалось изменить журнал"), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
    }

    @ViewBuilder private func journalRow(_ row: BudgetTransaction) -> some View {
        let card = Button { edit(row) } label: {
            VStack(alignment: .leading, spacing: 8) {
                BudgetTransactionRow(record: row, ledger: ledger, copy: copy)
                if !dateSort { Text(copy.day(row.date, format: ledger.preferences.dateFormat)).font(.caption).foregroundStyle(palette.muted) }
            }
            .padding(16)
            .background(palette.card, in: RoundedRectangle(cornerRadius: 18))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("journal-record-\(row.id.uuidString)")
        .accessibilityAction(named: Text(copy("Move transaction", "Переместить операцию"))) { moving = row }
        .swipeActions {
            Button(role: .destructive) { deleting = row } label: { Label(copy("Delete", "Удалить"), systemImage: "trash") }
        }
        .contextMenu {
            Button(copy("Edit", "Изменить")) { edit(row) }
            Button(copy("Move", "Переместить")) { moving = row }
            Button(copy("Delete", "Удалить"), role: .destructive) { deleting = row }
        }
        .listRowInsets(EdgeInsets(top: 5, leading: 20, bottom: 5, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(palette.surface)
        if dateSort {
            card.draggable(BudgetDragItem(kind: .record, id: row.id))
                .dropDestination(for: BudgetDragItem.self) { items, _ in
                    guard let item = items.first, item.kind == .record, item.id != row.id else { return false }
                    do { try budget.moveTransaction(item.id, to: row.date, placement: .before(row.id)); return true }
                    catch { failure = copy.validation(error); return false }
                }
        } else { card }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button(copy("Add transaction", "Добавить операцию"), action: add)
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .accessibilityIdentifier("journal-add-transaction")
            HStack(spacing: 5) {
                filter(copy("All", "Все"), nil)
                filter(copy("Expenses", "Расходы"), .expense)
                filter(copy("Income", "Доходы"), .income)
            }
            BudgetOutlinedField(copy("Search descriptions", "Поиск по описаниям"), surface: palette.surface) {
                TextField(copy("Search descriptions", "Поиск по описаниям"), text: $selection.search, prompt: Text(""))
                    .accessibilityIdentifier("journal-search")
            }
            ViewThatFits(in: .horizontal) {
                HStack { journalActions }
                VStack(alignment: .leading) { journalActions }
            }
            HStack(spacing: 12) {
                Button(copy("Import", "Импорт")) { files = .init(action: .importFile) }
                    .buttonStyle(BudgetChipStyle(selected: true))
                    .accessibilityIdentifier("journal-import")
                Button(copy("Export", "Экспорт")) { files = .init(action: .exportFile) }
                    .buttonStyle(.borderless)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("journal-export")
            }
            if let id = selection.categoryID, let name = ledger.categories.first(where: { $0.id == id })?.name {
                let label = selection.includesDescendants ? copy("\(name) and subcategories", "\(name) и подкатегории") : name
                Button(action: clearCategory) { Label(label, systemImage: "xmark") }
                    .buttonStyle(BudgetChipStyle(selected: true))
                    .accessibilityIdentifier("journal-report-category")
            }
            if let dates = selection.dates {
                let format = ledger.preferences.dateFormat
                let first = copy.day(dates.lowerBound, format: format)
                let last = copy.day(dates.upperBound, format: format)
                Button { selection.dates = nil } label: { Label("\(first)–\(last)", systemImage: "xmark") }
                    .buttonStyle(BudgetChipStyle(selected: true))
                    .accessibilityIdentifier("journal-report-dates")
            }
        }
    }

    @ViewBuilder private var journalActions: some View {
        Button(copy("Filters", "Фильтры")) { showFilters = true }
            .buttonStyle(BudgetChipStyle(selected: selection.hasDetails))
            .accessibilityIdentifier("journal-filters")
        Menu {
            Picker(copy("Sort by", "Сортировка"), selection: sortBinding(\.recordSort, defaultValue: .date)) {
                ForEach(BudgetSort.records, id: \.self) { Text(copy.sort($0)).tag($0) }
            }
            Picker(copy("Direction", "Порядок"), selection: sortBinding(\.recordAscending, defaultValue: false)) {
                Text(copy("Ascending", "По возрастанию")).tag(true)
                Text(copy("Descending", "По убыванию")).tag(false)
            }
        } label: { Label(copy("Sort", "Сортировка"), systemImage: "arrow.up.arrow.down") }
        .buttonStyle(BudgetChipStyle())
        .accessibilityIdentifier("journal-sort")
        Button(copy("Categories", "Категории")) { showCategories = true }
            .buttonStyle(BudgetChipStyle())
    }

    private func sortBinding<Value>(_ path: WritableKeyPath<BudgetPreferences, Value?>, defaultValue: Value) -> Binding<Value> {
        Binding(get: { ledger.preferences[keyPath: path] ?? defaultValue }, set: { value in
            do { try budget.setPreference(path, to: value) }
            catch { failure = copy.validation(error) }
        })
    }

    private struct FileAction: Identifiable {
        let id = UUID()
        let action: BudgetFilesView.Action
    }

    private var fileScope: String {
        guard let origin = budget.workspace.origin, let account = budget.workspace.account else { return "guest" }
        return "\(origin.absoluteString)#\(account.id)"
    }

    private func clearCategory() {
        selection.categoryID = nil
        selection.includesDescendants = false
    }

    private func filter(_ caption: String, _ kind: TransactionKind?) -> some View {
        Button {
            selection.kind = kind
            clearCategory()
        } label: {
            if selection.kind == kind {
                Label { Text(caption) } icon: { BudgetIcon.checked.image }
            } else {
                Text(caption)
            }
        }
        .buttonStyle(BudgetChipStyle(selected: selection.kind == kind))
    }
}

private struct JournalFilterEditor: View {
    let copy: BudgetCopy
    let categories: [BudgetCategory]
    let mainCurrency: String
    let apply: (BudgetJournalFilter) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var filters: BudgetJournalFilter
    @State private var useDates: Bool
    @State private var from: Date
    @State private var through: Date
    @State private var useCreation: Bool
    @State private var creationFrom: Date
    @State private var creationThrough: Date
    @State private var minimum: String
    @State private var maximum: String
    @State private var failure: String?

    init(copy: BudgetCopy, categories: [BudgetCategory], mainCurrency: String, selection: BudgetJournalFilter,
         apply: @escaping (BudgetJournalFilter) -> Void) {
        self.copy = copy
        self.categories = categories
        self.mainCurrency = mainCurrency
        self.apply = apply
        _filters = State(initialValue: selection)
        _useDates = State(initialValue: selection.dates != nil)
        _from = State(initialValue: selection.dates.flatMap { ISODate.day($0.lowerBound) } ?? .now)
        _through = State(initialValue: selection.dates.flatMap { ISODate.day($0.upperBound) } ?? .now)
        _useCreation = State(initialValue: selection.created != nil)
        _creationFrom = State(initialValue: selection.created.flatMap { ISODate.day($0.lowerBound) } ?? .now)
        _creationThrough = State(initialValue: selection.created.flatMap { ISODate.day($0.upperBound) } ?? .now)
        _minimum = State(initialValue: selection.minimum.map { NSDecimalNumber(decimal: $0).stringValue } ?? "")
        _maximum = State(initialValue: selection.maximum.map { NSDecimalNumber(decimal: $0).stringValue } ?? "")
    }

    var body: some View {
        Form {
            Section(copy("Category and currency", "Категория и валюта")) {
                Picker(copy("Category", "Категория"), selection: $filters.categoryID) {
                    Text(copy("All categories", "Все категории")).tag(Optional<UUID>.none)
                    ForEach(categories.filter { filters.kind == nil || filters.kind == $0.kind }) { category in
                        Text(category.name).tag(Optional(category.id))
                    }
                }
                if filters.categoryID != nil { Toggle(copy("Include subcategories", "Включить подкатегории"), isOn: $filters.includesDescendants) }
                Picker(copy("Currency", "Валюта"), selection: $filters.currency) {
                    Text(copy("All currencies", "Все валюты")).tag(Optional<String>.none)
                    ForEach(BudgetLedger.supportedCurrencies, id: \.self) { Text($0).tag(Optional($0)) }
                }
            }
            Section(copy("Amount in \(mainCurrency)", "Сумма в \(mainCurrency)")) {
                TextField(copy("Minimum", "Минимум"), text: $minimum).decimalKeyboard()
                TextField(copy("Maximum", "Максимум"), text: $maximum).decimalKeyboard()
            }
            Section {
                dateRange(copy("Transaction dates", "Даты операций"), enabled: $useDates, start: $from, end: $through)
                dateRange(copy("Creation dates", "Даты создания"), enabled: $useCreation, start: $creationFrom, end: $creationThrough)
            }
            Section {
                Button(copy("Reset filters", "Сбросить фильтры")) { apply(BudgetJournalFilter()); dismiss() }
                if let failure { Text(failure).foregroundStyle(.red) }
            }
        }
        .navigationTitle(copy("Filters", "Фильтры"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(copy("Cancel", "Отмена")) { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button(copy("Apply", "Применить"), action: save) }
        }
    }

    @ViewBuilder private func dateRange(_ label: String, enabled: Binding<Bool>, start: Binding<Date>, end: Binding<Date>) -> some View {
        Toggle(label, isOn: enabled)
        if enabled.wrappedValue {
            DatePicker(copy("From", "С"), selection: start, displayedComponents: .date)
            DatePicker(copy("Through", "По"), selection: end, displayedComponents: .date)
        }
    }

    private func save() {
        func amount(_ text: String) throws -> Decimal? {
            let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
            guard !normalized.isEmpty else { return nil }
            guard normalized.range(of: #"^[0-9]+(\.[0-9]+)?$"#, options: .regularExpression) != nil,
                  let value = Decimal(string: normalized, locale: Locale(identifier: "en_US_POSIX")), !value.isNaN else {
                throw BudgetLedgerError.amount
            }
            return value
        }
        func bounds(_ start: Date, _ end: Date) throws -> ClosedRange<String> {
            let start = ISODate.string(start)
            let end = ISODate.string(end)
            guard start <= end else { throw BudgetLedgerError.date }
            return start...end
        }
        do {
            filters.minimum = try amount(minimum)
            filters.maximum = try amount(maximum)
            if let lower = filters.minimum, let upper = filters.maximum, lower > upper { throw BudgetLedgerError.amount }
            filters.dates = try useDates ? bounds(from, through) : nil
            filters.created = try useCreation ? bounds(creationFrom, creationThrough) : nil
            apply(filters)
            dismiss()
        } catch { failure = copy.validation(error) }
    }
}

struct BudgetDragItem: Codable, Transferable {
    enum Kind: String, Codable { case category, record }
    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: UTType(exportedAs: "io.github.kristallzero.openbudget.ledger-item"))
    }
    let kind: Kind
    let id: UUID
}

struct BudgetPlacementEditor: View {
    struct Option: Identifiable {
        let id: UUID
        let label: String
    }

    let copy: BudgetCopy
    let options: [Option]
    @Binding var place: BudgetPlacement

    var body: some View {
        Picker(copy("Position", "Позиция"), selection: $place) {
            Text(copy("At the end", "В конец")).tag(BudgetPlacement.end)
            ForEach(options) { option in
                Text(copy("Before \(option.label)", "Перед \(option.label)")).tag(BudgetPlacement.before(option.id))
                Text(copy("After \(option.label)", "После \(option.label)")).tag(BudgetPlacement.after(option.id))
            }
        }
    }
}

private struct TransactionMoveEditor: View {
    let row: BudgetTransaction
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let save: (String, BudgetPlacement) throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var date: Date
    @State private var placement = BudgetPlacement.end
    @State private var failure: String?

    init(row: BudgetTransaction, ledger: BudgetLedger, copy: BudgetCopy,
         save: @escaping (String, BudgetPlacement) throws -> Void) {
        self.row = row
        self.ledger = ledger
        self.copy = copy
        self.save = save
        _date = State(initialValue: ISODate.day(row.date) ?? .now)
    }

    var body: some View {
        Form {
            DatePicker(copy("Move to date", "Переместить на дату"), selection: $date, displayedComponents: .date)
                .onChange(of: date) { _, _ in placement = .end }
            BudgetPlacementEditor(copy: copy, options: ledger.transactions.filter { $0.id != row.id && $0.date == ISODate.string(date) }
                .map { .init(id: $0.id, label: $0.note.isEmpty ? "\($0.amount) \($0.currency)" : $0.note) }, place: $placement)
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(copy("Move transaction", "Переместить операцию"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(copy("Cancel", "Отмена")) { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button(copy("Move", "Переместить")) {
                    do { try save(ISODate.string(date), placement); dismiss() }
                    catch { failure = copy.validation(error) }
                }
            }
        }
    }
}

struct BudgetTransactionRow: View {
    let record: BudgetTransaction
    let ledger: BudgetLedger
    let copy: BudgetCopy
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        let income = record.kind == .income
        let amount = Decimal(string: record.amount, locale: Locale(identifier: "en_US_POSIX")) ?? 0
        HStack(alignment: .top, spacing: 10) {
            (income ? BudgetIcon.income : BudgetIcon.expense).image
                .foregroundStyle(income ? palette.income : palette.primary)
                .frame(width: 36, height: 36)
                .background(palette.selection.opacity(0.35), in: RoundedRectangle(cornerRadius: 10))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(ledger.categories.first { $0.id == record.categoryID }?.name ?? copy.kind(record.kind))
                    .font(.subheadline.weight(.medium))
                if !record.note.isEmpty {
                    Text(record.note).font(.caption).foregroundStyle(palette.muted)
                }
            }
            Spacer(minLength: 4)
            VStack(alignment: .trailing, spacing: 4) {
                Text((income ? "+" : "−") + copy.money(amount, record.currency))
                    .font(.subheadline.weight(.semibold)).monospacedDigit()
                    .foregroundStyle(income ? palette.income : palette.ink)
                if record.currency != ledger.preferences.mainCurrency {
                    let rate = record.savedRate(to: ledger.preferences.mainCurrency)
                    if rate == nil {
                        Text(copy("No saved rate", "Сохранённого курса нет")).font(.caption).foregroundStyle(palette.muted)
                    } else if record.isProvisionalRate(to: ledger.preferences.mainCurrency) {
                        Text(copy("Estimated conversion", "Предварительный пересчёт")).font(.caption).foregroundStyle(palette.muted)
                    }
                }
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
