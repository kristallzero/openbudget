package io.github.kristallzero.openbudget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate

class ReleaseRulesTest {
    @Test
    fun onlyNewerStableAndroidReleasesAreOffered() {
        assertEquals("0.10.0", androidReleaseVersion("0.10.0", setOf("android"), "0.2.1"))
        assertNull(androidReleaseVersion("0.2.1", setOf("android"), "0.2.1"))
        assertNull(androidReleaseVersion("0.2.0", setOf("android"), "0.2.1"))
        assertNull(androidReleaseVersion("0.3.0-rc.1", setOf("android"), "0.2.1"))
        assertNull(androidReleaseVersion("0.3.0", setOf("linux-x64"), "0.2.1"))
        assertNull(androidReleaseVersion("0.03.0", setOf("android"), "0.2.1"))
        assertEquals("https://github.com/kristallzero/openbudget/releases/tag/v0.10.0", androidReleaseUrl("0.10.0"))
    }

    @Test
    fun yearAndMonthUseTheSelectedAbsoluteDate() {
        val leapDay = LocalDate.of(2024, 2, 29)
        val year = BudgetReportSelection(ReportPeriod.YEAR, leapDay, leapDay, leapDay)
        assertEquals(LocalDate.of(2024, 1, 1) to LocalDate.of(2024, 12, 31), year.bounds())
        assertEquals(LocalDate.of(2024, 2, 1) to leapDay, year.copy(mode = ReportPeriod.MONTH).bounds())
    }

    @Test
    fun manualInsertionUsesTheCompleteSiblingOrder() {
        val rows = listOf(1L, 2L, 3L)
        assertEquals(2L, beforeAnchor(rows, 1L, placeAfter = true) { it })
        assertEquals(2L, beforeAnchor(rows, 2L, placeAfter = false) { it })
        assertNull(beforeAnchor(rows, 3L, placeAfter = true) { it })
    }
}
