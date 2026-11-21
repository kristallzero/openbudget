package io.github.kristallzero.openbudget

import android.view.KeyEvent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class GuestBudgetTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun aGuestCanSaveAnOperationAndReopenTheBudget() {
        compose.waitUntil(8_000) { compose.onAllNodesWithText("New transaction").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("sign-in").assertIsDisplayed()
        compose.onNodeWithTag("new-transaction").performClick()
        compose.onNodeWithTag("transaction-amount").performTextInput("12.34")
        compose.onNodeWithTag("transaction-currency").performClick()
        compose.onNodeWithTag("currency-eur").performClick()
        compose.onNodeWithTag("new-category-inline").performScrollTo().performClick()
        val category = "Guest-" + UUID.randomUUID().toString().take(8)
        compose.onNodeWithTag("category-name").performTextInput(category)
        compose.onNodeWithTag("save-category").performClick()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText(category, substring = true).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("category-name").fetchSemanticsNodes().isEmpty()
        }
        val note = "Guest acceptance " + UUID.randomUUID().toString().take(8)
        compose.onNodeWithTag("transaction-note").performScrollTo().performTextInput(note)
        compose.onNodeWithTag("save-transaction").performScrollTo().performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("transaction-editor").fetchSemanticsNodes().isEmpty() }
        compose.activityRule.scenario.recreate()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("New transaction").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("tab-journal").performClick()
        compose.onNodeWithText(note, substring = true).assertIsDisplayed().performClick()
        val amount = compose.onNodeWithTag("transaction-amount")
        amount.performTextReplacement("25.00")
        amount.assertTextContains("25.00")
        val imeOpen = ViewCompat.getRootWindowInsets(compose.activity.window.decorView)
            ?.isVisible(WindowInsetsCompat.Type.ime()) == true
        if (imeOpen) InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        compose.onNodeWithTag("save-transaction").performScrollTo().performTouchInput { click() }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("transaction-editor").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("25.00", substring = true).assertIsDisplayed()

        compose.onNodeWithTag("tab-overview").performClick()
        compose.onNodeWithText("Without an exchange rate: 1").assertIsDisplayed()
        compose.onNodeWithTag("overview-screen").performScrollToNode(hasText("Original currencies"))
        compose.onNodeWithTag("report-original-currencies").performClick()
        val originalTotal = hasText("EUR ·", substring = true) and hasText("25.00", substring = true)
        compose.onNodeWithTag("overview-screen").performScrollToNode(originalTotal)
        compose.onNode(originalTotal).assertIsDisplayed()
    }
}
