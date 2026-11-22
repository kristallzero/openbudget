package io.github.kristallzero.openbudget

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import java.math.BigDecimal
import java.text.NumberFormat
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Currency
import java.util.Locale

private val light = lightColorScheme(
    primary = Color(0xFF12648F), onPrimary = Color.White,
    primaryContainer = Color(0xFFCEE8FF), onPrimaryContainer = Color(0xFF0A3455),
    secondaryContainer = Color(0xFFCEE8FF), onSecondaryContainer = Color(0xFF0A3455),
    background = Color(0xFFF4F7FC), onBackground = Color(0xFF152238),
    surface = Color.White, onSurface = Color(0xFF152238), onSurfaceVariant = Color(0xFF526279),
    surfaceVariant = Color(0xFFE8EEF6), surfaceContainer = Color.White,
    outline = Color(0xFF8796AA), outlineVariant = Color(0xFFD5DFEB), error = Color(0xFFB3261E),
)

private val dark = darkColorScheme(
    primary = Color(0xFF9BD3FF), onPrimary = Color(0xFF00344F),
    primaryContainer = Color(0xFF224F73), onPrimaryContainer = Color(0xFFD0E9FF),
    secondaryContainer = Color(0xFF224F73), onSecondaryContainer = Color(0xFFD0E9FF),
    background = Color(0xFF0B1120), onBackground = Color(0xFFE7EDF7),
    surface = Color(0xFF111C2E), onSurface = Color(0xFFE7EDF7), onSurfaceVariant = Color(0xFFAEBED1),
    surfaceVariant = Color(0xFF19273C), surfaceContainer = Color(0xFF111C2E),
    outline = Color(0xFF465970), outlineVariant = Color(0xFF36485F), error = Color(0xFFFFB4AB),
)

internal class BudgetCopy(val russian: Boolean) {
    val locale: Locale = if (russian) Locale.forLanguageTag("ru-RU") else Locale.US
    operator fun invoke(en: String, ru: String) = if (russian) ru else en

    fun type(type: String) = when (type) {
        "income" -> invoke("Income", "Доходы")
        "expense" -> invoke("Expenses", "Расходы")
        else -> invoke("All", "Все")
    }

    fun money(amount: BigDecimal, currency: String): String {
        val unit = runCatching { Currency.getInstance(currency) }.getOrNull()
        val precision = when (currency) {
            "ISK", "UYI" -> 0
            "LYD", "IQD" -> 3
            else -> unit?.defaultFractionDigits?.coerceIn(0, 3) ?: 2
        }
        val value = NumberFormat.getNumberInstance(locale).apply {
            minimumFractionDigits = precision
            maximumFractionDigits = maxOf(precision, amount.scale().coerceIn(0, 3))
        }.format(amount)
        val symbol = when (currency) {
            "USD" -> "$"
            "EUR" -> "€"
            "RUB" -> "₽"
            "THB" -> "฿"
            else -> unit?.getSymbol(locale).orEmpty().ifEmpty { currency }
        }
        return if (symbol.length == 1) value + symbol else "$value $symbol"
    }

    fun money(amount: String, currency: String) = money(amount.toBigDecimalOrNull() ?: BigDecimal.ZERO, currency)

    fun date(value: String, format: String): String = runCatching {
        val pattern = format.replace("YYYY", "uuuu").replace("DD", "dd")
        LocalDate.parse(value.take(10)).format(DateTimeFormatter.ofPattern(pattern, locale))
    }.getOrDefault(value.take(10))
}

internal val LocalBudgetCopy = staticCompositionLocalOf { BudgetCopy(false) }
internal val LocalBudgetDark = staticCompositionLocalOf { false }

@Composable
internal fun BudgetTheme(preferences: BudgetPreferences, content: @Composable () -> Unit) {
    val isDark = when (preferences.theme) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    MaterialTheme(colorScheme = if (isDark) dark else light) {
        CompositionLocalProvider(
            LocalBudgetCopy provides BudgetCopy(preferences.language == "ru"),
            LocalBudgetDark provides isDark,
            content = content,
        )
    }
}

internal fun budgetToday(preferences: BudgetPreferences): LocalDate =
    LocalDate.now(runCatching { ZoneId.of(preferences.timezone) }.getOrDefault(ZoneId.systemDefault()))

@Composable internal fun budgetIncome() = if (LocalBudgetDark.current) Color(0xFF83DEB3) else Color(0xFF147549)
@Composable internal fun budgetExpense() = if (LocalBudgetDark.current) Color(0xFFFFB4B4) else Color(0xFFB63B46)

@Composable
internal fun BudgetPanel(
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.surface,
    contentColor: Color = MaterialTheme.colorScheme.onSurface,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(modifier = modifier.fillMaxWidth(), color = color, contentColor = contentColor, shape = RoundedCornerShape(28.dp)) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
}

@Composable
internal fun SectionTitle(value: String) {
    Text(value, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
}

@Composable
internal fun MutedText(value: String, modifier: Modifier = Modifier) {
    Text(value, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
}

@Composable
internal fun BudgetField(
    value: String,
    onChange: (String) -> Unit,
    label: String,
    tag: String,
    singleLine: Boolean = true,
    options: KeyboardOptions = KeyboardOptions.Default,
    transformation: VisualTransformation = VisualTransformation.None,
    isError: Boolean = false,
    supportingText: String? = null,
) {
    OutlinedTextField(
        value, onChange, Modifier.fillMaxWidth().testTag(tag), label = { Text(label) },
        singleLine = singleLine, keyboardOptions = options, visualTransformation = transformation,
        isError = isError,
        supportingText = if (supportingText == null) null else ({ Text(supportingText) }),
        shape = RoundedCornerShape(6.dp),
    )
}

@Composable
internal fun FullOutline(label: String, tag: String, onClick: () -> Unit) {
    OutlinedButton(
        onClick, Modifier.fillMaxWidth().testTag(tag),
        shape = RoundedCornerShape(10.dp), contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
    ) { Text(label) }
}

internal enum class BudgetIconKind { OVERVIEW, JOURNAL, SETTINGS, BACK, NEXT, CATEGORY, MORE, DRAG }

@Composable
internal fun BudgetIcon(kind: BudgetIconKind, color: Color = MaterialTheme.colorScheme.onSurface) {
    Canvas(Modifier.size(24.dp)) {
        val unit = size.width / 24f
        fun line(x1: Float, y1: Float, x2: Float, y2: Float) =
            drawLine(color, Offset(x1 * unit, y1 * unit), Offset(x2 * unit, y2 * unit), 1.8f * unit, StrokeCap.Round)
        fun box(x: Float, y: Float, w: Float, h: Float, fill: Boolean) = drawRoundRect(
            color = color, topLeft = Offset(x * unit, y * unit), size = Size(w * unit, h * unit),
            cornerRadius = CornerRadius(unit), style = if (fill) androidx.compose.ui.graphics.drawscope.Fill else Stroke(1.8f * unit),
        )
        when (kind) {
            BudgetIconKind.OVERVIEW -> {
                box(3f, 3f, 8f, 11f, true)
                box(13f, 3f, 8f, 5f, true)
                box(3f, 16f, 8f, 5f, true)
                box(13f, 10f, 8f, 11f, true)
            }
            BudgetIconKind.JOURNAL -> {
                box(5f, 3f, 14f, 18f, false)
                line(8f, 8f, 16f, 8f)
                line(8f, 12f, 16f, 12f)
                line(8f, 16f, 13f, 16f)
            }
            BudgetIconKind.SETTINGS -> {
                for ((y, x) in listOf(6f to 8f, 12f to 15f, 18f to 10f)) {
                    line(3f, y, 21f, y)
                    drawCircle(color, 2.6f * unit, Offset(x * unit, y * unit))
                }
            }
            BudgetIconKind.BACK -> {
                line(5f, 12f, 20f, 12f)
                line(5f, 12f, 12f, 5f)
                line(5f, 12f, 12f, 19f)
            }
            BudgetIconKind.NEXT -> {
                line(9f, 6f, 15f, 12f)
                line(15f, 12f, 9f, 18f)
            }
            BudgetIconKind.CATEGORY -> {
                val path = Path().apply {
                    moveTo(3f * unit, 19f * unit); lineTo(3f * unit, 5f * unit)
                    lineTo(10f * unit, 5f * unit); lineTo(12f * unit, 8f * unit)
                    lineTo(21f * unit, 8f * unit); lineTo(21f * unit, 19f * unit); close()
                }
                drawPath(path, color, style = Stroke(1.8f * unit))
            }
            BudgetIconKind.DRAG -> for (x in listOf(9f, 15f)) for (y in listOf(6f, 12f, 18f)) {
                drawCircle(color, 1.5f * unit, Offset(x * unit, y * unit))
            }
            BudgetIconKind.MORE -> for (x in listOf(5f, 12f, 19f)) {
                drawCircle(color, 1.75f * unit, Offset(x * unit, 12f * unit))
            }
        }
    }
}
