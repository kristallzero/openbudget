import Charts
import OpenBudgetCore
import SwiftUI

struct BudgetOverview: View {
    private enum Details: Hashable { case categories, activity }

    let budget: BudgetModel
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let add: () -> Void
    let openJournal: (BudgetJournalFilter) -> Void
    let edit: (BudgetTransaction) -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var editingPeriod = false
    @State private var currencySettings = false
    @State private var details: Details?

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }
    private var period: BudgetReportPeriod {
        budget.workspace.reportPeriod ?? .current(timezone: ledger.preferences.timezone)
    }

    var body: some View {
        let dates = period.bounds
        let report = ledger.report(from: dates?.lowerBound, through: dates?.upperBound)
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                periodSelector(currency: report.currency)
                BudgetPanel(fill: report.net >= 0 ? palette.netCard : palette.expense) {
                    Text(copy("Net change", "Изменение баланса")).font(.subheadline)
                    Text(copy.money(report.net, report.currency))
                        .font(.largeTitle.weight(.semibold)).monospacedDigit()
                        .accessibilityIdentifier("budget-net")
                    Text(copy("Income minus expenses", "Доходы минус расходы")).font(.caption)
                }
                .foregroundStyle(palette.onNetCard)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 12) { metrics(report, dates: dates) }
                    VStack(spacing: 12) { metrics(report, dates: dates) }
                }
                Button(copy("Add transaction", "Добавить операцию"), action: add)
                    .buttonStyle(BudgetButtonStyle(fullWidth: true))
                    .accessibilityIdentifier("add-transaction")
                expenses(report, dates: dates)
                activity(report)
                conversionDetails(report)
                recentTransactions
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .background(palette.surface)
        .foregroundStyle(palette.ink)
        .navigationDestination(item: $details) { detail in
            switch detail {
            case .categories:
                BudgetCategoryDetails(ledger: ledger, copy: copy, dates: dates, openJournal: openJournal)
            case .activity:
                BudgetActivityDetails(ledger: ledger, copy: copy, dates: dates,
                                      defaultInterval: period.mode == .month ? .week : .month, openJournal: openJournal)
            }
        }
        .sheet(isPresented: $editingPeriod) {
            NavigationStack {
                BudgetReportPeriodEditor(copy: copy, period: period, apply: budget.workspace.setReportPeriod)
            }
        }
        .navigationDestination(isPresented: $currencySettings) {
            Form {
                BudgetMainCurrency(budget: budget, ledger: budget.ledger ?? ledger, copy: copy)
            }
            .navigationTitle(copy("Main currency", "Основная валюта"))
            .budgetInlineTitle()
        }
    }

    private func periodSelector(currency: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack { periodActions(currency) }
            VStack(alignment: .leading) { periodActions(currency) }
        }
    }

    @ViewBuilder private func periodActions(_ currency: String) -> some View {
        Button { editingPeriod = true } label: {
            Label(periodTitle, systemImage: "chevron.down")
        }
        .buttonStyle(BudgetChipStyle(selected: true))
        .accessibilityIdentifier("overview-period")
        Button(copy("Totals in \(currency)", "Итоги в \(currency)")) { currencySettings = true }
            .buttonStyle(BudgetChipStyle())
            .accessibilityLabel(copy("Totals in \(copy.locale.localizedString(forCurrencyCode: currency) ?? currency)",
                                     "Итоги в валюте \(copy.locale.localizedString(forCurrencyCode: currency) ?? currency)"))
    }

    private var periodTitle: String {
        switch period.mode {
        case .month:
            let day = period.bounds.flatMap { ISODate.day($0.lowerBound) } ?? .now
            return day.formatted(.dateTime.month(.wide).year().locale(copy.locale))
        case .year: return String(period.year)
        case .all: return copy("All time", "Всё время")
        case .custom:
            return period.bounds.map { copy.reportDates($0, dateFormat: ledger.preferences.dateFormat) } ??
                copy("Custom range", "Произвольный период")
        }
    }

    @ViewBuilder
    private func metrics(_ report: BudgetReport, dates: ClosedRange<String>?) -> some View {
        metric(copy("Income", "Доходы"), report.income, report.currency, palette.income) { openJournal(BudgetJournalFilter(kind: .income, dates: dates)) }
        metric(copy("Expenses", "Расходы"), report.expense, report.currency, palette.expense) { openJournal(BudgetJournalFilter(kind: .expense, dates: dates)) }
    }

    private func metric(_ title: String, _ total: Decimal, _ currency: String, _ color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            BudgetPanel {
                Text(title).font(.subheadline).foregroundStyle(palette.muted)
                Text(copy.money(total, currency))
                    .font(.title3.weight(.semibold)).monospacedDigit().foregroundStyle(color)
                Text(copy("This period", "За период")).font(.caption).foregroundStyle(palette.muted)
            }
        }
        .buttonStyle(.plain)
    }

    private func expenses(_ report: BudgetReport, dates: ClosedRange<String>?) -> some View {
        let names = Dictionary(uniqueKeysWithValues: ledger.categories.map { ($0.id, $0.name) })
        let categories = report.categoryTotals.filter { $0.value.expense > 0 }.sorted { left, right in
            if left.value.expense != right.value.expense { return left.value.expense > right.value.expense }
            return left.key.uuidString < right.key.uuidString
        }
        return BudgetPanel {
            Text(copy("Expenses by category", "Расходы по категориям")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            detailsButton(.categories, id: "overview-category-details")
            if categories.isEmpty {
                Text(copy("No converted expenses in this period", "За период нет расходов с курсом"))
                    .foregroundStyle(palette.muted)
            } else {
                Chart(categories, id: \.key) { category in
                    SectorMark(angle: .value(copy("Amount", "Сумма"), NSDecimalNumber(decimal: category.value.expense).doubleValue),
                               innerRadius: .ratio(0.70), angularInset: 1)
                        .foregroundStyle(by: .value(copy("Category", "Категория"), names[category.key] ?? category.key.uuidString))
                }
                .chartLegend(.hidden)
                .frame(height: 200)
                .accessibilityHidden(true)
                ForEach(categories, id: \.key) { category in
                    Button {
                        openJournal(BudgetJournalFilter(kind: .expense, categoryID: category.key, dates: dates))
                    } label: {
                        LabeledContent(names[category.key] ?? copy("Category", "Категория"),
                            value: copy.money(category.value.expense, report.currency))
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: 44)
                }
            }
        }
    }

    private func activity(_ report: BudgetReport) -> some View {
        BudgetPanel {
            Text(copy("Income and expenses", "Доходы и расходы")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            detailsButton(.activity, id: "overview-activity-details")
            BudgetActivityChart(buckets: report.buckets(groupedBy: .day), copy: copy, height: 156)
        }
    }

    private func detailsButton(_ page: Details, id: String) -> some View {
        Button(copy("View details", "Подробнее")) { details = page }
            .buttonStyle(BudgetChipStyle())
            .accessibilityIdentifier(id)
    }

    @ViewBuilder
    private func conversionDetails(_ report: BudgetReport) -> some View {
        if !report.originals.isEmpty {
            BudgetPanel {
                Text(copy("Original currencies", "Исходные валюты")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                if report.missingCount > 0 {
                    Text(copy("Without an exchange rate: \(report.missingCount)", "Без курса: \(report.missingCount)"))
                        .foregroundStyle(palette.muted)
                }
                if report.provisionalCount > 0 {
                    Text(copy("Estimated conversions: \(report.provisionalCount)", "Предварительные пересчёты: \(report.provisionalCount)"))
                        .foregroundStyle(palette.muted)
                }
                if report.hasPrecisionLoss {
                    Text(copy("Some totals exceed the available decimal precision.", "Некоторые итоги превышают доступную точность."))
                        .foregroundStyle(palette.muted)
                }
                ForEach(report.originals.keys.sorted(), id: \.self) { currency in
                    if let totals = report.originals[currency] {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(currency).font(.headline)
                            Text(copy("Income \(copy.money(totals.income, currency))", "Доходы \(copy.money(totals.income, currency))"))
                            Text(copy("Expenses \(copy.money(totals.expense, currency))", "Расходы \(copy.money(totals.expense, currency))"))
                        }
                    }
                }
            }
        }
    }

    private var recentTransactions: some View {
        BudgetPanel {
            Text(copy("Recent transactions", "Последние операции")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if ledger.transactions.isEmpty {
                Text(copy("No transactions yet", "Пока нет операций")).foregroundStyle(palette.muted)
            }
            ForEach(ledger.transactions.sorted { $0.date > $1.date }.prefix(5)) { record in
                Button { edit(record) } label: {
                    BudgetTransactionRow(record: record, ledger: ledger, copy: copy)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

private struct BudgetReportPeriodEditor: View {
    let copy: BudgetCopy
    let apply: (BudgetReportPeriod) throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var draft: BudgetReportPeriod
    @State private var year: String
    @State private var from: Date
    @State private var through: Date
    @State private var failure: String?

    init(copy: BudgetCopy, period: BudgetReportPeriod, apply: @escaping (BudgetReportPeriod) throws -> Void) {
        self.copy = copy
        self.apply = apply
        _draft = State(initialValue: period)
        _year = State(initialValue: String(period.year))
        _from = State(initialValue: ISODate.day(period.from) ?? .now)
        _through = State(initialValue: ISODate.day(period.through) ?? .now)
    }

    var body: some View {
        Form {
            Section(copy("Range", "Диапазон")) {
                ForEach(BudgetReportPeriod.Mode.allCases, id: \.self) { mode in
                    Button { draft.mode = mode } label: {
                        HStack {
                            Text(modeName(mode))
                            Spacer()
                            if draft.mode == mode { Image(systemName: "checkmark").accessibilityHidden(true) }
                        }
                    }
                    .accessibilityAddTraits(draft.mode == mode ? .isSelected : [])
                }
            }
            if draft.mode == .month || draft.mode == .year {
                Section {
                    if draft.mode == .month {
                        Picker(copy("Month", "Месяц"), selection: $draft.month) {
                            ForEach(1...12, id: \.self) { month in
                                let date = DateComponents(calendar: Calendar(identifier: .gregorian), year: 2024, month: month, day: 15).date
                                Text(date?.formatted(.dateTime.month(.wide).locale(copy.locale)) ?? String(month)).tag(month)
                            }
                        }
                    }
                    TextField(copy("Year", "Год"), text: $year).decimalKeyboard()
                }
            }
            if draft.mode == .custom {
                DatePicker(copy("From", "С"), selection: $from, displayedComponents: .date)
                DatePicker(copy("Through", "По"), selection: $through, displayedComponents: .date)
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(copy("Report period", "Период отчёта"))
        .budgetInlineTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(copy("Cancel", "Отмена")) { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button(copy("Apply", "Применить"), action: confirm)
                    .accessibilityIdentifier("report-period-apply")
            }
        }
    }

    private func modeName(_ mode: BudgetReportPeriod.Mode) -> String {
        switch mode {
        case .month: copy("Month", "Месяц")
        case .year: copy("Year", "Год")
        case .custom: copy("Custom range", "Произвольный период")
        case .all: copy("All time", "Всё время")
        }
    }

    private func confirm() {
        if draft.mode == .year || draft.mode == .month { draft.year = Int(year) ?? 0 }
        draft.from = ISODate.string(from)
        draft.through = ISODate.string(through)
        do {
            guard draft.isValid else { throw BudgetLedgerError.date }
            try apply(draft)
            dismiss()
        } catch { failure = copy.validation(error) }
    }
}
