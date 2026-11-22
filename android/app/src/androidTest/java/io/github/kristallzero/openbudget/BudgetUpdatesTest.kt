package io.github.kristallzero.openbudget

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class BudgetUpdatesTest {
    @Test
    fun dismissalPersistsAndManualCheckCanRetryWithoutWaiting() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "updates-test-" + UUID.randomUUID()
        val preferences = context.getSharedPreferences(name, Context.MODE_PRIVATE)
        try {
            var release = "0.2.0"
            var calls = 0
            var time = 10_000_000L
            var offline = false
            fun updates() = BudgetUpdates(preferences, {
                calls++
                if (offline) throw IOException("Offline")
                release
            }, { time })

            val first = updates()
            first.check(manual = false)
            assertEquals("0.2.0", first.state.value.banner)
            first.dismiss("0.2.0")
            assertNull(first.state.value.banner)

            val reopened = updates()
            reopened.check(manual = false)
            assertEquals(1, calls)
            assertEquals("0.2.0", reopened.state.value.available)
            assertNull(reopened.state.value.banner)
            reopened.check(manual = true)
            assertEquals("0.2.0", reopened.state.value.available)
            assertNull(reopened.state.value.banner)

            time += 3_600_000L
            release = "0.3.0"
            offline = true
            reopened.check(manual = false)
            assertEquals(UpdateCheckStatus.IDLE, reopened.state.value.status)
            reopened.check(manual = true)
            assertEquals(UpdateCheckStatus.FAILED, reopened.state.value.status)
            offline = false
            reopened.check(manual = true)
            assertEquals("0.3.0", reopened.state.value.banner)
            reopened.dismiss("0.3.0")
            release = "0.2.0"
            reopened.check(manual = true)
            assertNull(reopened.state.value.banner)
        } finally {
            context.deleteSharedPreferences(name)
        }
    }
}
