package io.github.kristallzero.openbudget

import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

internal enum class BudgetDragKind { RECORD, CATEGORY }
internal enum class BudgetDropPosition { BEFORE, AFTER, INSIDE }

internal class BudgetDragState {
    private data class Drag(val id: Long, val point: Offset)
    private data class Target(
        val bounds: Rect,
        val canNest: Boolean,
        val drop: (Long, BudgetDropPosition) -> Boolean,
    ) {
        fun position(point: Offset): BudgetDropPosition {
            val fraction = (point.y - bounds.top) / bounds.height.coerceAtLeast(1f)
            return when {
                canNest && fraction in 0.30f..0.70f -> BudgetDropPosition.INSIDE
                fraction < 0.5f -> BudgetDropPosition.BEFORE
                else -> BudgetDropPosition.AFTER
            }
        }
    }

    private val targets = mutableStateMapOf<Long, Target>()
    private var active by mutableStateOf<Drag?>(null)

    fun register(id: Long, bounds: Rect, canNest: Boolean, onDrop: (Long, BudgetDropPosition) -> Boolean) {
        targets[id] = Target(bounds, canNest, onDrop)
    }

    fun remove(id: Long) {
        targets.remove(id)
        if (active?.id == id) cancel()
    }

    fun start(id: Long, point: Offset) {
        active = Drag(id, point)
    }

    fun move(by: Offset) {
        active = active?.let { it.copy(point = it.point + by) }
    }

    fun cancel() {
        active = null
    }

    fun finish() {
        val drag = active ?: return
        val target = targets.entries.firstOrNull { (id, target) -> id != drag.id && drag.point in target.bounds }?.value
        cancel()
        target?.drop?.invoke(drag.id, target.position(drag.point))
    }

    fun marker(id: Long): BudgetDropPosition? {
        val drag = active ?: return null
        val target = targets[id] ?: return null
        return if (id != drag.id && drag.point in target.bounds) target.position(drag.point) else null
    }
}

@Composable
internal fun BudgetDragHandle(drag: BudgetDragState, kind: BudgetDragKind, id: Long, label: String, onMove: () -> Unit) {
    var origin by remember { mutableStateOf(Offset.Zero) }
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(48.dp)
            .testTag("drag-${kind.name.lowercase()}-$id")
            .semantics(mergeDescendants = true) {
                contentDescription = label
                onClick(label) { onMove(); true }
            }
            .onGloballyPositioned { origin = it.positionInRoot() }
            .pointerInput(drag, id) {
                detectDragGesturesAfterLongPress(
                    onDragStart = { drag.start(id, origin + it) },
                    onDragEnd = drag::finish,
                    onDragCancel = drag::cancel,
                ) { change, distance ->
                    change.consume()
                    drag.move(distance)
                }
            },
    ) { BudgetIcon(BudgetIconKind.DRAG) }
}

@Composable
internal fun budgetDropTarget(
    drag: BudgetDragState,
    targetId: Long,
    canNest: Boolean = false,
    onDrop: (Long, BudgetDropPosition) -> Boolean,
): Modifier {
    val latestDrop by rememberUpdatedState(onDrop)
    val stableDrop: (Long, BudgetDropPosition) -> Boolean = remember { { id, position -> latestDrop(id, position) } }
    DisposableEffect(drag, targetId) {
        onDispose { drag.remove(targetId) }
    }
    val color = MaterialTheme.colorScheme.primary
    return Modifier
        .onGloballyPositioned { coordinates ->
            val origin = coordinates.positionInRoot()
            drag.register(targetId, Rect(origin.x, origin.y, origin.x + coordinates.size.width,
                origin.y + coordinates.size.height), canNest, stableDrop)
        }
        .drawWithContent {
            drawContent()
            val thickness = 2.dp.toPx()
            when (drag.marker(targetId)) {
                BudgetDropPosition.BEFORE -> drawLine(color, Offset(0f, thickness), Offset(size.width, thickness), thickness)
                BudgetDropPosition.AFTER -> drawLine(color, Offset(0f, size.height - thickness),
                    Offset(size.width, size.height - thickness), thickness)
                BudgetDropPosition.INSIDE -> drawRoundRect(color, cornerRadius = CornerRadius(28.dp.toPx()), style = Stroke(thickness))
                null -> Unit
            }
        }
}

internal fun <T> beforeAnchor(siblings: List<T>, targetId: Long, placeAfter: Boolean, id: (T) -> Long): Long? {
    if (!placeAfter) return targetId
    val index = siblings.indexOfFirst { id(it) == targetId }
    require(index >= 0) { "The destination changed. Review the order again." }
    return siblings.getOrNull(index + 1)?.let(id)
}
