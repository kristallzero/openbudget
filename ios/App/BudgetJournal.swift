import OpenBudgetCore
import SwiftUI

struct BudgetJournalFilter {
    var kind: TransactionKind?
    var categoryID: UUID?
    var includesDescendants = false
    var dates: ClosedRange<String>?
    var search = ""
}

struct BudgetJournal: View {
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let add: () -> Void
    let edit: (BudgetTransaction) -> Void
    let budget: BudgetModel
    @Binding var selection: BudgetJournalFilter
    @Environment(\.colorScheme) private var scheme
    @State private var oldestFirst = false
    @State private var files: FileAction?
    @State private var showCategories = false
    @State private var deleting: BudgetTransaction?
    @State private var failure: String?

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    var body: some View {
        let categoryIDs = selection.categoryID.map { id in
            selection.includesDescendants ? ledger.categoryBranch(id: id) : Set([id])
        }
        let rows = ledger.transactions.filter { record in
            (selection.kind == nil || record.kind == selection.kind)
                && (categoryIDs?.contains(record.categoryID) ?? true)
                && (selection.dates?.contains(record.date) ?? true)
                && (selection.search.isEmpty || record.note.localizedCaseInsensitiveContains(selection.search))
        }
        let byDay = Dictionary(grouping: rows, by: \.date)
        List {
            controls
                .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 8, trailing: 20))
                .listRowSeparator(.hidden)
                .listRowBackground(palette.surface)
            if byDay.isEmpty {
                Text(copy("No transactions", "Нет операций"))
                    .foregroundStyle(palette.muted)
                    .listRowBackground(palette.surface)
                    .listRowSeparator(.hidden)
            }
            ForEach(byDay.keys.sorted(by: oldestFirst ? (<) : (>)), id: \.self) { day in
                Section {
                    ForEach(byDay[day] ?? []) { row in
                        Button {
                            edit(row)
                        } label: {
                            BudgetTransactionRow(record: row, ledger: ledger, copy: copy)
                                .padding(16)
                                .background(palette.card, in: RoundedRectangle(cornerRadius: 18))
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("journal-record-\(row.id.uuidString)")
                        .swipeActions {
                            Button(role: .destructive) { deleting = row } label: { Label(copy("Delete", "Удалить"), systemImage: "trash") }
                        }
                        .contextMenu {
                            Button(copy("Edit", "Изменить")) { edit(row) }
                            Button(copy("Delete", "Удалить"), role: .destructive) { deleting = row }
                        }
                        .listRowInsets(EdgeInsets(top: 5, leading: 20, bottom: 5, trailing: 20))
                        .listRowSeparator(.hidden)
                        .listRowBackground(palette.surface)
                    }
                } header: {
                    Text(copy.day(day, format: ledger.preferences.dateFormat))
                        .font(.subheadline).foregroundStyle(palette.muted)
                        .padding(.vertical, 4)
                }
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
        .alert(copy("Could not delete the transaction", "Не удалось удалить операцию"), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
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
            HStack {
                Button(copy(oldestFirst ? "Date ↑" : "Date ↓", oldestFirst ? "Дата ↑" : "Дата ↓")) { oldestFirst.toggle() }
                    .buttonStyle(BudgetChipStyle())
                Button(copy("Categories", "Категории")) { showCategories = true }
                    .buttonStyle(BudgetChipStyle())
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
                    } else if rate?.date != record.date {
                        Text(copy("Estimated conversion", "Предварительный пересчёт")).font(.caption).foregroundStyle(palette.muted)
                    }
                }
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
