package io.github.kristallzero.openbudget

import java.math.BigDecimal
import java.time.LocalDate
import java.time.YearMonth
import org.json.JSONObject

enum class ReportPeriod { MONTH, YEAR, ALL, CUSTOM }

data class BudgetReportSelection(
    val mode: ReportPeriod,
    val reference: LocalDate,
    val from: LocalDate,
    val until: LocalDate,
) {
    internal fun bounds(): Pair<LocalDate?, LocalDate?> = when (mode) {
        ReportPeriod.MONTH -> YearMonth.from(reference).let { it.atDay(1) to it.atEndOfMonth() }
        ReportPeriod.YEAR -> reference.withDayOfYear(1) to reference.withDayOfYear(reference.lengthOfYear())
        ReportPeriod.CUSTOM -> from to until
        ReportPeriod.ALL -> null to null
    }

    internal fun toJson(): JSONObject = jsonObject(
        "mode" to mode.name, "reference" to reference.toString(), "from" to from.toString(), "until" to until.toString()
    )
}

internal fun JSONObject.toReportPeriod(): BudgetReportSelection? = runCatching {
    BudgetReportSelection(ReportPeriod.valueOf(getString("mode")), LocalDate.parse(getString("reference")),
        LocalDate.parse(getString("from")), LocalDate.parse(getString("until"))).also {
        require(it.from <= it.until && listOf(it.reference, it.from, it.until).all { date -> date.year in 1..9999 })
    }
}.getOrNull()

data class BudgetTotals(
    val income: BigDecimal = BigDecimal.ZERO,
    val expense: BigDecimal = BigDecimal.ZERO,
) {
    val net get() = income - expense
    fun add(type: String, amount: BigDecimal) =
        if (type == "income") copy(income = income + amount) else copy(expense = expense + amount)
}

data class BudgetPoint(val date: LocalDate, val totals: BudgetTotals)
data class BudgetCategoryTotal(val id: Long, val name: String, val totals: BudgetTotals, val directOnly: Boolean = false)

internal enum class BudgetReportInterval { DAY, WEEK, FORTNIGHT, MONTH, QUARTER, YEAR }

internal data class BudgetSeriesBucket(val start: LocalDate, val end: LocalDate, val totals: BudgetTotals)

data class BudgetReport(
    val currency: String,
    val totals: BudgetTotals,
    val missingCount: Int,
    val provisionalCount: Int,
    val originals: Map<String, BudgetTotals>,
    val series: List<BudgetPoint>,
    val categories: List<BudgetCategoryTotal>,
) {
    val income get() = totals.income
    val expense get() = totals.expense
    val net get() = totals.net
}

fun budgetReport(
    state: BudgetState,
    start: LocalDate? = null,
    end: LocalDate? = null,
    categoryId: Long? = null,
    level: Int = 1,
    type: String? = null,
): BudgetReport {
    val currency = state.account.preferences.currency
    val byId = state.categories.associateBy(BudgetCategory::id)
    val parents = state.categories.mapNotNullTo(mutableSetOf(), BudgetCategory::parentId)
    val groups = mutableMapOf<Long, Pair<Long, Boolean>?>()
    fun group(id: Long): Pair<Long, Boolean>? = groups.getOrPut(id) {
        val lineage = generateSequence(byId[id]) { byId[it.parentId] }.take(5).map { it.id }.toList()
        val rootIndex = if (categoryId == null) lineage.size else lineage.indexOf(categoryId)
        if (lineage.isEmpty() || rootIndex < 0) return@getOrPut null
        val index = rootIndex - level
        val groupId = lineage[index.coerceIn(0, lineage.lastIndex)]
        // A record assigned to a parent above the requested depth gets a direct-only row.
        groupId to (index < 0 && groupId in parents)
    }
    val originals = sortedMapOf<String, BudgetTotals>()
    val points = sortedMapOf<LocalDate, BudgetTotals>()
    val breakdown = mutableMapOf<Pair<Long, Boolean>, BudgetTotals>()
    var totals = BudgetTotals()
    var missing = 0
    var provisional = 0
    for (item in state.transactions) {
        if (type != null && item.type != type) continue
        val date = LocalDate.parse(item.date)
        if ((start != null && date < start) || (end != null && date > end)) continue
        val group = group(item.categoryId)
        if (categoryId != null && group == null) continue
        val original = item.amount.toBigDecimal()
        originals[item.currency] = (originals[item.currency] ?: BudgetTotals()).add(item.type, original)
        val conversion = item.conversion
        val converted = when {
            item.currency == currency -> original
            conversion?.target == currency && conversion.status != "missing" -> conversion.convertedAmount?.toBigDecimal()
            else -> null
        }
        if (converted == null) {
            missing++
            continue
        }
        if (conversion?.status == "provisional") provisional++
        totals = totals.add(item.type, converted)
        points[date] = (points[date] ?: BudgetTotals()).add(item.type, converted)
        if (group != null) breakdown[group] = (breakdown[group] ?: BudgetTotals()).add(item.type, converted)
    }
    return BudgetReport(currency, totals, missing, provisional, originals,
        points.map { (date, value) -> BudgetPoint(date, value) },
        breakdown.mapNotNull { (key, value) ->
            byId[key.first]?.let { BudgetCategoryTotal(it.id, it.name, value, directOnly = key.second) }
        }.sortedWith(compareByDescending<BudgetCategoryTotal> { it.totals.expense }.thenBy { it.name }),
    )
}

private val weekAnchor = LocalDate.of(1970, 1, 5)

internal fun reportBucketBounds(date: LocalDate, interval: BudgetReportInterval): Pair<LocalDate, LocalDate> {
    when (interval) {
        BudgetReportInterval.DAY -> return date to date
        BudgetReportInterval.WEEK, BudgetReportInterval.FORTNIGHT -> {
            val days = if (interval == BudgetReportInterval.WEEK) 7L else 14L
            val offset = date.toEpochDay() - weekAnchor.toEpochDay()
            val start = weekAnchor.plusDays(Math.floorDiv(offset, days) * days)
            return start to start.plusDays(days - 1)
        }
        BudgetReportInterval.MONTH, BudgetReportInterval.QUARTER, BudgetReportInterval.YEAR -> {
            val months = when (interval) {
                BudgetReportInterval.MONTH -> 1L
                BudgetReportInterval.QUARTER -> 3L
                else -> 12L
            }
            val startMonth = (date.monthValue - 1) / months * months + 1
            val start = LocalDate.of(date.year, startMonth.toInt(), 1)
            return start to start.plusMonths(months).minusDays(1)
        }
    }
}

internal fun budgetSeries(
    points: List<BudgetPoint>,
    interval: BudgetReportInterval,
    from: LocalDate?,
    until: LocalDate?,
): List<BudgetSeriesBucket> {
    val buckets = sortedMapOf<LocalDate, BudgetSeriesBucket>()
    for (point in points) {
        if (from != null && point.date < from || until != null && point.date > until) continue
        val (start, end) = reportBucketBounds(point.date, interval)
        val totals = buckets[start]?.totals ?: BudgetTotals()
        buckets[start] = BudgetSeriesBucket(
            from?.let { maxOf(start, it) } ?: start,
            until?.let { minOf(end, it) } ?: end,
            BudgetTotals(totals.income + point.totals.income, totals.expense + point.totals.expense),
        )
    }
    return buckets.values.toList()
}
