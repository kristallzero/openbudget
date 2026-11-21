package io.github.kristallzero.openbudget

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class BudgetReportUiTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun detailsOpenAndBackPreservesTheOverviewMonth() {
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("report-period").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("report-period").performClick()
        compose.onNodeWithTag("previous-report-month").performClick()
        compose.onNodeWithText("Apply").performClick()
        val previousMonth = YearMonth.from(budgetToday(BudgetPreferences())).minusMonths(1)
            .format(DateTimeFormatter.ofPattern("LLLL yyyy", Locale.US))
        compose.onNodeWithTag("report-period").assertTextContains(previousMonth)

        compose.onNodeWithTag("overview-screen").performScrollToNode(hasTestTag("category-report-details"))
        compose.onNodeWithTag("category-report-details").performClick()
        compose.onNodeWithTag("category-report-screen").assertIsDisplayed()
        compose.onNodeWithTag("category-report-type-income").performClick().assertIsSelected()
        compose.onNodeWithTag("category-report-level").performClick()
        compose.onNodeWithText("Level 5").performClick()
        compose.onNodeWithTag("category-report-level").assertTextContains("Level 5", substring = true)
        compose.onNodeWithTag("navigate-back").performClick()
        compose.onNodeWithTag("overview-screen").performScrollToNode(hasTestTag("report-period"))
        compose.onNodeWithTag("report-period").assertTextContains(previousMonth)

        compose.onNodeWithTag("overview-screen").performScrollToNode(hasTestTag("series-report-details"))
        compose.onNodeWithTag("series-report-details").performClick()
        compose.onNodeWithTag("series-report-screen").assertIsDisplayed()
        compose.onNodeWithTag("series-report-interval").assertTextContains("Week", substring = true).performClick()
        compose.onNodeWithText("Quarter").performClick()
        compose.onNodeWithTag("series-report-interval").assertTextContains("Quarter", substring = true)
        compose.onNodeWithTag("navigate-back").performClick()
        compose.onNodeWithTag("overview-screen").performScrollToNode(hasTestTag("report-period"))
        compose.onNodeWithTag("report-period").assertTextContains(previousMonth)
    }
}
