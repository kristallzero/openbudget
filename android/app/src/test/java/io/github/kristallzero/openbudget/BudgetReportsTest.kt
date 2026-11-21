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
}
