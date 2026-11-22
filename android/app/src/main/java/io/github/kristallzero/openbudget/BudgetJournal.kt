package io.github.kristallzero.openbudget

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

internal data class JournalFilter(
    val type: String? = null,
    val query: String = "",
    val categoryId: Long? = null,
    val currency: String? = null,
    val from: String = "",
    val until: String = "",
    val min: String = "",
    val max: String = "",
    val createdFrom: String = "",
    val createdUntil: String = "",
    val categorySubtree: Boolean = true,
)

internal data class CategoryOption(val category: BudgetCategory, val name: String, val depth: Int)

internal fun budgetCategories(categories: List<BudgetCategory>, type: String, preferences: BudgetPreferences): List<CategoryOption> {
    val children = categories.filter { it.type == type }.groupBy { it.parentId }
    val result = mutableListOf<CategoryOption>()
    val seen = mutableSetOf<Long>()
    fun scan(parent: Long?, path: String, level: Int) {
        val direction = if (preferences.categoryDirection == "desc") -1 else 1
        val siblings = children[parent].orEmpty().sortedWith { a, b ->
            val order = when (preferences.categorySort) {
                "name" -> a.name.compareTo(b.name, ignoreCase = true)
                "created_at" -> a.createdAt.compareTo(b.createdAt)
                "updated_at" -> a.updatedAt.compareTo(b.updatedAt)
                else -> a.position.compareTo(b.position)
            }
            (order * direction).takeIf { it != 0 } ?: a.id.compareTo(b.id)
        }
        for (category in siblings) if (seen.add(category.id)) {
            val name = if (path.isEmpty()) category.name else path + " › " + category.name
            result += CategoryOption(category, name, level)
            scan(category.id, name, level + 1)
        }
    }
    scan(null, "", 0)
    return result
}

internal fun selectedTransactions(state: BudgetState, filter: JournalFilter): List<BudgetTransaction> {
    val categories = state.categories.associateBy { it.id }
    val minimum = filter.min.replace(',', '.').toBigDecimalOrNull()
    val maximum = filter.max.replace(',', '.').toBigDecimalOrNull()
    val preferences = state.account.preferences
    fun belongs(id: Long): Boolean {
        val root = filter.categoryId ?: return true
        if (!filter.categorySubtree) return id == root
        var current: Long? = id
        val visited = mutableSetOf<Long>()
        while (current != null && visited.add(current)) {
            if (current == root) return true
            current = categories[current]?.parentId
        }
        return false
    }
    return state.transactions.filter { record ->
        val converted = record.conversion?.takeUnless { it.status == "missing" }?.convertedAmount?.toBigDecimalOrNull()
            ?: record.amount.toBigDecimalOrNull().takeIf { record.currency == preferences.currency }
        (filter.type == null || record.type == filter.type) &&
            (filter.query.isBlank() || record.note.contains(filter.query.trim(), ignoreCase = true)) &&
            (filter.currency == null || record.currency == filter.currency) &&
            (filter.from.isBlank() || record.date >= filter.from) &&
            (filter.until.isBlank() || record.date <= filter.until) &&
            (filter.createdFrom.isBlank() || record.createdAt.take(10) >= filter.createdFrom) &&
            (filter.createdUntil.isBlank() || record.createdAt.take(10) <= filter.createdUntil) &&
            (minimum == null || converted != null && converted >= minimum) &&
            (maximum == null || converted != null && converted <= maximum) &&
            belongs(record.categoryId)
    }.sortedWith { a, b ->
        val leading = when (preferences.recordSort) {
            "created_at" -> a.createdAt.compareTo(b.createdAt)
            "updated_at" -> a.updatedAt.compareTo(b.updatedAt)
            else -> a.date.compareTo(b.date)
        }
        when {
            leading != 0 -> if (preferences.recordDirection == "asc") leading else -leading
            preferences.recordSort == "occurred_on" && a.position != b.position -> a.position.compareTo(b.position)
            else -> a.id.compareTo(b.id)
        }
    }
}

@Composable
internal fun <T> BudgetChoice(label: String, tag: String, selected: T, options: List<Pair<T, String>>, onChange: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val current = options.firstOrNull { it.first == selected }?.second.orEmpty()
    Box {
        FullOutline(if (current.isEmpty()) label else "$label · $current", tag) { open = true }
        DropdownMenu(open, { open = false }, modifier = Modifier.heightIn(max = 375.dp)) {
            for ((item, text) in options) {
                DropdownMenuItem(text = { Text(text) }, onClick = { open = false; onChange(item) })
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BudgetDate(
    value: String,
    label: String,
    tag: String,
    preferences: BudgetPreferences,
    onChange: (String) -> Unit,
    optional: Boolean = false,
) {
    val t = LocalBudgetCopy.current
    var open by remember { mutableStateOf(false) }
    Column {
        FullOutline(
            value.takeIf { it.isNotBlank() }?.let { "$label · " + t.date(it, preferences.dateFormat) } ?: label,
            tag,
        ) { open = true }
        if (optional && value.isNotBlank()) TextButton(onClick = { onChange("") }) {
            Text(t("Clear $label", "Очистить дату"))
        }
    }
    if (open) {
        val parsed = runCatching { LocalDate.parse(value) }.getOrNull() ?: budgetToday(preferences)
        val picker = rememberDatePickerState(initialSelectedDateMillis = parsed.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(onDismissRequest = { open = false }, confirmButton = {
            TextButton(onClick = {
                picker.selectedDateMillis?.let { onChange(Instant.ofEpochMilli(it).atOffset(ZoneOffset.UTC).toLocalDate().toString()) }
                open = false
            }) { Text(t("Select", "Выбрать")) }
        }, dismissButton = { TextButton(onClick = { open = false }) { Text(t("Cancel", "Отмена")) } }) {
            DatePicker(picker)
        }
    }
}

private val trackedCurrencies = (
    "USD EUR RUB THB GBP JPY CNY CAD AUD CHF INR KRW HKD SGD TRY PLN AED AFN ALL AMD ANG AOA ARS AWG AZN " +
        "BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CDF CLP COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB " +
        "FJD FKP GEL GHS GIP GMD GNF GTQ GYD HNL HTG HUF IDR ILS IQD IRR ISK JMD JOD KES KGS KHR KMF KPW KWD KYD KZT " +
        "LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR " +
        "PAB PEN PGK PHP PKR PYG QAR RON RSD RWF SAR SBD SCR SDG SEK SHP SLE SOS SRD SSP STN SVC SYP SZL TJS TMT TND " +
        "TOP TTD TWD TZS UAH UGX UYI UYU UZS VED VES VND VUV WST XAF XOF XPF YER ZAR ZMW ZWG"
    ).split(" ")

@Composable
internal fun BudgetCurrencyChoice(value: String, label: String, tag: String, onChange: (String) -> Unit, allowAny: Boolean = false) {
    val t = LocalBudgetCopy.current
    var open by remember { mutableStateOf(false) }
    FullOutline(if (value.isBlank()) label else "$label · $value", tag) { open = true }
    if (open) {
        var query by remember { mutableStateOf("") }
        val currencies = remember(query) {
            trackedCurrencies.filter { code ->
                val title = runCatching { java.util.Currency.getInstance(code).getDisplayName(t.locale) }.getOrDefault(code)
                code.contains(query.trim(), ignoreCase = true) || title.contains(query.trim(), ignoreCase = true)
            }
        }
        fun choose(code: String) { open = false; onChange(code) }
        AlertDialog(
            onDismissRequest = { open = false }, title = { Text(label) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BudgetField(query, { query = it }, t("Search currencies", "Найти валюту"), "currency-search")
                    LazyColumn(Modifier.heightIn(max = 330.dp)) {
                        if (allowAny) item {
                            DropdownMenuItem(text = { Text(t("All currencies", "Все валюты")) }, onClick = { choose("") })
                        }
                        items(currencies, key = { it }) { code ->
                            val currency = runCatching { java.util.Currency.getInstance(code) }.getOrNull()
                            val name = currency?.getDisplayName(t.locale).orEmpty()
                            DropdownMenuItem(
                                text = { Text(if (name.isBlank() || name == code) code else "$code · $name") },
                                onClick = { choose(code) },
                                modifier = Modifier.testTag("currency-" + code.lowercase()),
                            )
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { open = false }) { Text(t("Cancel", "Отмена")) } },
        )
    }
}

@Composable
internal fun JournalScreen(
    state: BudgetState,
    filter: JournalFilter,
    onFilter: (JournalFilter) -> Unit,
    onNew: () -> Unit,
    onEdit: (BudgetTransaction) -> Unit,
    onCategories: () -> Unit,
    onMove: (BudgetTransaction, String, Long?) -> Unit,
    onDelete: (BudgetTransaction) -> Unit,
    onSort: (String, String) -> Unit,
    onImport: () -> Unit,
    onExport: () -> Unit,
    busy: Boolean,
) {
    val t = LocalBudgetCopy.current
    val names = remember(state.categories) { state.categories.associate { it.id to it.name } }
    val transactions = remember(state.transactions, state.categories, state.account.preferences, filter) {
        selectedTransactions(state, filter)
    }
    var filtersOpen by rememberSaveable { mutableStateOf(false) }
    var sortOpen by rememberSaveable { mutableStateOf(false) }
    var confirmingDelete by remember { mutableStateOf<BudgetTransaction?>(null) }
    var moving by remember { mutableStateOf<BudgetTransaction?>(null) }
    val drag = remember { BudgetDragState() }
    val manualOrder = state.account.preferences.recordSort == "occurred_on" && !busy

    LazyColumn(
        Modifier.fillMaxSize().testTag("journal-screen"),
        contentPadding = PaddingValues(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Button(onNew, Modifier.fillMaxWidth().testTag("new-transaction")) { Text(t("New transaction", "Новая операция")) }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (type in listOf(null, "expense", "income")) {
                    FilterChip(
                        selected = filter.type == type,
                        onClick = { onFilter(filter.copy(type = type, categoryId = null, categorySubtree = true)) },
                        label = { Text(t.type(type.orEmpty())) },
                    )
                }
            }
        }
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { filtersOpen = true }, modifier = Modifier.testTag("journal-filters")) { Text(t("Filters", "Фильтры")) }
                TextButton(onClick = { sortOpen = true }, modifier = Modifier.testTag("journal-sort")) { Text(t("Sort", "Порядок")) }
                TextButton(onCategories, modifier = Modifier.testTag("manage-categories")) { Text(t("Categories", "Категории")) }
            }
            if (filter.categoryId != null || filter.query.isNotBlank() || filter.currency != null ||
                filter.from.isNotBlank() || filter.until.isNotBlank() || filter.min.isNotBlank() || filter.max.isNotBlank() ||
                filter.createdFrom.isNotBlank() || filter.createdUntil.isNotBlank()) {
                TextButton(onClick = { onFilter(JournalFilter(type = filter.type)) }) { Text(t("Clear filters", "Сбросить фильтры")) }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onImport, Modifier.testTag("import-transactions")) { Text(t("Import", "Импорт")) }
                TextButton(onExport, Modifier.testTag("export-transactions")) { Text(t("Export", "Экспорт")) }
            }
        }
        if (transactions.isEmpty()) item {
            BudgetPanel { MutedText(t("No transactions", "Нет операций"), Modifier.testTag("empty-journal")) }
        }
        items(transactions, key = { it.id }) { record ->
            val drop = if (manualOrder) budgetDropTarget(drag, record.id) { sourceId, position ->
                val source = state.transactions.find { it.id == sourceId }
                if (source == null) false
                else {
                    val siblings = state.transactions.filter { it.date == record.date && it.id != sourceId }
                        .sortedWith(compareBy<BudgetTransaction> { it.position }.thenBy { it.id })
                    onMove(source, record.date, beforeAnchor(siblings, record.id, position == BudgetDropPosition.AFTER) { it.id })
                    true
                }
            } else Modifier
            TransactionRow(
                record, names[record.categoryId].orEmpty(), state.account.preferences,
                onClick = { onEdit(record) },
                onMove = { moving = record },
                onDelete = { confirmingDelete = record },
                modifier = drop, drag = drag.takeIf { manualOrder },
            )
        }
    }
    if (filtersOpen) JournalFilters(state, filter, { filtersOpen = false }) {
        onFilter(it)
        filtersOpen = false
    }
    if (sortOpen) SortTransactions(state.account.preferences, { sortOpen = false }) { sort, direction ->
        onSort(sort, direction)
        sortOpen = false
    }
    confirmingDelete?.let { record ->
        AlertDialog(
            onDismissRequest = { confirmingDelete = null },
            title = { Text(t("Delete transaction?", "Удалить операцию?")) },
            text = { Text(record.note.ifBlank { names[record.categoryId].orEmpty() } + " · " + t.money(record.amount, record.currency)) },
            confirmButton = {
                TextButton(onClick = { onDelete(record); confirmingDelete = null }, modifier = Modifier.testTag("confirm-delete-transaction")) {
                    Text(t("Delete", "Удалить"))
                }
            },
            dismissButton = { TextButton({ confirmingDelete = null }) { Text(t("Cancel", "Отмена")) } },
        )
    }
    moving?.let { record ->
        MoveTransaction(state, record, { moving = null }) { date, before ->
            onMove(record, date, before)
            moving = null
        }
    }
}

@Composable
internal fun TransactionRow(
    record: BudgetTransaction,
    category: String,
    preferences: BudgetPreferences,
    onClick: () -> Unit,
    onMove: (() -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    drag: BudgetDragState? = null,
) {
    val t = LocalBudgetCopy.current
    var menu by remember { mutableStateOf(false) }
    BudgetPanel(modifier.testTag("transaction-" + record.id).clickable(onClick = onClick)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            BudgetIcon(if (record.type == "income") BudgetIconKind.OVERVIEW else BudgetIconKind.JOURNAL, MaterialTheme.colorScheme.primary)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(category.ifBlank { t.type(record.type) }, style = MaterialTheme.typography.titleMedium)
                if (record.note.isNotBlank()) MutedText(record.note)
                MutedText(t.date(record.date, preferences.dateFormat))
            }
            Column(Modifier.weight(.7f), horizontalAlignment = Alignment.End) {
                Text(
                    (if (record.type == "income") "+" else "−") + t.money(record.amount, record.currency),
                    color = if (record.type == "income") budgetIncome() else MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.titleMedium,
                )
                val conversion = record.conversion
                if (record.currency != preferences.currency) {
                    val extra = when {
                        conversion?.convertedAmount == null || conversion.status == "missing" -> t("No rate", "Без курса")
                        conversion.status == "provisional" -> "≈ " + t.money(conversion.convertedAmount, conversion.target)
                        else -> t.money(conversion.convertedAmount, conversion.target)
                    }
                    MutedText(extra)
                }
            }
            if (drag != null && onMove != null) {
                BudgetDragHandle(drag, BudgetDragKind.RECORD, record.id, t("Move transaction", "Переместить операцию"), onMove)
            }
            if (onMove != null || onDelete != null) Box {
                IconButton(onClick = { menu = true }, modifier = Modifier.semantics { contentDescription = t("Transaction actions", "Действия с операцией") }) {
                    BudgetIcon(BudgetIconKind.MORE)
                }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem(text = { Text(t("Edit", "Изменить")) }, onClick = { menu = false; onClick() })
                    onMove?.let { move -> DropdownMenuItem(text = { Text(t("Move", "Переместить")) }, onClick = { menu = false; move() }) }
                    onDelete?.let { delete -> DropdownMenuItem(text = { Text(t("Delete", "Удалить")) }, onClick = { menu = false; delete() }) }
                }
            }
        }
    }
}

@Composable
private fun JournalFilters(state: BudgetState, current: JournalFilter, close: () -> Unit, onApply: (JournalFilter) -> Unit) {
    val t = LocalBudgetCopy.current
    var value by remember { mutableStateOf(current) }
    val preferences = state.account.preferences
    val options = listOf(null to t("All categories", "Все категории")) +
        listOf("expense", "income").filter { current.type == null || it == current.type }.flatMap {
            budgetCategories(state.categories, it, preferences).map { option -> option.category.id to option.name }
        }
    val minimum = value.min.replace(',', '.').toBigDecimalOrNull()
    val maximum = value.max.replace(',', '.').toBigDecimalOrNull()
    val validAmount = (value.min.isBlank() || minimum != null && minimum.signum() >= 0) &&
        (value.max.isBlank() || maximum != null && maximum.signum() >= 0) &&
        (minimum == null || maximum == null || minimum <= maximum)
    fun validRange(start: String, end: String) = start.isBlank() || end.isBlank() || start <= end
    AlertDialog(
        onDismissRequest = close, title = { Text(t("Filters", "Фильтры")) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                BudgetField(value.query, { value = value.copy(query = it) }, t("Description", "Описание"), "journal-filter-query")
                BudgetChoice(t("Category", "Категория"), "journal-filter-category", value.categoryId, options) {
                    value = value.copy(categoryId = it, categorySubtree = true)
                }
                if (value.categoryId != null) {
                    BudgetChoice(t("Category scope", "Область категории"), "journal-filter-category-scope", value.categorySubtree,
                        listOf(true to t("Whole branch", "Вся ветка"), false to t("Category only", "Только категория"))) {
                        value = value.copy(categorySubtree = it)
                    }
                }
                BudgetCurrencyChoice(value.currency.orEmpty(), t("Currency", "Валюта"), "journal-filter-currency", {
                    value = value.copy(currency = it.ifBlank { null })
                }, allowAny = true)
                BudgetDate(value.from, t("Transaction date from", "Дата операции с"), "journal-filter-from", preferences, { value = value.copy(from = it) }, true)
                BudgetDate(value.until, t("Transaction date to", "Дата операции по"), "journal-filter-until", preferences, { value = value.copy(until = it) }, true)
                BudgetDate(value.createdFrom, t("Created from", "Создано с"), "journal-created-from", preferences, { value = value.copy(createdFrom = it) }, true)
                BudgetDate(value.createdUntil, t("Created to", "Создано по"), "journal-created-until", preferences, { value = value.copy(createdUntil = it) }, true)
                BudgetField(value.min, { value = value.copy(min = it) }, t("Minimum amount in ${preferences.currency}", "Минимальная сумма в ${preferences.currency}"), "journal-filter-min",
                    options = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                BudgetField(value.max, { value = value.copy(max = it) }, t("Maximum amount in ${preferences.currency}", "Максимальная сумма в ${preferences.currency}"), "journal-filter-max",
                    options = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            }
        },
        confirmButton = {
            TextButton(onClick = { onApply(value) }, enabled = validAmount && validRange(value.from, value.until) && validRange(value.createdFrom, value.createdUntil)) {
                Text(t("Apply filters", "Применить фильтры"))
            }
        },
        dismissButton = { TextButton(close) { Text(t("Cancel", "Отмена")) } },
    )
}

@Composable
private fun SortTransactions(preferences: BudgetPreferences, close: () -> Unit, onSort: (String, String) -> Unit) {
    val t = LocalBudgetCopy.current
    var sort by remember { mutableStateOf(preferences.recordSort) }
    var direction by remember { mutableStateOf(preferences.recordDirection) }
    AlertDialog(
        onDismissRequest = close, title = { Text(t("Transaction order", "Порядок операций")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BudgetChoice(t("Sort by", "Сортировка"), "record-sort-key", sort, listOf(
                    "occurred_on" to t("Transaction date and manual order", "Дата операции и ручной порядок"),
                    "created_at" to t("Creation date", "Дата создания"),
                    "updated_at" to t("Last edit", "Последнее изменение"),
                )) { sort = it }
                BudgetChoice(t("Direction", "Направление"), "record-sort-direction", direction, listOf(
                    "desc" to t("Newest first", "Сначала новые"), "asc" to t("Oldest first", "Сначала старые"),
                )) { direction = it }
            }
        },
        confirmButton = { TextButton({ onSort(sort, direction) }) { Text(t("Save order", "Сохранить порядок")) } },
        dismissButton = { TextButton(close) { Text(t("Cancel", "Отмена")) } },
    )
}

@Composable
private fun MoveTransaction(state: BudgetState, record: BudgetTransaction, close: () -> Unit, onMove: (String, Long?) -> Unit) {
    val t = LocalBudgetCopy.current
    val names = remember(state.categories) { state.categories.associate { it.id to it.name } }
    var date by remember { mutableStateOf(record.date) }
    var before: Long? by remember { mutableStateOf(null) }
    val options = listOf(null to t("End of day", "В конец дня")) +
        state.transactions.filter { it.id != record.id && it.date == date }
            .sortedWith(compareBy(BudgetTransaction::position, BudgetTransaction::id))
            .map { it.id to (t("Before", "Перед") + " " + it.note.ifBlank { names[it.categoryId].orEmpty() } + " · " + t.money(it.amount, it.currency)) }
    AlertDialog(
        onDismissRequest = close, title = { Text(t("Move transaction", "Переместить операцию")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                BudgetDate(date, t("Date", "Дата"), "move-transaction-date", state.account.preferences, { date = it; before = null })
                BudgetChoice(t("Position", "Позиция"), "move-transaction-position", before, options) { before = it }
            }
        },
        confirmButton = { TextButton({ onMove(date, before) }, modifier = Modifier.testTag("confirm-move-transaction")) { Text(t("Move", "Переместить")) } },
        dismissButton = { TextButton(close) { Text(t("Cancel", "Отмена")) } },
    )
}

@Composable
internal fun TransactionEditor(
    state: BudgetState,
    record: BudgetTransaction?,
    initialType: String,
    busy: Boolean,
    onSave: (TransactionDraft) -> Unit,
    onNewCategory: (String, String) -> Unit,
    onCancel: () -> Unit,
) {
    val t = LocalBudgetCopy.current
    val preferences = state.account.preferences
    val today = remember(preferences.timezone) { budgetToday(preferences).toString() }
    var type by rememberSaveable(record?.id, initialType) { mutableStateOf(record?.type ?: initialType) }
    var amount by rememberSaveable(record?.id) { mutableStateOf(record?.amount.orEmpty()) }
    var currency by rememberSaveable(record?.id) { mutableStateOf(record?.currency ?: preferences.currency) }
    var categoryId by rememberSaveable(record?.id) { mutableStateOf(record?.categoryId) }
    var date by rememberSaveable(record?.id) { mutableStateOf(record?.date ?: today) }
    var note by rememberSaveable(record?.id) { mutableStateOf(record?.note.orEmpty()) }
    var rate by rememberSaveable(record?.id) { mutableStateOf("") }
    var showRate by rememberSaveable(record?.id) { mutableStateOf(false) }
    var showCategory by rememberSaveable { mutableStateOf(false) }
    var confirmCurrency by rememberSaveable { mutableStateOf(false) }
    var discard by rememberSaveable { mutableStateOf(false) }
    var attempted by rememberSaveable { mutableStateOf(false) }
    var newCategory by rememberSaveable { mutableStateOf("") }
    var requestedCategory by remember { mutableStateOf<String?>(null) }
    val choices = budgetCategories(state.categories, type, preferences)
    val selection = choices.firstOrNull { it.category.id == categoryId } ?: choices.firstOrNull()
    val changeCurrency = record != null && record.currency != currency
    val normalizedAmount = amount.trim().replace(',', '.')
    val normalizedRate = rate.trim().replace(',', '.')
    val validAmount = normalizedAmount.matches(Regex("[0-9]+(?:\\.[0-9]+)?")) && normalizedAmount.toBigDecimalOrNull()?.signum() == 1
    val validRate = normalizedRate.isBlank() || normalizedRate.matches(Regex("[0-9]+(?:\\.[0-9]{1,18})?")) && normalizedRate.toBigDecimalOrNull()?.signum() == 1
    val changed = amount != record?.amount.orEmpty() || note != record?.note.orEmpty() || date != (record?.date ?: today) ||
        currency != (record?.currency ?: preferences.currency) || rate.isNotBlank() || categoryId != record?.categoryId
    val complete: () -> Unit = {
        attempted = true
        if (validAmount && validRate && selection != null) {
            onSave(TransactionDraft(selection.category.id, normalizedAmount, currency, date, note.trim(), normalizedRate.ifBlank { null }))
        }
    }
    fun cancel() { if (changed) discard = true else onCancel() }

    LaunchedEffect(choices, requestedCategory) {
        val match = choices.firstOrNull { it.category.name == requestedCategory }
        if (match != null) {
            categoryId = match.category.id
            requestedCategory = null
            showCategory = false
        }
    }
    BackHandler { cancel() }
    Column(
        Modifier.fillMaxSize().testTag("transaction-editor").verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (record == null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (item in listOf("expense", "income")) FilterChip(
                selected = type == item,
                onClick = { type = item; categoryId = null },
                label = { Text(t.type(item)) },
            )
        }
        BudgetPanel {
            SectionTitle(t("Transaction details", "Детали операции"))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    BudgetField(amount, { amount = it }, t("Amount", "Сумма"), "transaction-amount",
                        options = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        isError = attempted && !validAmount,
                        supportingText = if (attempted && !validAmount) t("Enter a positive amount.", "Введите положительную сумму.") else null)
                }
                Box(Modifier.weight(1f)) {
                    BudgetCurrencyChoice(currency, t("Currency", "Валюта"), "transaction-currency", { currency = it; rate = "" })
                }
            }
            if (currency != preferences.currency) {
                val conversion = record?.conversion
                if (record != null && conversion != null && currency == record.currency) {
                    val status = when {
                        conversion.convertedAmount == null || conversion.status == "missing" -> t("No exchange rate", "Нет курса")
                        conversion.status == "provisional" -> t("Estimated · ", "Предварительно · ") + t.money(conversion.convertedAmount, conversion.target)
                        else -> t.money(conversion.convertedAmount, conversion.target)
                    }
                    MutedText(status)
                    conversion.rateDate?.takeIf { it != date && conversion.status != "provisional" }?.let { rateDate ->
                        val day = t.date(rateDate, preferences.dateFormat)
                        MutedText(t("Saved rate from $day", "Сохранённый курс от $day"))
                    }
                }
                TextButton(onClick = { showRate = !showRate; if (!showRate) rate = "" }, modifier = Modifier.testTag("adjust-exchange-rate")) {
                    Text(if (showRate) t("Use available rate", "Использовать доступный курс") else t("Set exchange rate", "Указать курс"))
                }
                if (showRate) {
                    BudgetField(rate, { rate = it }, t("Exchange rate to ${preferences.currency}", "Курс к ${preferences.currency}"), "transaction-manual-rate",
                        options = KeyboardOptions(keyboardType = KeyboardType.Decimal), isError = attempted && !validRate)
                }
            }
            BudgetChoice(t("Category", "Категория"), "transaction-category", selection?.category?.id,
                choices.map { it.category.id to it.name }) { categoryId = it }
            TextButton(onClick = { showCategory = true }, modifier = Modifier.testTag("new-category-inline")) { Text(t("New category", "Новая категория")) }
            if (attempted && selection == null) Text(t("Create or choose a category.", "Создайте или выберите категорию."), color = MaterialTheme.colorScheme.error)
            BudgetDate(date, t("Date", "Дата"), "transaction-date", preferences, { date = it })
            BudgetField(
                note, { if (it.codePointCount(0, it.length) <= 128) note = it },
                t("Description", "Описание"), "transaction-note", singleLine = false,
                supportingText = t("Up to 128 characters", "До 128 символов"),
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { cancel() }, modifier = Modifier.weight(1f)) { Text(t("Cancel", "Отмена")) }
                Button(
                    onClick = {
                        attempted = true
                        if (changeCurrency && validAmount && validRate && selection != null) confirmCurrency = true else complete()
                    },
                    modifier = Modifier.weight(1f).testTag("save-transaction"), enabled = !busy,
                ) { Text(t("Save transaction", "Сохранить операцию")) }
            }
        }
    }
    if (showCategory) AlertDialog(
        onDismissRequest = { showCategory = false },
        title = { Text(t("New category", "Новая категория")) },
        text = { BudgetField(newCategory, { if (it.codePointCount(0, it.length) <= 128) newCategory = it },
            t("Category name", "Название"), "category-name") },
        confirmButton = {
            TextButton(onClick = {
                requestedCategory = newCategory.trim()
                onNewCategory(newCategory.trim(), type)
            }, enabled = newCategory.isNotBlank() && !busy, modifier = Modifier.testTag("save-category")) { Text(t("Create category", "Создать категорию")) }
        },
        dismissButton = { TextButton({ showCategory = false }) { Text(t("Cancel", "Отмена")) } },
    )
    if (confirmCurrency) AlertDialog(
        onDismissRequest = { confirmCurrency = false },
        title = { Text(t("Change transaction currency?", "Изменить валюту операции?")) },
        text = { Text(t("The amount will use $currency.", "Валюта суммы изменится на $currency.")) },
        confirmButton = { TextButton({ confirmCurrency = false; complete() }) { Text(t("Save change", "Сохранить изменение")) } },
        dismissButton = { TextButton({ confirmCurrency = false }) { Text(t("Cancel", "Отмена")) } },
    )
    if (discard) AlertDialog(
        onDismissRequest = { discard = false },
        title = { Text(t("Discard transaction changes?", "Отменить изменения операции?")) },
        confirmButton = { TextButton(onCancel) { Text(t("Discard changes", "Отменить изменения")) } },
        dismissButton = { TextButton({ discard = false }) { Text(t("Keep editing", "Продолжить редактирование")) } },
    )
}
