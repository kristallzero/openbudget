package io.github.kristallzero.openbudget

import java.math.BigDecimal
import java.time.LocalDate

data class BudgetTotals(
    val income: BigDecimal = BigDecimal.ZERO,
    val expense: BigDecimal = BigDecimal.ZERO,
) {
    val net get() = income - expense
    fun add(type: String, amount: BigDecimal) =
        if (type == "income") copy(income = income + amount) else copy(expense = expense + amount)
}

data class BudgetPoint(val date: LocalDate, val totals: BudgetTotals)
data class BudgetCategoryTotal(val id: Long, val name: String, val totals: BudgetTotals)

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
): BudgetReport {
    val currency = state.account.preferences.currency
    val byId = state.categories.associateBy(BudgetCategory::id)
    val directParents = HashMap<Long, Long?>()
    fun group(id: Long): Long? = directParents.getOrPut(id) {
        var current = byId[id] ?: return@getOrPut null
        repeat(5) {
            if (current.id == categoryId || current.parentId == categoryId) return@getOrPut current.id
            current = byId[current.parentId] ?: return@getOrPut null
        }
        null
    }
    val originals = sortedMapOf<String, BudgetTotals>()
    val points = sortedMapOf<LocalDate, BudgetTotals>()
    val breakdown = mutableMapOf<Long, BudgetTotals>()
    var totals = BudgetTotals()
    var missing = 0
    var provisional = 0
    for (item in state.transactions) {
        val date = LocalDate.parse(item.date)
        if ((start != null && date < start) || (end != null && date > end)) continue
        val groupId = group(item.categoryId)
        if (categoryId != null && groupId == null) continue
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
        if (groupId != null) breakdown[groupId] = (breakdown[groupId] ?: BudgetTotals()).add(item.type, converted)
    }
    return BudgetReport(currency, totals, missing, provisional, originals,
        points.map { (date, value) -> BudgetPoint(date, value) },
        breakdown.mapNotNull { (id, value) -> byId[id]?.let { BudgetCategoryTotal(id, it.name, value) } }
            .sortedWith(compareByDescending<BudgetCategoryTotal> { it.totals.expense }.thenBy { it.name }),
    )
}
