import OpenBudgetCore
import SwiftUI

struct BudgetSettings: View {
    let budget: BudgetModel
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let accountAction: () -> Void
    let signInAgain: () -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var targetCurrency: String?
    @State private var currencyReview = false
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
            Section(copy("Main currency", "Основная валюта")) {
                Picker(copy("Totals currency", "Валюта итогов"), selection: currency) {
                    ForEach(BudgetLedger.supportedCurrencies, id: \.self) { Text($0).tag($0) }
                }
            }
            .listRowBackground(palette.card)
            if let failure { Text(failure).foregroundStyle(palette.expense) }
        }
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .confirmationDialog(copy("Change main currency?", "Изменить основную валюту?"), isPresented: $currencyReview, titleVisibility: .visible) {
            Button(copy("Apply", "Применить")) {
                if let targetCurrency { write(\.mainCurrency, targetCurrency) }
                targetCurrency = nil
            }
            Button(copy("Cancel", "Отмена"), role: .cancel) { targetCurrency = nil }
        } message: {
            if let targetCurrency, var candidate = budget.ledger {
                Text(reviewMessage(targetCurrency, candidate: &candidate))
            }
        }
    }

    private var currency: Binding<String> {
        Binding(get: { ledger.preferences.mainCurrency }, set: { choice in
            if choice != ledger.preferences.mainCurrency {
                targetCurrency = choice
                currencyReview = true
            }
        })
    }

    private func preference(_ field: WritableKeyPath<BudgetPreferences, String>) -> Binding<String> {
        Binding(get: { ledger.preferences[keyPath: field] }, set: { write(field, $0) })
    }

    private func write(_ field: WritableKeyPath<BudgetPreferences, String>, _ value: String) {
        do {
            try budget.apply { ledger in
                var preferences = ledger.preferences
                preferences[keyPath: field] = value
                try ledger.updatePreferences(preferences)
            }
            failure = nil
        } catch { failure = copy.validation(error) }
    }

    private func reviewMessage(_ currency: String, candidate: inout BudgetLedger) -> String {
        var preferences = candidate.preferences
        preferences.mainCurrency = currency
        do {
            try candidate.updatePreferences(preferences)
            let missing = candidate.report().missingCount
            return copy("Transactions without a rate to \(currency): \(missing). Original amounts are kept.",
                        "Операций без курса к \(currency): \(missing). Исходные суммы сохранятся.")
        } catch {
            return copy.validation(error)
        }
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
    @State private var deleting: BudgetCategory?
    @State private var failure: String?

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        let categories = budget.ledger?.categories.filter { $0.kind == kind } ?? []
        List {
            Picker(copy("Type", "Тип"), selection: $kind) {
                ForEach(TransactionKind.allCases, id: \.self) { type in
                    Text(copy.kind(type, plural: true)).tag(type)
                }
            }
            .pickerStyle(.segmented)
            .listRowBackground(palette.surface)
            Button(copy("Add category", "Добавить категорию")) { editing = Edit(existing: nil) }
                .buttonStyle(BudgetButtonStyle())
                .listRowBackground(palette.surface)
            if categories.isEmpty {
                Text(copy("No categories yet", "Пока нет категорий")).foregroundStyle(palette.muted)
            }
            ForEach(flatten(categories)) { entry in
                Button { editing = Edit(existing: entry.category) } label: {
                    Label { Text(entry.category.name) } icon: { BudgetIcon.category.image.foregroundStyle(palette.primary) }
                        .padding(.leading, CGFloat(entry.depth) * 16)
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .swipeActions {
                    Button(role: .destructive) { deleting = entry.category } label: { Label(copy("Delete", "Удалить"), systemImage: "trash") }
                }
                .contextMenu {
                    Button(copy("Edit or move", "Изменить или переместить")) { editing = Edit(existing: entry.category) }
                    Button(copy("Delete", "Удалить"), role: .destructive) { deleting = entry.category }
                }
                .listRowBackground(palette.card)
            }
        }
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationTitle(copy("Categories", "Категории"))
        .budgetInlineTitle()
        .sheet(item: $editing) { selection in
            NavigationStack { CategoryEditor(budget: budget, copy: copy, kind: kind, existing: selection.existing) }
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
        .alert(copy("Could not delete the category", "Не удалось удалить категорию"), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
    }

    private struct Entry: Identifiable {
        let category: BudgetCategory
        let depth: Int
        var id: UUID { category.id }
    }

    private func flatten(_ categories: [BudgetCategory]) -> [Entry] {
        let children = Dictionary(grouping: categories, by: \.parentID)
        func branch(_ parent: UUID?, depth: Int) -> [Entry] {
            (children[parent] ?? []).flatMap { [Entry(category: $0, depth: depth)] + branch($0.id, depth: depth + 1) }
        }
        return branch(nil, depth: 0)
    }
}
