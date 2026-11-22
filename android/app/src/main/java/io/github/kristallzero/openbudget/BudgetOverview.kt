package io.github.kristallzero.openbudget

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.key
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import java.math.BigDecimal
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter

@Composable
internal fun OverviewScreen(
    state: BudgetState,
    onNew: () -> Unit,
    onJournal: (JournalFilter) -> Unit,
    onCurrency: () -> Unit,
    onEdit: (BudgetTransaction) -> Unit,
    onCategoryReport: (JournalFilter) -> Unit,
    onSeriesReport: (JournalFilter, BudgetReportInterval) -> Unit,
    onPeriod: (BudgetReportSelection) -> Unit,
    updateVersion: String?,
    onOpenRelease: () -> Unit,
    onDismissUpdate: () -> Unit,
) {
    val t = LocalBudgetCopy.current
    val preferences = state.account.preferences
    val today = budgetToday(preferences)
    val period = state.reportPeriod ?: BudgetReportSelection(
        ReportPeriod.MONTH, today, today.withDayOfMonth(1), today,
    )
    var periodOpen by rememberSaveable(state.reportWorkspace) { mutableStateOf(false) }
    val (start, end) = period.bounds()
    val report = remember(state.transactions, state.categories, preferences, start, end) { budgetReport(state, start, end) }
    val names = remember(state.categories) { state.categories.associate { it.id to it.name } }
    val recent = remember(state.transactions) {
        state.transactions.sortedWith(compareByDescending(BudgetTransaction::date)
            .thenBy(BudgetTransaction::position).thenBy(BudgetTransaction::id)).take(5)
    }
    val filter = JournalFilter(from = start?.toString().orEmpty(), until = end?.toString().orEmpty())
    val daily = remember(report.series) { budgetSeries(report.series, BudgetReportInterval.DAY, start, end) }
    val income = budgetIncome()
    val expense = budgetExpense()
    val netColor = if (report.net.signum() < 0) expense else income
    val netInk = if (LocalBudgetDark.current) MaterialTheme.colorScheme.background else Color.White

    fun monthLabel(month: YearMonth) = month.format(DateTimeFormatter.ofPattern("LLLL yyyy", t.locale))
        .replaceFirstChar { it.titlecase(t.locale) }
    val periodLabel = when (period.mode) {
        ReportPeriod.MONTH -> monthLabel(YearMonth.from(period.reference))
        ReportPeriod.YEAR -> period.reference.year.toString()
        ReportPeriod.ALL -> t("All time", "Всё время")
        ReportPeriod.CUSTOM -> t("Custom period", "Выбранный период")
    }

    LazyColumn(
        Modifier.fillMaxSize().testTag("overview-screen"),
        contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (updateVersion != null) item(key = "application-update") {
            BudgetUpdateBanner(updateVersion, onOpenRelease, onDismissUpdate)
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                FilterChip(
                    selected = true, onClick = { periodOpen = true }, label = { Text(periodLabel) },
                    modifier = Modifier.testTag("report-period"),
                )
                FilterChip(
                    selected = false, onClick = onCurrency, label = { Text(t("Totals in ${report.currency}", "Итоги в ${report.currency}")) },
                    modifier = Modifier.testTag("report-currency"),
                )
            }
        }
        item {
            BudgetPanel(Modifier.testTag("report-net"), color = netColor, contentColor = netInk) {
                Text(t("Net change", "Изменение баланса"), style = MaterialTheme.typography.titleSmall)
                Text(t.money(report.net, report.currency), style = MaterialTheme.typography.headlineLarge)
            }
        }
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                BudgetPanel(Modifier.weight(1f).testTag("report-income").clickable { onJournal(filter.copy(type = "income")) }) {
                    MutedText(t("Income", "Доходы"))
                    Text(t.money(report.income, report.currency), color = income, style = MaterialTheme.typography.headlineSmall)
                }
                BudgetPanel(Modifier.weight(1f).testTag("report-expenses").clickable { onJournal(filter.copy(type = "expense")) }) {
                    MutedText(t("Expenses", "Расходы"))
                    Text(t.money(report.expense, report.currency), color = expense, style = MaterialTheme.typography.headlineSmall)
                }
            }
        }
        if (report.missingCount > 0 || report.provisionalCount > 0) item {
            BudgetPanel(Modifier.testTag("report-rate-status")) {
                if (report.missingCount > 0) {
                    MutedText(t("Without an exchange rate: ${report.missingCount}", "Без курса: ${report.missingCount}"))
                }
                if (report.provisionalCount > 0) {
                    MutedText(t("Estimated conversions: ${report.provisionalCount}", "Предварительные пересчёты: ${report.provisionalCount}"))
                }
            }
        }
        item {
            Button(onNew, Modifier.fillMaxWidth().testTag("new-transaction")) { Text(t("New transaction", "Новая операция")) }
        }
        item {
            BudgetPanel(Modifier.testTag("report-categories")) {
                SectionTitle(t("Expenses by category", "Расходы по категориям"))
                TextButton(onClick = { onCategoryReport(filter) }, modifier = Modifier.testTag("category-report-details")) {
                    Text(t("View details", "Подробнее"))
                }
                ExpenseChart(report, onCategory = { onJournal(filter.copy(type = "expense", categoryId = it)) })
            }
        }
        item {
            BudgetPanel(Modifier.testTag("report-series")) {
                SectionTitle(t("Income and expenses", "Доходы и расходы"))
                TextButton(
                    onClick = {
                        onSeriesReport(filter, if (period.mode == ReportPeriod.MONTH) BudgetReportInterval.WEEK else BudgetReportInterval.MONTH)
                    }, modifier = Modifier.testTag("series-report-details"),
                ) { Text(t("View details", "Подробнее")) }
                SeriesChart(daily, report.currency, preferences) { bucket ->
                    onJournal(filter.copy(from = bucket.start.toString(), until = bucket.end.toString()))
                }
            }
        }
        if (report.originals.isNotEmpty()) item {
            var open by rememberSaveable { mutableStateOf(false) }
            BudgetPanel {
                TextButton(onClick = { open = !open }, modifier = Modifier.testTag("report-original-currencies")) {
                    Text(t("Original currencies", "Исходные валюты"))
                }
                if (open) report.originals.toSortedMap().forEach { (currency, totals) ->
                    Text("$currency · +${t.money(totals.income, currency)}  −${t.money(totals.expense, currency)}")
                }
            }
        }
        item { SectionTitle(t("Recent transactions", "Последние операции")) }
        if (recent.isEmpty()) item { MutedText(t("No transactions yet", "Пока нет операций")) }
        items(recent, key = { it.id }) { transaction ->
            TransactionRow(transaction, names[transaction.categoryId].orEmpty(), preferences, onClick = { onEdit(transaction) })
        }
    }

    if (periodOpen) key(state.reportWorkspace) {
        var picked by rememberSaveable { mutableStateOf(period.mode) }
        var month by rememberSaveable { mutableStateOf(YearMonth.from(period.reference).toString()) }
        var year by rememberSaveable { mutableStateOf(period.reference.year.toString()) }
        var from by rememberSaveable { mutableStateOf(period.from.toString()) }
        var until by rememberSaveable { mutableStateOf(period.until.toString()) }
        val chosenYear = year.toIntOrNull()?.takeIf { it in 1..9999 }
        val chosenMonth = YearMonth.parse(month)
        AlertDialog(
            onDismissRequest = { periodOpen = false }, title = { Text(t("Reporting period", "Период отчёта")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BudgetChoice(t("Period", "Период"), "report-period-choice", picked,
                        ReportPeriod.entries.map { it to when (it) {
                            ReportPeriod.MONTH -> t("Month", "Месяц")
                            ReportPeriod.YEAR -> t("Year", "Год")
                            ReportPeriod.ALL -> t("All time", "Всё время")
                            ReportPeriod.CUSTOM -> t("Custom period", "Выбранный период")
                        } }) { picked = it }
                    if (picked == ReportPeriod.MONTH) {
                        Text(monthLabel(chosenMonth))
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            TextButton(onClick = { month = chosenMonth.minusMonths(1).toString() },
                                enabled = chosenMonth > YearMonth.of(1, 1), modifier = Modifier.testTag("previous-report-month")) {
                                Text(t("Previous", "Предыдущий"))
                            }
                            TextButton(onClick = { month = chosenMonth.plusMonths(1).toString() },
                                enabled = chosenMonth < YearMonth.of(9999, 12), modifier = Modifier.testTag("next-report-month")) {
                                Text(t("Next", "Следующий"))
                            }
                        }
                    }
                    if (picked == ReportPeriod.YEAR) {
                        BudgetField(year, { year = it.filter { digit -> digit in '0'..'9' }.take(4) },
                            t("Year", "Год"), "report-year",
                            options = androidx.compose.foundation.text.KeyboardOptions(
                                keyboardType = androidx.compose.ui.text.input.KeyboardType.Number))
                    }
                    if (picked == ReportPeriod.CUSTOM) {
                        BudgetDate(from, t("From", "С"), "report-start", preferences, { from = it })
                        BudgetDate(until, t("To", "По"), "report-end", preferences, { until = it })
                    }
                }
            },
            confirmButton = { TextButton(onClick = {
                val reference = when (picked) {
                    ReportPeriod.MONTH -> chosenMonth.atDay(1)
                    ReportPeriod.YEAR -> LocalDate.of(requireNotNull(chosenYear), 1, 1)
                    else -> period.reference
                }
                val startDate = if (picked == ReportPeriod.CUSTOM) LocalDate.parse(from) else period.from
                val endDate = if (picked == ReportPeriod.CUSTOM) LocalDate.parse(until) else period.until
                onPeriod(BudgetReportSelection(picked, reference, startDate, endDate))
                periodOpen = false
            }, enabled = when (picked) {
                ReportPeriod.CUSTOM -> from <= until
                ReportPeriod.YEAR -> chosenYear != null
                else -> true
            }, modifier = Modifier.testTag("apply-report-period")) { Text(t("Apply", "Применить")) } },
            dismissButton = { TextButton(onClick = { periodOpen = false }) { Text(t("Cancel", "Отмена")) } },
        )
    }
}

@Composable
private fun ExpenseChart(report: BudgetReport, onCategory: (Long) -> Unit) {
    val t = LocalBudgetCopy.current
    val categories = report.categories.filter { it.totals.expense.signum() > 0 }.sortedByDescending { it.totals.expense }
    if (categories.isEmpty()) {
        MutedText(t("No expenses in this period", "Нет расходов за этот период"))
        return
    }
    val colors = reportCategoryColors()
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        CategoryDonut(categories.map { it.totals.expense }, report.currency, colors)
        categories.forEachIndexed { index, category ->
            Row(
                Modifier.fillMaxWidth().clickable { onCategory(category.id) }.heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(10.dp).background(colors[index % colors.size], RoundedCornerShape(3.dp)))
                Text(category.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Text(t.money(category.totals.expense, report.currency), style = MaterialTheme.typography.bodyMedium)
                BudgetIcon(BudgetIconKind.NEXT)
            }
        }
    }
}

@Composable
internal fun reportCategoryColors(): List<Color> = if (LocalBudgetDark.current) {
    listOf(Color(0xFF9BD3FF), Color(0xFFC6BEFF), Color(0xFF83DEB3), Color(0xFFFFD18D), Color(0xFFF6A5CA))
} else {
    listOf(Color(0xFF367BA7), Color(0xFF8D76D1), Color(0xFF3A9B74), Color(0xFFC18A32), Color(0xFFBA6392))
}

@Composable
internal fun CategoryDonut(amounts: List<BigDecimal>, currency: String, colors: List<Color>) {
    val t = LocalBudgetCopy.current
    val total = amounts.fold(BigDecimal.ZERO, BigDecimal::add)
    Box(Modifier.fillMaxWidth().height(162.dp), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(144.dp)) {
            var angle = -90f
            val inset = 10.dp.toPx()
            amounts.forEachIndexed { index, amount ->
                val sweep = (amount.toDouble() / total.toDouble() * 360).toFloat()
                drawArc(colors[index % colors.size], angle, sweep, false, Offset(inset, inset),
                    Size(size.width - 2 * inset, size.height - 2 * inset), style = Stroke(20.dp.toPx()))
                angle += sweep
            }
        }
        Text(t.money(total, currency), style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
internal fun SeriesChart(
    buckets: List<BudgetSeriesBucket>,
    currency: String,
    preferences: BudgetPreferences,
    expanded: Boolean = false,
    onBucket: (BudgetSeriesBucket) -> Unit,
) {
    val t = LocalBudgetCopy.current
    if (buckets.isEmpty()) {
        MutedText(if (expanded) t("No totals available for this period", "Нет сумм за этот период")
            else t("No transactions in this period", "Нет операций за этот период"))
        return
    }
    val ratio = buckets.maxOf { maxOf(it.totals.income, it.totals.expense) }.toDouble().coerceAtLeast(0.01)
    val chartHeight = if (expanded) 172 else 94
    val income = budgetIncome()
    val expense = budgetExpense()
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Text(t("Income", "Доходы"), color = income, style = MaterialTheme.typography.labelLarge)
        Text(t("Expenses", "Расходы"), color = expense, style = MaterialTheme.typography.labelLarge)
    }
    LazyRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
        items(buckets, key = { it.start.toString() }) { point ->
            val label = t.date(point.start.toString(), preferences.dateFormat)
            Column(
                Modifier.width(if (expanded) 107.dp else 86.dp).clickable(
                    onClickLabel = t("View transactions for $label", "Операции за $label"),
                ) { onBucket(point) }.padding(4.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(Modifier.height((chartHeight + 10).dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.Bottom) {
                    Box(Modifier.width(16.dp).height((point.totals.income.toDouble() / ratio * chartHeight).dp).background(income, RoundedCornerShape(4.dp)))
                    Box(Modifier.width(16.dp).height((point.totals.expense.toDouble() / ratio * chartHeight).dp).background(expense, RoundedCornerShape(4.dp)))
                }
                Text(label, style = MaterialTheme.typography.labelSmall)
                Text("+" + t.money(point.totals.income, currency), color = income, style = MaterialTheme.typography.labelSmall)
                Text("−" + t.money(point.totals.expense, currency), color = expense, style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}
