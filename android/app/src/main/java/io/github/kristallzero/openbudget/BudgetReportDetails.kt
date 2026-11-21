package io.github.kristallzero.openbudget

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import java.time.LocalDate

@Composable
internal fun CategoryReportScreen(state: BudgetState, period: JournalFilter, onJournal: (JournalFilter) -> Unit) {
    val t = LocalBudgetCopy.current
    val preferences = state.account.preferences
    var type by rememberSaveable { mutableStateOf("expense") }
    var level by rememberSaveable { mutableStateOf(1) }
    var selectedId by rememberSaveable { mutableStateOf<Long?>(null) }
    val categories = remember(state.categories) { state.categories.associateBy(BudgetCategory::id) }
    val branches = remember(state.categories) { state.categories.mapNotNullTo(mutableSetOf(), BudgetCategory::parentId) }
    val selected = categories[selectedId]?.takeIf { it.type == type }
    val scoped = period.copy(type = type, categoryId = selected?.id)
    val report = remember(state.transactions, state.categories, preferences.currency, period, selected?.id, level, type) {
        budgetReport(state, period.from.takeIf(String::isNotEmpty)?.let(LocalDate::parse),
            period.until.takeIf(String::isNotEmpty)?.let(LocalDate::parse), selected?.id, level, type)
    }
    val rows = remember(report.categories, type) {
        report.categories.map { row -> row to if (type == "income") row.totals.income else row.totals.expense }
            .filter { (_, amount) -> amount.signum() > 0 }
            .sortedByDescending { (_, amount) -> amount }
    }
    val colors = reportCategoryColors()
    val total = if (type == "income") report.income else report.expense

    LazyColumn(
        Modifier.fillMaxSize().testTag("category-report-screen"),
        contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            BudgetPanel {
                MutedText(t.reportRange(period.from, period.until, preferences.dateFormat))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (kind in listOf("expense", "income")) {
                        FilterChip(
                            selected = type == kind, onClick = { type = kind; selectedId = null },
                            label = { Text(t.type(kind)) }, modifier = Modifier.testTag("category-report-type-$kind"),
                        )
                    }
                }
                BudgetChoice(t("Category level", "Уровень категории"), "category-report-level", level,
                    (1..5).map { it to t("Level $it", "Уровень $it") }) { level = it }
                if (selected != null) {
                    val parent = categories[selected.parentId]
                    TextButton(onClick = { selectedId = parent?.id; level = 1 }, modifier = Modifier.testTag("category-report-parent")) {
                        Text(parent?.name ?: t("All categories", "Все категории"))
                    }
                }
                SectionTitle(selected?.name ?: t("All categories", "Все категории"))
                if (rows.isNotEmpty()) CategoryDonut(rows.map { it.second }, report.currency, colors)
                else {
                    Text(t.money(total, report.currency), style = MaterialTheme.typography.titleLarge)
                    MutedText(if (type == "income") t("No income totals available", "Нет сумм доходов")
                        else t("No expense totals available", "Нет сумм расходов"))
                }
                ReportRates(report)
                if (total.signum() > 0 || report.missingCount > 0) {
                    Button(onClick = { onJournal(scoped) }, modifier = Modifier.fillMaxWidth().testTag("category-report-journal")) {
                        Text(t("View transactions", "Показать операции"))
                    }
                }
            }
        }
        items(rows.size, key = { index -> "${rows[index].first.id}:${rows[index].first.directOnly}" }) { index ->
            val (row, amount) = rows[index]
            val label = if (row.directOnly) t("${row.name} · Category only", "${row.name} · Только категория") else row.name
            val canDrill = !row.directOnly && row.id in branches
            BudgetPanel {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).background(colors[index % colors.size], RoundedCornerShape(3.dp)))
                    Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    Text(t.money(amount, report.currency), style = MaterialTheme.typography.bodyMedium)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (canDrill) TextButton(onClick = { selectedId = row.id; level = 1 },
                        modifier = Modifier.testTag("category-report-branch-${row.id}")) {
                        Text(t("Open branch", "Открыть ветку"))
                    }
                    TextButton(onClick = { onJournal(scoped.copy(categoryId = row.id, categorySubtree = !row.directOnly)) },
                        modifier = Modifier.testTag("category-report-row-${row.id}-${row.directOnly}")) {
                        Text(t("View transactions", "Показать операции"))
                    }
                }
            }
        }
    }
}

@Composable
internal fun SeriesReportScreen(
    state: BudgetState,
    period: JournalFilter,
    initialInterval: BudgetReportInterval,
    onJournal: (JournalFilter) -> Unit,
) {
    val t = LocalBudgetCopy.current
    val preferences = state.account.preferences
    var interval by rememberSaveable { mutableStateOf(initialInterval) }
    val from = period.from.takeIf(String::isNotEmpty)?.let(LocalDate::parse)
    val until = period.until.takeIf(String::isNotEmpty)?.let(LocalDate::parse)
    val report = remember(state.transactions, state.categories, preferences.currency, from, until) {
        budgetReport(state, from, until)
    }
    val buckets = remember(report.series, interval, from, until) { budgetSeries(report.series, interval, from, until) }
    val options = listOf(
        BudgetReportInterval.DAY to t("Day", "День"),
        BudgetReportInterval.WEEK to t("Week", "Неделя"),
        BudgetReportInterval.FORTNIGHT to t("Fortnight", "Две недели"),
        BudgetReportInterval.MONTH to t("Month", "Месяц"),
        BudgetReportInterval.QUARTER to t("Quarter", "Квартал"),
        BudgetReportInterval.YEAR to t("Year", "Год"),
    )
    val openBucket: (BudgetSeriesBucket) -> Unit = {
        onJournal(period.copy(from = it.start.toString(), until = it.end.toString()))
    }
    LazyColumn(
        Modifier.fillMaxSize().testTag("series-report-screen"),
        contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            BudgetPanel {
                MutedText(t.reportRange(period.from, period.until, preferences.dateFormat))
                BudgetChoice(t("Interval", "Интервал"), "series-report-interval", interval, options) { interval = it }
                SeriesChart(buckets, report.currency, preferences, expanded = true, onBucket = openBucket)
                ReportRates(report)
            }
        }
        item {
            BudgetPanel {
                SectionTitle(t("Totals for the period", "Итоги за период"))
                ReportValues(report.totals, report.currency)
                if (buckets.isNotEmpty() || report.missingCount > 0) {
                    Button(onClick = { onJournal(period) }, modifier = Modifier.fillMaxWidth().testTag("series-report-journal")) {
                        Text(t("View transactions", "Показать операции"))
                    }
                }
            }
        }
        if (buckets.isNotEmpty()) item { SectionTitle(t("Values by period", "Значения по периодам")) }
        items(buckets, key = { it.start.toString() }) { bucket ->
            BudgetPanel(Modifier.clickable(
                onClickLabel = t("View transactions", "Показать операции"), onClick = { openBucket(bucket) },
            ).heightIn(min = 48.dp).testTag("series-report-bucket-${bucket.start}")) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(t.reportRange(bucket.start.toString(), bucket.end.toString(), preferences.dateFormat),
                        Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    BudgetIcon(BudgetIconKind.NEXT)
                }
                ReportValues(bucket.totals, report.currency)
            }
        }
    }
}

@Composable
private fun ReportValues(totals: BudgetTotals, currency: String) {
    val t = LocalBudgetCopy.current
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            MutedText(t("Income", "Доходы"))
            Text(t.money(totals.income, currency), color = budgetIncome())
        }
        Column(Modifier.weight(1f)) {
            MutedText(t("Expenses", "Расходы"))
            Text(t.money(totals.expense, currency), color = budgetExpense())
        }
    }
}

@Composable
private fun ReportRates(report: BudgetReport) {
    val t = LocalBudgetCopy.current
    if (report.missingCount > 0) MutedText(t("Without an exchange rate: ${report.missingCount}", "Без курса: ${report.missingCount}"))
    if (report.provisionalCount > 0) {
        MutedText(t("Estimated conversions: ${report.provisionalCount}", "Предварительные пересчёты: ${report.provisionalCount}"))
    }
}

private fun BudgetCopy.reportRange(from: String, until: String, format: String): String = when {
    from.isEmpty() && until.isEmpty() -> invoke("All time", "Всё время")
    from == until -> date(from, format)
    else -> "${date(from, format)} – ${date(until, format)}"
}
