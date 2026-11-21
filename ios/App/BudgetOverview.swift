import Charts
import OpenBudgetCore
import SwiftUI

struct BudgetOverview: View {
    private enum Period: CaseIterable {
        case month, year, all, custom
    }

    let ledger: BudgetLedger
    let copy: BudgetCopy
    let add: () -> Void
    let openJournal: (TransactionKind, UUID?, ClosedRange<String>?) -> Void
    let edit: (BudgetTransaction) -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var period = Period.month
    @State private var from = Date.now
    @State private var through = Date.now

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    var body: some View {
        let dates = reportDates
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
    }

    private func periodSelector(currency: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Menu {
                    ForEach(Period.allCases, id: \.self) { choice in
                        Button(periodTitle(choice)) { period = choice }
                    }
                } label: {
                    Label(periodTitle(period), systemImage: "chevron.down")
                }
                .buttonStyle(BudgetChipStyle(selected: true))
                Text(copy("Totals in \(currency)", "Итоги в \(currency)"))
                    .foregroundStyle(palette.muted).font(.subheadline)
            }
            if period == .custom {
                DatePicker(copy("From", "С"), selection: $from, in: ...through, displayedComponents: .date)
                DatePicker(copy("Through", "По"), selection: $through, in: from..., displayedComponents: .date)
            }
        }
    }

    private func periodTitle(_ value: Period) -> String {
        switch value {
        case .month: return Date.now.formatted(.dateTime.month(.wide).year().locale(copy.locale))
        case .year: return Date.now.formatted(.dateTime.year().locale(copy.locale))
        case .all: return copy("All time", "Всё время")
        case .custom: return copy("Custom period", "Выбранный период")
        }
    }

    private var reportDates: ClosedRange<String>? {
        let interval: DateInterval?
        switch period {
        case .month: interval = Calendar.current.dateInterval(of: .month, for: .now)
        case .year: interval = Calendar.current.dateInterval(of: .year, for: .now)
        case .all: return nil
        case .custom: return ISODate.string(from)...ISODate.string(through)
        }
        guard let interval, let lastDay = Calendar.current.date(byAdding: .day, value: -1, to: interval.end) else {
            return nil
        }
        return ISODate.string(interval.start)...ISODate.string(lastDay)
    }

    @ViewBuilder
    private func metrics(_ report: BudgetReport, dates: ClosedRange<String>?) -> some View {
        metric(copy("Income", "Доходы"), report.income, report.currency, palette.income) { openJournal(.income, nil, dates) }
        metric(copy("Expenses", "Расходы"), report.expense, report.currency, palette.expense) { openJournal(.expense, nil, dates) }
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
                        openJournal(.expense, category.key, dates)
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
        let days = report.dailyTotals.sorted { $0.key < $1.key }
        return BudgetPanel {
            Text(copy("Income and expenses", "Доходы и расходы")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if days.isEmpty {
                Text(copy("No activity in this period", "За период нет операций")).foregroundStyle(palette.muted)
            } else {
                Chart {
                    ForEach(days, id: \.key) { day in
                        if let date = ISODate.day(day.key) {
                            LineMark(x: .value(copy("Date", "Дата"), date),
                                     y: .value(copy("Amount", "Сумма"), NSDecimalNumber(decimal: day.value.income).doubleValue),
                                     series: .value(copy("Type", "Тип"), copy("Income", "Доходы")))
                                .foregroundStyle(palette.income)
                            LineMark(x: .value(copy("Date", "Дата"), date),
                                     y: .value(copy("Amount", "Сумма"), NSDecimalNumber(decimal: day.value.expense).doubleValue),
                                     series: .value(copy("Type", "Тип"), copy("Expenses", "Расходы")))
                                .foregroundStyle(palette.expense)
                        }
                    }
                }
                .frame(height: 156)
                .accessibilityLabel(copy("Daily income and expenses", "Доходы и расходы по дням"))
                HStack(spacing: 16) {
                    Label(copy("Income", "Доходы"), systemImage: "circle.fill").foregroundStyle(palette.income)
                    Label(copy("Expenses", "Расходы"), systemImage: "circle.fill").foregroundStyle(palette.expense)
                }
                .font(.caption)
            }
        }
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
