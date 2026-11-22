package io.github.kristallzero.openbudget

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class BudgetDragUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun nativeCategoryDragCanDropInsideAnotherCategory() {
        val selection = AtomicReference<Pair<Long, BudgetDropPosition>?>()
        val drag = BudgetDragState()
        compose.setContent {
            BudgetTheme(BudgetPreferences()) {
                Column(Modifier.padding(start = 32.dp, top = 56.dp)) {
                    Box(Modifier.size(144.dp)) {
                        BudgetDragHandle(drag, BudgetDragKind.CATEGORY, 1, "Move category") {}
                    }
                    val target = budgetDropTarget(drag, 2, canNest = true) { id, placement ->
                        selection.set(id to placement)
                        true
                    }
                    Box(Modifier.size(144.dp).then(target).testTag("drop-category"))
                }
            }
        }
        compose.waitUntil(5_000) { compose.activity.hasWindowFocus() }
        val windowOffset = compose.runOnIdle {
            val location = IntArray(2)
            compose.activity.window.decorView.getLocationOnScreen(location)
            Offset(location[0].toFloat(), location[1].toFloat())
        }
        val origin = compose.onNodeWithTag("drag-category-1").fetchSemanticsNode().boundsInWindow.center + windowOffset
        val destination = compose.onNodeWithTag("drop-category").fetchSemanticsNode().boundsInWindow.center + windowOffset
        val down = SystemClock.uptimeMillis()
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        fun pointer(action: Int, point: Offset) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, point.x, point.y, 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            try { check(automation.injectInputEvent(event, true)) }
            finally { event.recycle() }
        }
        pointer(MotionEvent.ACTION_DOWN, origin)
        val waitForDrag = android.view.ViewConfiguration.getLongPressTimeout().toLong() + 180
        compose.mainClock.advanceTimeBy(waitForDrag)
        SystemClock.sleep(waitForDrag)
        for (step in 1..8) {
            pointer(MotionEvent.ACTION_MOVE, origin + (destination - origin) * (step / 8f))
            SystemClock.sleep(25)
        }
        pointer(MotionEvent.ACTION_UP, destination)

        compose.waitUntil(5_000) { selection.get() != null }
        assertEquals(1L to BudgetDropPosition.INSIDE, selection.get())
    }
}
