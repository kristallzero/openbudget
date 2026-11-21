package io.github.kristallzero.openbudget

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AccountUiTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun savedServerIsUsedWithoutOpeningTheCustomAddressField() {
        val saved = "https://saved.example.test"
        var chosen: String? = null
        compose.setContent {
            val state = BudgetState(server = saved)
            BudgetTheme(state.account.preferences) {
                SignInScreen(state, busy = false) { server, _, _, _ -> chosen = server }
            }
        }
        compose.onNodeWithTag("server-url").assertDoesNotExist()
        compose.onNodeWithTag("custom-server").performScrollTo().performClick()
        compose.onNodeWithTag("server-url").assertIsDisplayed().assertTextContains(saved)
            .performTextReplacement("https://abandoned.example.test")
        compose.onNodeWithTag("cancel-custom-server").performClick()
        compose.onNodeWithTag("server-url").assertDoesNotExist()
        compose.onNodeWithTag("account-email").performTextReplacement("user@example.test")
        compose.onNodeWithTag("account-password").performTextReplacement("password2026")
        compose.onNodeWithTag("submit-sign-in").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(saved, chosen) }

        compose.onNodeWithTag("custom-server").performScrollTo().performClick()
        compose.onNodeWithTag("server-url").performTextReplacement("https://custom.example.test/")
        compose.onNodeWithTag("apply-server").performClick()
        compose.onNodeWithTag("server-url").assertDoesNotExist()
        compose.onNodeWithTag("selected-server").assertTextContains("https://custom.example.test")
        compose.onNodeWithTag("account-email").performTextReplacement("user@example.test")
        compose.onNodeWithTag("account-password").performTextReplacement("password2026")
        compose.onNodeWithTag("submit-sign-in").performScrollTo().performClick()
        compose.runOnIdle { assertEquals("https://custom.example.test", chosen) }
    }
}
