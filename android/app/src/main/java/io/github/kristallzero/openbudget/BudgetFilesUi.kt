package io.github.kristallzero.openbudget

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

internal data class BudgetFileActions(val openImport: () -> Unit, val export: () -> Unit)

private const val importLimit = 10 * 1024 * 1024

private enum class PortableFormat(val extension: String, val mime: String) {
    CSV("csv", "text/csv"),
    TSV("tsv", "text/tab-separated-values"),
    XLSX("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
}

private fun documentName(resolver: ContentResolver, uri: Uri): String =
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
    } ?: uri.lastPathSegment.orEmpty()

private data class ImportDraft(
    val id: String,
    val name: String,
    val bytes: ByteArray,
    val sheets: List<FileSheet>,
    val worksheet: Int = 0,
    val mapping: Map<String, String>? = null,
    val reviewed: FileImportPreview? = null,
) {
    fun record(): JSONObject {
        val columns = mapping?.let {
            JSONObject().apply { for ((field, column) in it) put(field, column) }
        }
        return JSONObject().put("id", id).put("name", name)
            .put("content", Base64.encodeToString(bytes, Base64.NO_WRAP))
            .put("worksheet", worksheet).put("mapping", columns)
            .put("reviewed", reviewed != null)
    }
}

private fun readImportSource(input: InputStream): ByteArray {
    val buffer = ByteArray(16 * 1024)
    val out = ByteArrayOutputStream()
    while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        require(out.size() + count <= importLimit) { "The import file exceeds 10 MiB." }
        out.write(buffer, 0, count)
    }
    return out.toByteArray()
}

private fun restoreImportDraft(storage: BudgetStorage): ImportDraft? {
    val saved = storage.read()?.takeIf { it.has("id") } ?: return null
    val name = saved.getString("name")
    val content = saved.getString("content")
    require(content.length <= 4 * ((importLimit + 2) / 3)) { "The saved import file exceeds 10 MiB." }
    val bytes = Base64.decode(content, Base64.NO_WRAP)
    require(bytes.size <= importLimit) { "The saved import file exceeds 10 MiB." }
    val sheets = BudgetFiles.inspect(ByteArrayInputStream(bytes), name)
    require(sheets.isNotEmpty()) { "The saved workbook has no worksheets." }
    val worksheet = saved.optInt("worksheet").coerceIn(sheets.indices)
    val mapping = saved.optJSONObject("mapping")?.let { json -> json.keys().asSequence().associateWith(json::getString) }
    val reviewed = if (saved.optBoolean("reviewed")) BudgetFiles.preview(sheets[worksheet], mapping.orEmpty()) else null
    return ImportDraft(saved.getString("id"), name, bytes, sheets, worksheet, mapping, reviewed)
}

@Composable
internal fun rememberBudgetFiles(
    state: BudgetState,
    filter: JournalFilter,
    repository: BudgetRepository,
    launch: BudgetAction,
): BudgetFileActions {
    val t = LocalBudgetCopy.current
    val context = LocalContext.current.applicationContext
    val resolver = context.contentResolver
    val scope = if (state.signedIn) state.server + "#" + state.account.id else "guest"
    val storage = remember(context, scope) {
        val hash = MessageDigest.getInstance("SHA-256").digest(scope.encodeToByteArray()).take(14)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        BudgetStorage(context, name = "file-import-" + hash)
    }
    var draft by remember(storage) { mutableStateOf<ImportDraft?>(null) }
    var editingExport by remember { mutableStateOf(false) }
    var format by remember { mutableStateOf(PortableFormat.CSV) }
    var filtered by remember { mutableStateOf(false) }
    val importer = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) launch {
            draft = withContext(Dispatchers.IO) {
                val name = documentName(resolver, uri)
                val bytes = requireNotNull(resolver.openInputStream(uri)) { t("Could not open file.", "Не удалось открыть файл.") }
                    .use(::readImportSource)
                val sheets = BudgetFiles.inspect(ByteArrayInputStream(bytes), name)
                require(sheets.isNotEmpty()) { t("The workbook has no worksheets.", "В таблице нет листов.") }
                ImportDraft(UUID.randomUUID().toString(), name, bytes, sheets).also { storage.write(it.record()) }
            }
        }
    }
    fun write(uri: Uri?, fileFormat: PortableFormat) {
        if (uri == null) return
        val transactions = if (filtered) selectedTransactions(state, filter) else state.transactions
        launch {
            withContext(Dispatchers.IO) {
                requireNotNull(resolver.openOutputStream(uri, "wt")) { t("Could not save file.", "Не удалось сохранить файл.") }.use {
                    BudgetFiles.write(
                        it, fileFormat.extension, transactions, state.categories,
                        namespace = state.installationId, account = state.account.id.toString(),
                    )
                }
            }
        }
    }
    val csv = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(PortableFormat.CSV.mime)) { write(it, PortableFormat.CSV) }
    val tsv = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(PortableFormat.TSV.mime)) { write(it, PortableFormat.TSV) }
    val xlsx = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(PortableFormat.XLSX.mime)) { write(it, PortableFormat.XLSX) }
    if (editingExport) AlertDialog(
        onDismissRequest = { editingExport = false },
        title = { Text(t("Export transactions", "Экспорт операций")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BudgetChoice(t("Format", "Формат"), "export-format", format, PortableFormat.entries.map { it to it.name }) { format = it }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(filtered, { filtered = it })
                    Text(t("Current filters only", "Только по текущим фильтрам"))
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                editingExport = false
                val name = "openbudget." + format.extension
                when (format) {
                    PortableFormat.CSV -> csv.launch(name)
                    PortableFormat.TSV -> tsv.launch(name)
                    PortableFormat.XLSX -> xlsx.launch(name)
                }
            }, modifier = Modifier.testTag("save-export")) { Text(t("Export", "Экспорт")) }
        },
        dismissButton = { TextButton({ editingExport = false }) { Text(t("Cancel", "Отмена")) } },
    )
    draft?.let { active ->
        ImportReview(
            active, state, launch, hide = { draft = null },
            cancel = { launch { withContext(Dispatchers.IO) { storage.write(JSONObject()) }; draft = null } },
            replaceFile = { importer.launch(arrayOf("*/*")) },
            persist = { updated -> withContext(Dispatchers.IO) { storage.write(updated.record()) } },
            commit = { rows ->
                launch {
                    repository.importRows(rows)
                    withContext(Dispatchers.IO) { storage.write(JSONObject()) }
                    draft = null
                }
            },
        )
    }
    return BudgetFileActions({
        launch {
            val saved = withContext(Dispatchers.IO) { restoreImportDraft(storage) }
            if (saved == null) importer.launch(arrayOf("*/*")) else draft = saved
        }
    }, { editingExport = true })
}

private data class ImportMatchKey(
    val date: String, val type: String, val path: List<String>,
    val amount: String, val currency: String, val note: String,
)

private fun rowKey(row: PortableRow) = ImportMatchKey(
    row.date, row.type, row.categoryPath.map { it.trim().lowercase(Locale.ROOT) },
    row.amount.toBigDecimalOrNull()?.stripTrailingZeros()?.toPlainString() ?: row.amount, row.currency, row.note.trim(),
)

@Composable
private fun ImportReview(
    draft: ImportDraft,
    state: BudgetState,
    launch: BudgetAction,
    hide: () -> Unit,
    cancel: () -> Unit,
    replaceFile: () -> Unit,
    persist: suspend (ImportDraft) -> Unit,
    commit: (List<PortableRow>) -> Unit,
) {
    val t = LocalBudgetCopy.current
    val fields = listOf(
        "record_type" to t("Type", "Тип"),
        "category_path" to t("Category path", "Путь категории"),
        "amount" to t("Amount", "Сумма"),
        "currency" to t("Currency", "Валюта"),
        "occurred_on" to t("Date", "Дата"),
        "description" to t("Description (optional)", "Описание (необязательно)"),
    )
    val sheets = draft.sheets
    var selectedSheet by remember(draft.id) { mutableStateOf(draft.worksheet) }
    val sheet = sheets[selectedSheet]
    val mapping = remember(draft.id, sheet) {
        val defaults = fields.filter { (field, _) -> field in sheet.columns }.associate { (field, _) -> field to field }
        mutableStateMapOf<String, String>().apply {
            putAll(draft.mapping?.takeIf { selectedSheet == draft.worksheet } ?: defaults)
        }
    }
    var preview by remember(draft.id, sheet) {
        mutableStateOf(draft.reviewed.takeIf { selectedSheet == draft.worksheet })
    }
    val duplicateChoices = remember(preview) { mutableStateMapOf<Int, Boolean>() }
    var allowPartial by remember(preview) { mutableStateOf(false) }
    val existing = remember(state.transactions, state.categories, state.installationId, state.account.id) {
        val categoryMap = state.categories.associateBy(BudgetCategory::id)
        state.transactions.map { record ->
            var id: Long? = record.categoryId
            val path = ArrayDeque<String>()
            while (id != null && path.size < 5) {
                val category = categoryMap[id] ?: break
                path.addFirst(category.name)
                id = category.parentId
            }
            PortableRow(
                record.date, record.type, path.toList(), record.amount, record.currency, record.note,
                identity = record.portableIdentity ?: PortableIdentity("android:" + state.installationId, state.account.id.toString(), record.id.toString()),
            )
        }
    }
    val keys = remember(existing) { existing.mapTo(mutableSetOf(), ::rowKey) }
    val identities = remember(existing) { existing.mapNotNullTo(mutableSetOf()) { it.identity } }
    val inspected = remember(preview, draft.id, selectedSheet, state.installationId, state.account.id) {
        preview?.let { result ->
            result.copy(rows = result.rows.mapIndexed { index, row ->
                val identity = row.identity ?: PortableIdentity(
                    "android-import:" + state.installationId, state.account.id.toString(),
                    draft.id + ":" + selectedSheet + ":" + index,
                )
                row.copy(identity = identity)
            })
        }
    }
    val skipped = remember(inspected, identities) {
        val seen = identities.toMutableSet()
        inspected?.rows.orEmpty().mapIndexedNotNull { index, row ->
            index.takeIf { row.identity != null && !seen.add(row.identity) }
        }.toSet()
    }
    val duplicateRows = remember(inspected, keys, skipped) {
        val seen = keys.toMutableSet()
        inspected?.rows.orEmpty().mapIndexedNotNull { index, row ->
            index.takeIf { index !in skipped && !seen.add(rowKey(row)) }
        }.toSet()
    }
    val chosen = inspected?.rows.orEmpty().filterIndexed { index, _ ->
        index !in skipped && (index !in duplicateRows || duplicateChoices[index] == true)
    }

    AlertDialog(
        onDismissRequest = hide, modifier = Modifier.testTag("import-review"),
        title = { Text(t("Review import", "Проверьте импорт")) },
        text = {
            LazyColumn(Modifier.heightIn(max = 430.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (sheets.size > 1) item {
                    BudgetChoice(t("Worksheet", "Лист"), "import-worksheet", selectedSheet, sheets.mapIndexed { index, other -> index to other.name }) {
                        selectedSheet = it
                    }
                }
                if (inspected == null) {
                    if ("schema_version" !in sheet.columns) {
                        items(fields, key = { it.first }) { (key, label) ->
                            BudgetChoice(label, "import-column-" + key, mapping[key].orEmpty(),
                                listOf("" to t("Unmapped", "Не сопоставлено")) + sheet.columns.map { it to it }) { choice ->
                                if (choice.isBlank()) mapping.remove(key) else mapping[key] = choice
                            }
                        }
                    } else item { MutedText(t("OpenBudget export", "Экспорт OpenBudget")) }
                    item {
                        Text(t("Rows in file: ${sheet.rows.size}", "Строк в файле: ${sheet.rows.size}"))
                        if (sheet.rows.isNotEmpty()) MutedText(sheet.rows.first().take(6).joinToString(" · "))
                        TextButton(replaceFile) { Text(t("Choose another file", "Выбрать другой файл")) }
                    }
                } else {
                    item {
                        Text(t("Valid rows: ${inspected.rows.size}", "Корректных строк: ${inspected.rows.size}"))
                        if (skipped.isNotEmpty()) MutedText(t("Already imported: ${skipped.size}", "Уже импортировано: ${skipped.size}"))
                        if (inspected.issues.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(allowPartial, { allowPartial = it }, modifier = Modifier.testTag("import-allow-partial"))
                            Text(t("Import valid rows only", "Импортировать только корректные строки"))
                        }
                    }
                    items(inspected.issues) { issue ->
                        Text(t("Row ${issue.row} · ${issue.message}", "Строка ${issue.row} · ${issue.message}"),
                            color = MaterialTheme.colorScheme.error)
                    }
                    itemsIndexed(inspected.rows) { index, row ->
                        if (index !in skipped) {
                            Text(t.money(row.amount, row.currency) + " · " + row.categoryPath.joinToString(" › ") + " · " + row.date)
                            if (row.note.isNotBlank()) MutedText(row.note)
                            if (index in duplicateRows) {
                                Text(t("Possible duplicate", "Возможный дубль"), style = MaterialTheme.typography.labelLarge)
                                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Row(Modifier.clickable { duplicateChoices[index] = false }, verticalAlignment = Alignment.CenterVertically) {
                                        RadioButton(duplicateChoices[index] == false, { duplicateChoices[index] = false })
                                        Text(t("Skip", "Пропустить"))
                                    }
                                    Row(Modifier.clickable { duplicateChoices[index] = true }, verticalAlignment = Alignment.CenterVertically) {
                                        RadioButton(duplicateChoices[index] == true, { duplicateChoices[index] = true })
                                        Text(t("Add anyway", "Добавить"))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (inspected == null) {
                TextButton(onClick = {
                    val selection = mapping.toMap()
                    val worksheet = selectedSheet
                    launch {
                        val result = withContext(Dispatchers.Default) { BudgetFiles.preview(sheet, selection) }
                        persist(draft.copy(worksheet = worksheet, mapping = selection, reviewed = result))
                        preview = result
                    }
                }, modifier = Modifier.testTag("preview-import")) { Text(t("Preview", "Предпросмотр")) }
            } else {
                TextButton(onClick = { commit(chosen) }, enabled = chosen.isNotEmpty() &&
                    (inspected.issues.isEmpty() || allowPartial) && duplicateRows.all(duplicateChoices::containsKey),
                    modifier = Modifier.testTag("commit-import")) { Text(t("Import transactions", "Импортировать операции")) }
            }
        },
        dismissButton = {
            TextButton(onClick = if (inspected == null) cancel else ({
                val selection = mapping.toMap()
                val worksheet = selectedSheet
                launch {
                    persist(draft.copy(worksheet = worksheet, mapping = selection, reviewed = null))
                    preview = null
                }
            })) {
                Text(if (inspected == null) t("Cancel", "Отмена") else t("Back", "Назад"))
            }
        },
    )
}
