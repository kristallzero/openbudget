import OpenBudgetCore
import SwiftUI

struct BudgetSettings: View {
    let budget: BudgetModel
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let accountAction: () -> Void
    let signInAgain: () -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var failure: String?

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        Form {
            Section(copy("Account", "Аккаунт")) {
                if let account = budget.workspace.account {
                    BudgetAccountSettings(account: account, workspace: budget.workspace, copy: copy, signInAgain: signInAgain)
                    Button(copy.syncStatus(budget.workspace.status), action: accountAction)
                        .accessibilityIdentifier("settings-sync-status")
                } else {
                    Text(copy("Your budget is stored on this device.", "Бюджет хранится на этом устройстве."))
                        .foregroundStyle(palette.muted)
                    Button(copy("Sign in", "Войти"), action: accountAction)
                        .buttonStyle(BudgetButtonStyle(fullWidth: true))
                        .accessibilityIdentifier("settings-sign-in")
                }
            }
            .listRowBackground(palette.card)
            Section(copy("Appearance and language", "Оформление и язык")) {
                Picker(copy("Theme", "Тема"), selection: preference(\.theme)) {
                    Text(copy("Light", "Светлая")).tag("light")
                    Text(copy("Dark", "Тёмная")).tag("dark")
                    Text(copy("System", "Системная")).tag("system")
                }
                .pickerStyle(.segmented)
                Picker(copy("Language", "Язык"), selection: preference(\.language)) {
                    Text("English").tag("en")
                    Text("Русский").tag("ru")
                }
                Picker(copy("Date format", "Формат даты"), selection: preference(\.dateFormat)) {
                    ForEach(["DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"], id: \.self) { pattern in
                        Text(copy.day("2026-11-14", format: pattern)).tag(pattern)
                    }
                }
            }
            .listRowBackground(palette.card)
            BudgetMainCurrency(budget: budget, ledger: ledger, copy: copy)
            Section(copy("About", "О приложении")) {
                let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0"
                LabeledContent("OpenBudget", value: version)
                    .accessibilityIdentifier("installed-version")
            }
            .listRowBackground(palette.card)
            if let failure { Text(failure).foregroundStyle(palette.expense) }
        }
        .scrollContentBackground(.hidden)
        .background(palette.surface)
    }

    private func preference(_ field: WritableKeyPath<BudgetPreferences, String>) -> Binding<String> {
        Binding(get: { ledger.preferences[keyPath: field] }, set: { write(field, $0) })
    }

    private func write(_ field: WritableKeyPath<BudgetPreferences, String>, _ value: String) {
        do {
            try budget.setPreference(field, to: value)
            failure = nil
        } catch { failure = copy.validation(error) }
    }

}

struct BudgetMainCurrency: View {
    private struct Target: Identifiable { let id: String }

    let budget: BudgetModel
    let ledger: BudgetLedger
    let copy: BudgetCopy
    @Environment(\.colorScheme) private var scheme
    @State private var target: Target?

    var body: some View {
        Section(copy("Main currency", "Основная валюта")) {
            Picker(copy("Totals currency", "Валюта итогов"), selection: Binding(get: { ledger.preferences.mainCurrency }, set: { choice in
                if choice != ledger.preferences.mainCurrency { target = Target(id: choice) }
            })) {
                ForEach(BudgetLedger.supportedCurrencies, id: \.self) { Text($0).tag($0) }
            }
            .accessibilityIdentifier("reporting-currency")
        }
        .listRowBackground(BudgetPalette(dark: scheme == .dark).card)
        .sheet(item: $target) { target in
            NavigationStack { CurrencyReviewEditor(budget: budget, copy: copy, target: target.id) }
        }
    }
}

private struct CurrencyReviewEditor: View {
    let budget: BudgetModel
    let copy: BudgetCopy
    let target: String
    @Environment(\.dismiss) private var dismiss
    @State private var rates: [UUID: String] = [:]
    @State private var approved: Set<UUID> = []
    @State private var permitMissing = false
    @State private var failure: String?

    var body: some View {
        let preview = try? budget.ledger?.reviewMainCurrency(target, manualRates: rates)
        let rows = preview?.rows ?? (try? budget.ledger?.reviewMainCurrency(target))?.rows ?? []
        Form {
            Section(copy("Review conversion to \(target)", "Пересчёт в \(target)")) {
                if rows.isEmpty { Text(copy("There are no transactions to convert.", "Нет операций для пересчёта.")) }
                ForEach(rows) { row in
                    VStack(alignment: .leading, spacing: 8) {
                        if !row.note.isEmpty { Text(row.note).font(.headline) }
                        Text(copy.day(row.date, format: budget.ledger?.preferences.dateFormat ?? "DD.MM.YYYY")).font(.caption)
                        let original = Decimal(string: row.originalAmount, locale: Locale(identifier: "en_US_POSIX")) ?? 0
                        LabeledContent(copy("Original", "Исходная сумма"), value: copy.money(original, row.source))
                        LabeledContent(copy("Converted", "Пересчёт"), value: row.amount.map { copy.money($0, target) } ??
                                       copy("Missing rate", "Нет курса"))
                        if row.source != target {
                            TextField(copy("Exchange rate", "Курс"), text: rateBinding(row.id))
                                .decimalKeyboard()
                            if let rate = row.rate {
                                Text(copy("Proposed rate \(rate.rate) · \(rate.date)", "Предлагаемый курс \(rate.rate) · \(rate.date)"))
                                    .font(.caption)
                            }
                        }
                        if row.requiresApproval {
                            Toggle(copy("Approve replacement for manual rate", "Подтвердить замену ручного курса"),
                                   isOn: approvalBinding(row.id))
                        }
                    }
                }
            }
            if let preview, preview.missing > 0 {
                Section {
                    Toggle(copy("Apply with \(preview.missing) missing rates", "Применить без \(preview.missing) курсов"), isOn: $permitMissing)
                } footer: {
                    Text(copy("Original amounts are kept. Conversions appear when rates become available.",
                              "Исходные суммы сохранятся. Пересчёт появится, когда будут доступны курсы."))
                }
            }
            if preview == nil { Text(copy("Check the entered exchange rates.", "Проверьте введённые курсы.")).foregroundStyle(.red) }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(copy("Change main currency", "Изменить основную валюту"))
        .budgetInlineTitle()
        .onChange(of: preview?.rows) { old, new in
            let previous = Dictionary(uniqueKeysWithValues: (old ?? []).map { ($0.id, $0) })
            let reviewed = (new ?? []).filter { previous[$0.id] == $0 }.map(\.id)
            approved.formIntersection(reviewed)
            if Set((old ?? []).filter { $0.amount == nil }.map(\.id)) != Set((new ?? []).filter { $0.amount == nil }.map(\.id)) {
                permitMissing = false
            }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(copy("Cancel", "Отмена")) { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button(copy("Apply", "Применить")) {
                    guard let preview else { return }
                    do { try budget.apply { try $0.applyMainCurrency(preview, approved: approved, allowMissing: permitMissing) }; dismiss() }
                    catch { failure = copy.validation(error) }
                }
                .disabled(preview.map { value in
                    (value.missing > 0 && !permitMissing) || value.rows.contains { $0.requiresApproval && !approved.contains($0.id) }
                } ?? true)
            }
        }
    }

    private func rateBinding(_ id: UUID) -> Binding<String> {
        Binding(get: { rates[id] ?? "" }, set: { value in
            rates[id] = value.isEmpty ? nil : value
            approved.remove(id)
            permitMissing = false
        })
    }

    private func approvalBinding(_ id: UUID) -> Binding<Bool> {
        Binding(get: { approved.contains(id) }, set: { accepted in
            if accepted { approved.insert(id) } else { approved.remove(id) }
        })
    }
}

struct BudgetCategories: View {
    private struct Edit: Identifiable {
        let id = UUID()
        let existing: BudgetCategory?
    }

    let budget: BudgetModel
    let copy: BudgetCopy
    @Environment(\.colorScheme) private var scheme
    @State private var kind = TransactionKind.expense
    @State private var editing: Edit?
    @State private var moving: BudgetCategory?
    @State private var deleting: BudgetCategory?
    @State private var failure: String?

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        let categories = budget.ledger.map(flatten) ?? []
        List {
            Picker(copy("Type", "Тип"), selection: $kind) {
                ForEach(TransactionKind.allCases, id: \.self) { type in
                    Text(copy.kind(type, plural: true)).tag(type)
                }
            }
            .pickerStyle(.segmented)
            .listRowBackground(palette.surface)
            Menu {
                Picker(copy("Sort by", "Сортировка"), selection: sortBinding(\.categorySort, defaultValue: .manual)) {
                    ForEach(BudgetSort.categories, id: \.self) { Text(copy.sort($0)).tag($0) }
                }
                Picker(copy("Direction", "Порядок"), selection: sortBinding(\.categoryAscending, defaultValue: true)) {
                    Text(copy("Ascending", "По возрастанию")).tag(true)
                    Text(copy("Descending", "По убыванию")).tag(false)
                }
            } label: { Label(copy("Sort", "Сортировка"), systemImage: "arrow.up.arrow.down") }
            .accessibilityIdentifier("category-sort")
            .listRowBackground(palette.surface)
            Button(copy("Add category", "Добавить категорию")) { editing = Edit(existing: nil) }
                .buttonStyle(BudgetButtonStyle())
                .listRowBackground(palette.surface)
            if categories.isEmpty {
                Text(copy("No categories yet", "Пока нет категорий")).foregroundStyle(palette.muted)
            }
            ForEach(categories) { entry in categoryRow(entry, palette: palette) }
        }
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationTitle(copy("Categories", "Категории"))
        .budgetInlineTitle()
        .sheet(item: $editing) { selection in
            NavigationStack { CategoryEditor(budget: budget, copy: copy, kind: kind, existing: selection.existing) }
        }
        .sheet(item: $moving) { row in
            if let ledger = budget.ledger {
                NavigationStack {
                    CategoryMoveEditor(row: row, ledger: ledger, copy: copy) { parent, placement in
                        try budget.moveCategory(row.id, under: parent, placement: placement)
                    }
                }
            }
        }
        .confirmationDialog(copy("Delete category?", "Удалить категорию?"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { category in
            Button(copy("Delete", "Удалить"), role: .destructive) {
                do { try budget.apply { $0.deleteCategory(id: category.id) } }
                catch { failure = copy.validation(error) }
            }
            Button(copy("Cancel", "Отмена"), role: .cancel) {}
        } message: { category in
            if let ledger = budget.ledger {
                let branch = ledger.categoryBranch(id: category.id)
                let records = ledger.transactions.filter { branch.contains($0.categoryID) }.count
                Text(copy("Categories to delete: \(branch.count). Transactions to delete: \(records).",
                          "Будет удалено категорий: \(branch.count). Операций: \(records)."))
            }
        }
        .alert(copy("Could not update categories", "Не удалось изменить категории"), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
    }

    @ViewBuilder private func categoryRow(_ entry: Entry, palette: BudgetPalette) -> some View {
        let row = entry.category
        let button = Button { editing = Edit(existing: row) } label: {
            Label { Text(row.name) } icon: { BudgetIcon.category.image.foregroundStyle(palette.primary) }
                .padding(.leading, CGFloat(entry.depth) * 16)
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAction(named: Text(copy("Move category", "Переместить категорию"))) { moving = row }
        .swipeActions {
            Button(role: .destructive) { deleting = row } label: { Label(copy("Delete", "Удалить"), systemImage: "trash") }
        }
        .contextMenu {
            Button(copy("Edit", "Изменить")) { editing = Edit(existing: row) }
            Button(copy("Move", "Переместить")) { moving = row }
            Button(copy("Delete", "Удалить"), role: .destructive) { deleting = row }
        }
        .listRowBackground(palette.card)
        if (budget.ledger?.preferences.categorySort ?? .manual) == .manual {
            button.draggable(BudgetDragItem(kind: .category, id: row.id))
                .dropDestination(for: BudgetDragItem.self) { items, _ in
                    guard let item = items.first, item.kind == .category, item.id != row.id else { return false }
                    let place: BudgetPlacement = budget.ledger?.preferences.categoryAscending == false ? .after(row.id) : .before(row.id)
                    do { try budget.moveCategory(item.id, under: row.parentID, placement: place); return true }
                    catch { failure = copy.validation(error); return false }
                }
        } else { button }
    }

    private func sortBinding<Value>(_ path: WritableKeyPath<BudgetPreferences, Value?>, defaultValue: Value) -> Binding<Value> {
        Binding(get: { budget.ledger?.preferences[keyPath: path] ?? defaultValue }, set: { value in
            do { try budget.setPreference(path, to: value) }
            catch { failure = copy.validation(error) }
        })
    }

    private struct Entry: Identifiable {
        let category: BudgetCategory
        let depth: Int
        var id: UUID { category.id }
    }

    private func flatten(_ ledger: BudgetLedger) -> [Entry] {
        let children = Dictionary(grouping: ledger.categories.filter { $0.kind == kind }, by: \.parentID)
        func branch(_ parent: UUID?, depth: Int) -> [Entry] {
            ledger.orderedCategorySiblings(children[parent] ?? []).flatMap {
                [Entry(category: $0, depth: depth)] + branch($0.id, depth: depth + 1)
            }
        }
        return branch(nil, depth: 0)
    }
}

private struct CategoryMoveEditor: View {
    let row: BudgetCategory
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let save: (UUID?, BudgetPlacement) throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var parent: UUID?
    @State private var placement = BudgetPlacement.end
    @State private var failure: String?

    init(row: BudgetCategory, ledger: BudgetLedger, copy: BudgetCopy, save: @escaping (UUID?, BudgetPlacement) throws -> Void) {
        self.row = row
        self.ledger = ledger
        self.copy = copy
        self.save = save
        _parent = State(initialValue: row.parentID)
    }

    var body: some View {
        let branch = ledger.categoryBranch(id: row.id)
        Form {
            Picker(copy("Parent category", "Родительская категория"), selection: $parent) {
                Text(copy("Top level", "Верхний уровень")).tag(Optional<UUID>.none)
                ForEach(ledger.categories.filter { $0.kind == row.kind && !branch.contains($0.id) }) { category in
                    Text(category.name).tag(Optional(category.id))
                }
            }
            .onChange(of: parent) { _, _ in placement = .end }
            BudgetPlacementEditor(copy: copy, options: ledger.categories.filter { $0.id != row.id && $0.kind == row.kind && $0.parentID == parent }
                .map { .init(id: $0.id, label: $0.name) }, place: $placement)
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(copy("Move category", "Переместить категорию"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(copy("Cancel", "Отмена")) { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button(copy("Move", "Переместить")) {
                    do { try save(parent, placement); dismiss() }
                    catch { failure = copy.validation(error) }
                }
            }
        }
    }
}
