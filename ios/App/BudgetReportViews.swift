import Charts
import OpenBudgetCore
import SwiftUI

struct BudgetCategoryDetails: View {
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let dates: ClosedRange<String>?
    let openJournal: (BudgetJournalFilter) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var kind = TransactionKind.expense
    @State private var depth = 1
    @State private var branchID: UUID?

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    var body: some View {
        let branch = ledger.categories.first { $0.id == branchID && $0.kind == kind }
        let report = ledger.report(from: dates?.lowerBound, through: dates?.upperBound)
        let breakdown = ledger.categoryBreakdown(report, kind: kind, depth: depth, branch: branch?.id)
        let parentIDs = Set(ledger.categories.compactMap(\.parentID))

        BudgetReportScreen(copy: copy, dates: dates, dateFormat: ledger.preferences.dateFormat) {
            Picker(copy("Transaction type", "Тип операций"), selection: $kind) {
                Text(copy("Expenses", "Расходы")).tag(TransactionKind.expense)
                Text(copy("Income", "Доходы")).tag(TransactionKind.income)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("report-category-kind")
            ViewThatFits(in: .horizontal) {
                HStack { categoryControls(branch) }
                VStack(alignment: .leading) { categoryControls(branch) }
            }

            BudgetPanel {
                Text(branch?.name ?? copy("Category breakdown", "Разбивка по категориям"))
                    .font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("report-category-heading")
                Text(copy.money(breakdown.total, report.currency))
                    .font(.title2.weight(.semibold)).monospacedDigit()
                    .accessibilityIdentifier("report-category-total")

                if breakdown.items.isEmpty {
                    Text(copy("No converted transactions in these categories.", "В этих категориях нет операций с курсом."))
                        .foregroundStyle(palette.muted)
                } else {
                    Chart(breakdown.items) { item in
                        SectorMark(
                            angle: .value(copy("Amount", "Сумма"), NSDecimalNumber(decimal: item.amount).doubleValue),
                            innerRadius: .ratio(0.70), angularInset: 1
                        )
                        .foregroundStyle(by: .value(copy("Category", "Категория"), item.category.name))
                    }
                    .chartLegend(.hidden)
                    .frame(height: 220)
                    .accessibilityHidden(true)
                    ForEach(breakdown.items) { item in
                        categoryRow(item, directParent: !item.id.includesDescendants && parentIDs.contains(item.category.id),
                                    currency: report.currency)
                    }
                }

                if report.hasPrecisionLoss || breakdown.hasPrecisionLoss {
                    Text(copy("Some totals exceed the available decimal precision.", "Некоторые итоги превышают доступную точность."))
                        .font(.caption).foregroundStyle(palette.muted)
                }
                Button(copy("View transactions", "Показать операции")) {
                    showJournal(branch?.id, includesDescendants: branch != nil)
                }
                .buttonStyle(BudgetButtonStyle(fullWidth: true))
                .accessibilityIdentifier("report-category-journal")
            }
        }
        .navigationTitle(copy("Category report", "Отчёт по категориям"))
        .budgetInlineTitle()
        .onChange(of: kind) { _, _ in branchID = nil }
        .onChange(of: ledger.categories.map(\.id)) { _, ids in
            if let branchID, !ids.contains(branchID) { self.branchID = nil }
        }
    }

    @ViewBuilder
    private func categoryControls(_ branch: BudgetCategory?) -> some View {
        if let branch {
            Button(copy("All categories", "Все категории")) { branchID = nil }
                .buttonStyle(BudgetChipStyle())
                .accessibilityIdentifier("report-all-categories")
            if let parentID = branch.parentID {
                Button(copy("Parent category", "Родительская категория"), systemImage: "chevron.backward") {
                    branchID = parentID
                }
                .buttonStyle(BudgetChipStyle())
            }
        }
        Menu {
            ForEach(1...5, id: \.self) { level in
                Button {
                    depth = level
                } label: {
                    if depth == level {
                        Label(levelTitle(level), systemImage: "checkmark")
                    } else {
                        Text(levelTitle(level))
                    }
                }
                .accessibilityIdentifier("report-level-\(level)")
            }
        } label: {
            Label(levelTitle(depth), systemImage: "chevron.down")
        }
        .buttonStyle(BudgetChipStyle(selected: true))
        .accessibilityIdentifier("report-category-level")
    }

    private func levelTitle(_ level: Int) -> String { copy("Level \(level)", "Уровень \(level)") }

    private func categoryRow(_ item: BudgetCategoryAmount, directParent: Bool, currency: String) -> some View {
        Button {
            if item.id.includesDescendants {
                branchID = item.category.id
                depth = 1
            } else {
                showJournal(item.category.id, includesDescendants: false)
            }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.category.name)
                    if directParent {
                        Text(copy("Category only", "Только категория")).font(.caption).foregroundStyle(palette.muted)
                    }
                }
                Spacer(minLength: 12)
                Text(copy.money(item.amount, currency)).monospacedDigit()
                Image(systemName: "chevron.forward").font(.caption).foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(item.id.includesDescendants
            ? copy("Open this category branch", "Открыть ветку категории")
            : copy("Show transactions in this category", "Показать операции категории"))
        .accessibilityIdentifier("report-category-\(item.category.id.uuidString)")
    }

    private func showJournal(_ categoryID: UUID?, includesDescendants: Bool) {
        openJournal(BudgetJournalFilter(kind: kind, categoryID: categoryID,
                                       includesDescendants: includesDescendants, dates: dates))
    }
}

struct BudgetActivityDetails: View {
    let ledger: BudgetLedger
    let copy: BudgetCopy
    let dates: ClosedRange<String>?
    let defaultInterval: BudgetReportInterval
    let openJournal: (BudgetJournalFilter) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var selectedInterval: BudgetReportInterval?

    private var interval: BudgetReportInterval { selectedInterval ?? defaultInterval }

    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    var body: some View {
        let report = ledger.report(from: dates?.lowerBound, through: dates?.upperBound)
        let buckets = report.buckets(groupedBy: interval)
        BudgetReportScreen(copy: copy, dates: dates, dateFormat: ledger.preferences.dateFormat) {
            intervalSelector
            BudgetPanel {
                Text(copy("Income and expenses", "Доходы и расходы"))
                    .font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                BudgetActivityChart(buckets: buckets, copy: copy, height: 240)
            }

            if !buckets.isEmpty {
                BudgetPanel {
                    Text(copy("Values by period", "Значения по периодам"))
                        .font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(buckets) { bucket in
                            if let range = bucket.journalDates(within: dates) {
                                periodRow(bucket.totals, dates: range, currency: report.currency)
                            }
                        }
                    }
                }
            }
            Button(copy("Transactions in this period", "Операции за этот период")) {
                openJournal(BudgetJournalFilter(dates: dates))
            }
            .buttonStyle(BudgetButtonStyle(fullWidth: true))
            .accessibilityIdentifier("report-activity-journal")

            if report.hasPrecisionLoss || buckets.contains(where: { $0.totals.hasPrecisionLoss }) {
                Text(copy("Some totals exceed the available decimal precision.", "Некоторые итоги превышают доступную точность."))
                    .font(.caption).foregroundStyle(palette.muted)
            }
        }
        .navigationTitle(copy("Activity report", "Отчёт по операциям"))
        .budgetInlineTitle()
    }

    private var intervalSelector: some View {
        Menu {
            ForEach(BudgetReportInterval.allCases, id: \.self) { choice in
                Button {
                    selectedInterval = choice
                } label: {
                    if interval == choice {
                        Label(title(choice), systemImage: "checkmark")
                    } else {
                        Text(title(choice))
                    }
                }
                .accessibilityIdentifier("report-interval-\(choice.rawValue)")
            }
        } label: {
            Label(copy("Interval: \(title(interval))", "Интервал: \(title(interval))"), systemImage: "chevron.down")
        }
        .buttonStyle(BudgetChipStyle(selected: true))
        .accessibilityIdentifier("report-activity-interval")
    }

    private func title(_ interval: BudgetReportInterval) -> String {
        switch interval {
        case .day: copy("Day", "День")
        case .week: copy("Week", "Неделя")
        case .fortnight: copy("Fortnight", "Две недели")
        case .month: copy("Month", "Месяц")
        case .quarter: copy("Quarter", "Квартал")
        case .year: copy("Year", "Год")
        }
    }

    private func periodRow(_ totals: BudgetTotals, dates: ClosedRange<String>, currency: String) -> some View {
        Button {
            openJournal(BudgetJournalFilter(dates: dates))
        } label: {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(copy.reportDates(dates, dateFormat: ledger.preferences.dateFormat)).font(.headline)
                    Text(copy("Income: \(copy.money(totals.income, currency))", "Доходы: \(copy.money(totals.income, currency))"))
                        .foregroundStyle(palette.income)
                    Text(copy("Expenses: \(copy.money(totals.expense, currency))", "Расходы: \(copy.money(totals.expense, currency))"))
                        .foregroundStyle(palette.expense)
                }
                .monospacedDigit()
                Spacer(minLength: 12)
                Image(systemName: "chevron.forward").font(.caption).foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(copy("Show transactions in this period", "Показать операции за период"))
        .accessibilityIdentifier("report-period-\(dates.lowerBound)")
    }
}

struct BudgetActivityChart: View {
    let buckets: [BudgetReportBucket]
    let copy: BudgetCopy
    let height: CGFloat

    @Environment(\.colorScheme) private var scheme
    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    var body: some View {
        if buckets.isEmpty {
            Text(copy("No converted activity in this period.", "За период нет операций с курсом."))
                .foregroundStyle(palette.muted)
        } else {
            Chart {
                ForEach(buckets) { bucket in
                    if let date = ISODate.day(bucket.dates.lowerBound) {
                        LineMark(x: .value(copy("Date", "Дата"), date),
                                 y: .value(copy("Amount", "Сумма"), NSDecimalNumber(decimal: bucket.totals.income).doubleValue),
                                 series: .value(copy("Type", "Тип"), copy("Income", "Доходы")))
                            .foregroundStyle(palette.income).symbol(.circle)
                        LineMark(x: .value(copy("Date", "Дата"), date),
                                 y: .value(copy("Amount", "Сумма"), NSDecimalNumber(decimal: bucket.totals.expense).doubleValue),
                                 series: .value(copy("Type", "Тип"), copy("Expenses", "Расходы")))
                            .foregroundStyle(palette.expense).symbol(.square)
                    }
                }
            }
            .frame(height: height)
            .accessibilityLabel(copy("Income and expenses over time", "Доходы и расходы по периодам"))
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) { legend }
                VStack(alignment: .leading, spacing: 6) { legend }
            }
            .font(.caption)
        }
    }

    @ViewBuilder private var legend: some View {
        Label(copy("Income", "Доходы"), systemImage: "circle.fill").foregroundStyle(palette.income)
        Label(copy("Expenses", "Расходы"), systemImage: "square.fill").foregroundStyle(palette.expense)
    }
}

private struct BudgetReportScreen<Content: View>: View {
    let copy: BudgetCopy
    let dates: ClosedRange<String>?
    let dateFormat: String
    @ViewBuilder let content: () -> Content

    @Environment(\.colorScheme) private var scheme
    private var palette: BudgetPalette { BudgetPalette(dark: scheme == .dark) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(dates.map { copy.reportDates($0, dateFormat: dateFormat) } ?? copy("All time", "Всё время"))
                    .font(.subheadline).foregroundStyle(palette.muted)
                    .accessibilityIdentifier("report-date-range")
                content()
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .background(palette.surface)
        .foregroundStyle(palette.ink)
    }
}

private extension BudgetCopy {
    func reportDates(_ dates: ClosedRange<String>, dateFormat: String) -> String {
        let first = day(dates.lowerBound, format: dateFormat)
        if dates.lowerBound == dates.upperBound { return first }
        return "\(first) – \(day(dates.upperBound, format: dateFormat))"
    }
}
