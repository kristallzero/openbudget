import OpenBudgetCore
import SwiftUI

struct TransactionEditor: View {
    let budget: BudgetModel
    let copy: BudgetCopy
    let record: BudgetTransaction?
    let defaultDay: String
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var kind: TransactionKind
    @State private var amount: String
    @State private var currency: String
    @State private var categoryID: UUID?
    @State private var date: Date
    @State private var note: String
    @State private var rate = ""
    @State private var showRate = false
    @State private var createCategory = false
    @State private var discard = false
    @State private var confirmCurrency = false
    @State private var failure: String?

    init(budget: BudgetModel, copy: BudgetCopy, record: BudgetTransaction?) {
        self.budget = budget
        self.copy = copy
        self.record = record
        let defaultDay = BudgetReportPeriod.current(timezone: budget.ledger?.preferences.timezone).through
        self.defaultDay = defaultDay
        _kind = State(initialValue: record?.kind ?? .expense)
        _amount = State(initialValue: record?.amount ?? "")
        _currency = State(initialValue: record?.currency ?? budget.ledger?.preferences.mainCurrency ?? "USD")
        _categoryID = State(initialValue: record?.categoryID)
        _date = State(initialValue: ISODate.day(record?.date ?? defaultDay) ?? .now)
        _note = State(initialValue: record?.note ?? "")
    }

    private var mainCurrency: String { budget.ledger?.preferences.mainCurrency ?? "USD" }
    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }
    private var changed: Bool {
        amount != (record?.amount ?? "") || note != (record?.note ?? "") || !rate.isEmpty ||
        currency != (record?.currency ?? mainCurrency) || categoryID != record?.categoryID ||
        kind != (record?.kind ?? .expense) || ISODate.string(date) != (record?.date ?? defaultDay)
    }

    var body: some View {
        let title = record == nil ? copy("New transaction", "Новая операция") : copy("Edit transaction", "Изменить операцию")
        Form {
            if record == nil {
                Section {
                    Picker(copy("Type", "Тип"), selection: $kind) {
                        ForEach(TransactionKind.allCases, id: \.self) { value in
                            Text(copy.kind(value)).tag(value)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: kind) { _, _ in categoryID = nil }
                }
                .listRowBackground(palette.surface)
            }
            Section(copy("Transaction details", "Данные операции")) {
                HStack(alignment: .firstTextBaseline) {
                    TextField(copy("Amount", "Сумма"), text: $amount)
                        .decimalKeyboard()
                        .accessibilityIdentifier("transaction-amount")
                    Picker(copy("Currency", "Валюта"), selection: $currency) {
                        ForEach(BudgetLedger.supportedCurrencies, id: \.self) { Text($0).tag($0) }
                    }
                    .labelsHidden()
                    .accessibilityLabel(copy("Currency", "Валюта"))
                    .accessibilityIdentifier("transaction-currency")
                    .onChange(of: currency) { _, _ in
                        rate = ""
                        showRate = false
                    }
                }
                Picker(copy("Category", "Категория"), selection: $categoryID) {
                    Text(copy("Choose a category", "Выберите категорию")).tag(Optional<UUID>.none)
                    ForEach((budget.ledger?.categories ?? []).filter { $0.kind == kind }) { category in
                        Text(category.name).tag(Optional(category.id))
                    }
                }
                .accessibilityIdentifier("transaction-category")
                Button(copy("Create category", "Создать категорию")) { createCategory = true }
                    .accessibilityIdentifier("transaction-new-category")
                DatePicker(copy("Transaction date", "Дата операции"), selection: $date, displayedComponents: .date)
                TextField(copy("Description", "Описание"), text: $note, axis: .vertical)
                    .lineLimit(1...4)
                    .accessibilityIdentifier("transaction-note")
                Text(copy("Up to 128 characters", "До 128 символов"))
                    .font(.caption).foregroundStyle(palette.muted)
                if currency != mainCurrency {
                    if showRate {
                        TextField(copy("Exchange rate to \(mainCurrency)", "Курс к \(mainCurrency)"), text: $rate)
                            .decimalKeyboard()
                    }
                    Button(showRate ? copy("Use available rate", "Использовать доступный курс") : copy("Set exchange rate", "Указать курс")) {
                        showRate.toggle()
                        if !showRate { rate = "" }
                    }
                }
            }
            .listRowBackground(palette.card)
            Section {
                Button(copy("Save transaction", "Сохранить операцию"), action: requestSave)
                    .buttonStyle(BudgetButtonStyle(fullWidth: true))
                    .accessibilityIdentifier("save-transaction")
            }
            .listRowBackground(palette.surface)
            if let failure {
                Text(failure).foregroundStyle(palette.expense)
                    .accessibilityIdentifier("transaction-validation")
            }
        }
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationTitle(title)
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(copy("Cancel", "Отмена")) {
                    if changed { discard = true }
                    else { dismiss() }
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(copy("Save", "Сохранить"), action: requestSave)
                    .accessibilityIdentifier("transaction-toolbar-save")
            }
        }
        .interactiveDismissDisabled(changed)
        .sheet(isPresented: $createCategory) {
            NavigationStack {
                CategoryEditor(budget: budget, copy: copy, kind: kind) { categoryID = $0 }
            }
        }
        .confirmationDialog(copy("Discard transaction changes?", "Отменить изменения операции?"), isPresented: $discard, titleVisibility: .visible) {
            Button(copy("Discard changes", "Отменить изменения"), role: .destructive) { dismiss() }
            Button(copy("Keep editing", "Продолжить редактирование"), role: .cancel) {}
        }
        .confirmationDialog(copy("Change transaction currency?", "Изменить валюту операции?"), isPresented: $confirmCurrency, titleVisibility: .visible) {
            Button(copy("Save change", "Сохранить изменение"), action: save)
            Button(copy("Cancel", "Отмена"), role: .cancel) {}
        } message: {
            Text(copy("The amount will use \(currency).", "Валюта суммы изменится на \(currency)."))
        }
    }

    private func requestSave() {
        if let record, record.currency != currency { confirmCurrency = true }
        else { save() }
    }

    private func save() {
        do {
            guard let categoryID else { throw BudgetLedgerError.missingCategory }
            let draft = BudgetTransaction(
                id: record?.id ?? UUID(), categoryID: categoryID, kind: kind, amount: amount,
                currency: currency, date: ISODate.string(date), note: note,
                rate: showRate && currency != mainCurrency && !rate.trimmingCharacters(in: .whitespaces).isEmpty ? rate : nil
            )
            try budget.apply { try $0.saveTransaction(draft) }
            dismiss()
        } catch {
            failure = copy.validation(error)
        }
    }
}

struct CategoryEditor: View {
    let budget: BudgetModel
    let copy: BudgetCopy
    let kind: TransactionKind
    var existing: BudgetCategory?
    var saved: ((UUID) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var name = ""
    @State private var parentID: UUID?
    @State private var failure: String?

    var body: some View {
        let palette = BudgetPalette(dark: scheme == .dark)
        let branch = existing.flatMap { budget.ledger?.categoryBranch(id: $0.id) } ?? []
        Form {
            TextField(copy("Category name", "Название категории"), text: $name)
                .accessibilityIdentifier("category-name")
            Picker(copy("Parent category", "Родительская категория"), selection: $parentID) {
                Text(copy("Top level", "Верхний уровень")).tag(Optional<UUID>.none)
                ForEach((budget.ledger?.categories ?? []).filter { $0.kind == kind && !branch.contains($0.id) }) { category in
                    Text(category.name).tag(Optional(category.id))
                }
            }
            if let failure { Text(failure).foregroundStyle(palette.expense) }
        }
        .onAppear {
            name = existing?.name ?? ""
            parentID = existing?.parentID
        }
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .navigationTitle(existing == nil ? copy("Create category", "Создать категорию") : copy("Edit category", "Изменить категорию"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(copy("Cancel", "Отмена")) { dismiss() }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(copy("Save", "Сохранить")) {
                    do {
                        let category = BudgetCategory(id: existing?.id ?? UUID(), name: name, kind: kind, parentID: parentID)
                        try budget.apply { try $0.saveCategory(category) }
                        saved?(category.id)
                        dismiss()
                    } catch { failure = copy.validation(error) }
                }
                .accessibilityIdentifier("save-category")
            }
        }
    }
}
