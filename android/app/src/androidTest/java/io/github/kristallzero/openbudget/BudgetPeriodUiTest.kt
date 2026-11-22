package io.github.kristallzero.openbudget

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.time.LocalDate

@RunWith(AndroidJUnit4::class)
class BudgetPeriodUiTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun yearIsAnExplicitDraftUntilApplied() {
        val state = mutableStateOf(BudgetState(reportPeriod = BudgetReportSelection(ReportPeriod.YEAR,
            LocalDate.of(2024, 1, 1), LocalDate.of(2024, 1, 1), LocalDate.of(2024, 1, 1))))
        compose.setContent {
            BudgetTheme(state.value.account.preferences) {
                OverviewScreen(state.value, {}, {}, {}, {}, {}, { _, _ -> },
                    onPeriod = { state.value = state.value.copy(reportPeriod = it) },
                    updateVersion = null, onOpenRelease = {}, onDismissUpdate = {})
            }
        }

        compose.onNodeWithTag("report-period").assertTextContains("2024").performClick()
        compose.onNodeWithTag("report-year").performTextReplacement("2022")
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("report-period").assertTextContains("2024").performClick()
        compose.onNodeWithTag("report-year").performTextReplacement("2022")
        compose.onNodeWithTag("apply-report-period").performClick()
        compose.onNodeWithTag("report-period").assertTextContains("2022")
        compose.runOnIdle {
            assertEquals(LocalDate.of(2022, 1, 1) to LocalDate.of(2022, 12, 31), state.value.reportPeriod?.bounds())
        }
    }
}
