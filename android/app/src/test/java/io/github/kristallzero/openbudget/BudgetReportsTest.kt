package io.github.kristallzero.openbudget

import org.junit.Assert.assertEquals
import org.junit.Test
import java.math.BigDecimal
import java.time.LocalDate

class BudgetReportsTest {
    @Test
    fun originalsAndMainAmountsStayDistinctInOfflineReports() {
        val parent = BudgetCategory(1, "Food", "expense")
        val child = BudgetCategory(2, "Fruit", "expense", parentId = parent.id)
        val original = BudgetTransaction(3, child.id, "expense", "9007199254740993.01", "USD", "2026-11-19")
        val missing = BudgetTransaction(4, child.id, "expense", "15.00", "EUR", "2026-11-19",
            conversion = BudgetConversion("USD", null, status = "missing"))
        val provisional = BudgetTransaction(5, child.id, "expense", "2.00", "EUR", "2026-11-20",
            conversion = BudgetConversion("USD", "2.50", "1.25", "2026-11-18", "provisional", "cached"))
        val report = budgetReport(BudgetState(categories = listOf(parent, child), transactions = listOf(original, missing, provisional)),
            start = LocalDate.parse("2026-11-19"), end = LocalDate.parse("2026-11-20"), categoryId = parent.id)
        assertEquals(BigDecimal("9007199254740995.51"), report.expense)
        assertEquals(BigDecimal("17.00"), report.originals.getValue("EUR").expense)
        assertEquals(1, report.missingCount)
        assertEquals(1, report.provisionalCount)
        assertEquals(child.id, report.categories.single().id)
        assertEquals(2, report.series.size)
    }

    @Test
    fun categoryDepthKeepsDirectParentRowsAndBranchJournalFiltersDisjoint() {
        val root = BudgetCategory(1, "Food", "expense")
        val branch = BudgetCategory(2, "Produce", "expense", parentId = root.id)
        val leaf = BudgetCategory(3, "Fruit", "expense", parentId = branch.id)
        val dates = "2026-11-19"
        val direct = BudgetTransaction(11, root.id, "expense", "1.01", "USD", dates)
        val nested = BudgetTransaction(12, branch.id, "expense", "2.02", "USD", dates)
        val deepest = BudgetTransaction(13, leaf.id, "expense", "9007199254740993.03", "USD", dates)
        val state = BudgetState(categories = listOf(root, branch, leaf), transactions = listOf(direct, nested, deepest))
        val expectedTotal = BigDecimal("9007199254740996.06")

        val overview = budgetReport(state)
        assertEquals(root.id, overview.categories.single().id)
        assertEquals(expectedTotal, overview.categories.single().totals.expense)

        val expanded = budgetReport(state, level = 3, type = "expense")
        val rows = expanded.categories.associateBy { it.id }
        assertEquals(expectedTotal, rows.values.fold(BigDecimal.ZERO) { sum, row -> sum + row.totals.expense })
        assertEquals(true, rows.getValue(root.id).directOnly)
        assertEquals(true, rows.getValue(branch.id).directOnly)
        assertEquals(false, rows.getValue(leaf.id).directOnly)

        val drilled = budgetReport(state, categoryId = branch.id, level = 5)
        assertEquals(BigDecimal("9007199254740995.05"), drilled.expense)
        assertEquals(listOf(branch.id, leaf.id), drilled.categories.map { it.id }.sorted())
        val directOnly = JournalFilter(type = "expense", categoryId = branch.id, categorySubtree = false)
        assertEquals(listOf(nested.id), selectedTransactions(state, directOnly).map { it.id })
        assertEquals(setOf(nested.id, deepest.id), selectedTransactions(state, directOnly.copy(categorySubtree = true)).map { it.id }.toSet())
    }

    @Test
    fun seriesMatchesCalendarBoundariesAndClipsJournalRangesToSelection() {
        val sunday = LocalDate.parse("1970-01-04")
        assertEquals(
            LocalDate.parse("1969-12-29") to sunday,
            reportBucketBounds(sunday, BudgetReportInterval.WEEK),
        )
        assertEquals(
            LocalDate.parse("1969-12-22") to sunday,
            reportBucketBounds(sunday, BudgetReportInterval.FORTNIGHT),
        )
        val leapDay = LocalDate.parse("2024-02-29")
        assertEquals(LocalDate.parse("2024-02-01") to leapDay, reportBucketBounds(leapDay, BudgetReportInterval.MONTH))
        assertEquals(leapDay to leapDay, reportBucketBounds(leapDay, BudgetReportInterval.DAY))
        assertEquals(
            LocalDate.parse("2024-01-01") to LocalDate.parse("2024-12-31"),
            reportBucketBounds(leapDay, BudgetReportInterval.YEAR),
        )

        val from = LocalDate.parse("2024-02-28")
        val until = LocalDate.parse("2024-04-02")
        val points = listOf(
            BudgetPoint(from.minusDays(1), BudgetTotals(income = BigDecimal("100.00"))),
            BudgetPoint(leapDay, BudgetTotals(income = BigDecimal("9007199254740993.01"))),
            BudgetPoint(leapDay.plusDays(1), BudgetTotals(income = BigDecimal("1.01"), expense = BigDecimal("9.01"))),
            BudgetPoint(until, BudgetTotals(expense = BigDecimal("2.02"))),
            BudgetPoint(until.plusDays(1), BudgetTotals(expense = BigDecimal("100.00"))),
        )
        val quarters = budgetSeries(points, BudgetReportInterval.QUARTER, from, until)
        assertEquals(listOf(
            BudgetSeriesBucket(from, LocalDate.parse("2024-03-31"), BudgetTotals(BigDecimal("9007199254740994.02"), BigDecimal("9.01"))),
            BudgetSeriesBucket(LocalDate.parse("2024-04-01"), until, BudgetTotals(expense = BigDecimal("2.02"))),
        ), quarters)
    }
}
