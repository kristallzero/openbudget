package io.github.kristallzero.openbudget

import android.util.Xml
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.time.LocalDate
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

data class FileSheet(
    val name: String,
    val columns: List<String>,
    val rows: List<List<String>>,
    val uses1904Dates: Boolean = false,
    val workbook: Boolean = false,
)

data class FileRowIssue(val row: Int, val message: String)
data class FileImportPreview(val rows: List<PortableRow>, val issues: List<FileRowIssue>)

object BudgetFiles {
    private const val MAX_INPUT = 10 * 1024 * 1024
    private const val MAX_EXPANDED = 64 * 1024 * 1024
    private const val MAX_ROWS = 10_000
    private const val MAX_COLUMNS = 256
    private const val SCHEMA = "openbudget/1"
    private const val SAFE_TEXT = "spreadsheet-safe-v1"
    private val header = listOf("schema_version", "text_encoding", "source", "source_account", "source_id",
        "record_type", "category_path", "amount", "currency", "occurred_on", "description", "conversion")
    private val formulaPrefix = Regex("^(?:'|[\\s\\p{Cc}\\uFEFF]*[=+@-])")

    fun inspect(input: InputStream, name: String): List<FileSheet> {
        val bytes = bounded(input, MAX_INPUT)
        return when (name.substringAfterLast('.').lowercase(Locale.ROOT)) {
            "csv" -> listOf(sheet("CSV", delimited(utf8(bytes), ',')))
            "tsv" -> listOf(sheet("TSV", delimited(utf8(bytes), '\t')))
            "xlsx" -> workbook(bytes)
            else -> throw IllegalArgumentException("Choose CSV, TSV or XLSX.")
        }
    }

    fun read(input: InputStream, name: String): List<PortableRow> {
        val sheet = inspect(input, name).singleOrNull() ?: throw IllegalArgumentException("Select a worksheet.")
        val preview = preview(sheet)
        require(preview.issues.isEmpty()) { "Row ${preview.issues.first().row}: ${preview.issues.first().message}" }
        return preview.rows
    }

    fun preview(sheet: FileSheet, mapping: Map<String, String> = emptyMap()): FileImportPreview {
        val byName = sheet.columns.withIndex().associate { (index, value) -> value to index }
        val portable = "schema_version" in byName
        if (portable) require(header.all(byName::containsKey)) { "The portable file header is incomplete." }
        val required = listOf("record_type", "category_path", "amount", "currency", "occurred_on")
        if (!portable) require(required.all { (mapping[it] ?: it) in byName }) { "Map the required columns." }
        val rows = mutableListOf<PortableRow>()
        val issues = mutableListOf<FileRowIssue>()
        sheet.rows.forEachIndexed { index, values ->
            runCatching {
                fun raw(field: String) = byName[mapping[field] ?: field]?.let(values::getOrNull).orEmpty()
                val encoding = raw("text_encoding")
                if (portable) {
                    require(raw("schema_version") == SCHEMA) { "Unsupported OpenBudget file version." }
                    require(encoding in setOf("plain", SAFE_TEXT)) { "Unsupported portable text encoding." }
                }
                fun item(field: String) = raw(field).let { if (portable && encoding == SAFE_TEXT) unescape(it) else it }
                val type = item("record_type").trim().lowercase(Locale.ROOT)
                require(type == "income" || type == "expense") { "Choose income or expense." }
                val category = item("category_path").trim()
                val path = if (category.startsWith('[')) {
                    val entries = JSONArray(category)
                    List(entries.length(), entries::getString)
                } else category.split(" → ").map(String::trim)
                require(path.size in 1..5 && path.all { it.isNotBlank() && it.codePointCount(0, it.length) <= 128 }) {
                    "Choose a category path of one to five names."
                }
                val currency = item("currency").trim().uppercase(Locale.ROOT)
                val amount = validAmount(item("amount"), currency)
                val rawDate = item("occurred_on").trim()
                val excel = if (sheet.workbook) rawDate.toBigDecimalOrNull() else null
                val date = if (excel != null && excel.stripTrailingZeros().scale() <= 0) {
                    val day = excel.longValueExact()
                    require(day in 1..2_958_465) { "The spreadsheet date is outside the supported range." }
                    (if (sheet.uses1904Dates) LocalDate.of(1904, 1, 1)
                        else LocalDate.of(1899, 12, if (day < 60) 31 else 30)).plusDays(day)
                } else LocalDate.parse(rawDate)
                require(date.year in 1..9999) { "Enter a valid date." }
                val note = item("description")
                require(note.codePointCount(0, note.length) <= 128) { "Description is too long." }
                val identityParts = listOf(item("source"), item("source_account"), item("source_id"))
                val identity = if (identityParts.all(String::isNotBlank)) {
                    PortableIdentity(identityParts[0], identityParts[1], identityParts[2])
                } else null
                val snapshot = item("conversion").takeIf { it.isNotBlank() && it != "null" }?.let { value ->
                    val json = JSONObject(value)
                    require(json.optString("source_currency") == currency && json.optString("source_amount").toBigDecimal().compareTo(amount.toBigDecimal()) == 0) {
                        "The conversion does not match the original amount."
                    }
                    val target = json.getString("target_currency").also(::decimalPrecision)
                    val rate = json.optString("rate").takeIf(String::isNotBlank)?.let(::validRate)
                    val effective = json.optString("effective_date").takeIf(String::isNotBlank)?.let { LocalDate.parse(it).toString() }
                    BudgetConversion(target, json.optString("converted_amount").ifBlank { null }, rate, effective,
                        json.optString("status"), json.optString("source"))
                }
                PortableRow(date.toString(), type, path, amount, currency, note,
                    snapshot?.takeIf { it.source == "manual" }?.rate, identity, snapshot)
            }.onSuccess(rows::add).onFailure { issues += FileRowIssue(index + 2, it.message ?: "Invalid operation.") }
        }
        return FileImportPreview(rows, issues)
    }

    fun write(
        output: OutputStream,
        format: String,
        transactions: List<BudgetTransaction>,
        categories: List<BudgetCategory>,
        namespace: String = "",
        account: String = "-1",
    ) {
        require(format in setOf("csv", "tsv", "xlsx")) { "Choose CSV, TSV or XLSX." }
        val byId = categories.associateBy(BudgetCategory::id)
        val fields = transactions.map { item ->
            val path = ArrayDeque<String>()
            var id: Long? = item.categoryId
            while (id != null) {
                require(path.size < 5) { "Invalid category path." }
                val category = requireNotNull(byId[id]) { "Unknown category." }
                path.addFirst(category.name)
                id = category.parentId
            }
            val identity = item.portableIdentity ?: PortableIdentity(
                "android:" + namespace.ifBlank { java.util.UUID.randomUUID().toString() }, account, item.id.toString(),
            )
            val fractionDigits = decimalPrecision(item.currency)
            val conversion = item.conversion?.let { value ->
                JSONObject().put("source_currency", item.currency).put("source_amount", item.amount)
                    .put("source_precision", fractionDigits).put("target_currency", value.target)
                    .put("rate", value.rate.orEmpty()).put("requested_date", item.date)
                    .put("effective_date", value.rateDate.orEmpty()).put("source", value.source)
                    .put("converted_amount", value.convertedAmount.orEmpty())
                    .apply { if (value.status.isNotEmpty()) put("status", value.status) }.toString()
            } ?: "null"
            val row = listOf(identity.source, identity.account, identity.id, item.type, JSONArray(path).toString(), item.amount,
                item.currency, item.date, item.note, conversion)
            val safe = format != "xlsx" || row.any { '\r' in it }
            listOf(SCHEMA, if (safe) SAFE_TEXT else "plain") + if (safe) row.map(::escape) else row
        }
        val rows = listOf(header) + fields
        if (format == "xlsx") writeWorkbook(output, rows) else {
            val separator = if (format == "tsv") "\t" else ","
            output.bufferedWriter(Charsets.UTF_8).use { writer ->
                rows.forEach { row -> writer.append(row.joinToString(separator) { "\"" + it.replace("\"", "\"\"") + "\"" }).append("\r\n") }
            }
        }
    }

    private fun escape(value: String): String {
        val escaped = value.replace("\\", "\\\\").replace("\r", "\\r")
        return if (formulaPrefix.containsMatchIn(escaped)) "'" + escaped else escaped
    }

    private fun unescape(value: String): String =
        Regex("\\\\([\\\\r])").replace(value.removePrefix("'")) { if (it.groupValues[1] == "r") "\r" else "\\" }

    private fun bounded(input: InputStream, limit: Int): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var count = 0
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            count += read
            require(count <= limit) { "The import exceeds the size limit." }
            output.write(buffer, 0, read)
        }
        return output.toByteArray()
    }

    private fun utf8(bytes: ByteArray) = StandardCharsets.UTF_8.newDecoder()
        .decode(ByteBuffer.wrap(bytes)).toString().removePrefix("\uFEFF")

    private fun sheet(name: String, rows: List<List<String>>, book: Boolean = false, epoch1904: Boolean = false): FileSheet {
        require(rows.isNotEmpty() && rows[0].isNotEmpty()) { "The file has no column header." }
        val columns = rows[0].map(String::trim)
        require(columns.none(String::isBlank) && columns.toSet().size == columns.size) { "Columns must have unique names." }
        return FileSheet(name, columns, rows.drop(1), epoch1904, book)
    }

    private fun delimited(text: String, separator: Char): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        val row = mutableListOf<String>()
        val value = StringBuilder()
        var quoted = false
        var closed = false
        var index = 0
        fun field() {
            require(row.size < MAX_COLUMNS) { "The file has too many columns." }
            row += value.toString()
            value.clear()
            closed = false
        }
        fun line() {
            field()
            if (row.any(String::isNotBlank)) rows += row.toList()
            require(rows.size <= MAX_ROWS + 1) { "The file contains too many rows." }
            row.clear()
        }
        while (index < text.length) {
            val char = text[index++]
            when {
                quoted && char == '"' && text.getOrNull(index) == '"' -> { value.append('"'); index++ }
                quoted && char == '"' -> { quoted = false; closed = true }
                quoted -> value.append(char)
                char == separator -> field()
                char == '\r' || char == '\n' -> {
                    if (char == '\r' && text.getOrNull(index) == '\n') index++
                    line()
                }
                char == '"' && value.isEmpty() && !closed -> quoted = true
                else -> {
                    require(!closed && char != '"') { "Invalid quoted cell." }
                    value.append(char)
                }
            }
        }
        require(!quoted) { "A quoted cell was not closed." }
        if (row.isNotEmpty() || value.isNotEmpty() || closed) line()
        return rows
    }

    private fun xml(bytes: ByteArray): XmlPullParser = Xml.newPullParser().apply {
        setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true)
        setInput(bytes.inputStream(), null)
    }

    private inline fun XmlPullParser.tags(process: XmlPullParser.() -> Unit) {
        while (next() != XmlPullParser.END_DOCUMENT) {
            if (eventType == XmlPullParser.START_TAG || eventType == XmlPullParser.END_TAG) process()
        }
    }

    private fun XmlPullParser.attribute(name: String): String? =
        (0 until attributeCount).firstOrNull { getAttributeName(it) == name }?.let(::getAttributeValue)

    private fun workbook(bytes: ByteArray): List<FileSheet> {
        val parts = HashMap<String, ByteArray>()
        var total = 0
        ZipInputStream(bytes.inputStream()).use { zip ->
            while (true) {
                val part = zip.nextEntry ?: break
                require(parts.size < 256 && part.name !in parts) { "Invalid spreadsheet archive." }
                val content = bounded(zip, MAX_EXPANDED - total)
                total += content.size
                parts[part.name] = content
                zip.closeEntry()
            }
        }
        fun required(name: String) = requireNotNull(parts[name]) { "Missing spreadsheet component." }
        val strings = mutableListOf<String>()
        parts["xl/sharedStrings.xml"]?.let {
            var value = StringBuilder()
            xml(it).tags {
                when {
                    name == "si" && eventType == XmlPullParser.START_TAG -> value = StringBuilder()
                    name == "t" && eventType == XmlPullParser.START_TAG -> value.append(nextText())
                    name == "si" && eventType == XmlPullParser.END_TAG -> strings += value.toString()
                }
            }
        }
        val locations = mutableMapOf<String, String>()
        xml(required("xl/_rels/workbook.xml.rels")).tags {
            if (name == "Relationship" && eventType == XmlPullParser.START_TAG) {
                val path = attribute("Target") ?: return@tags
                if (attribute("Type")?.endsWith("/worksheet") == true && attribute("TargetMode") != "External") {
                    val resolved = if (path.startsWith('/')) path.drop(1) else "xl/$path"
                    require(resolved.startsWith("xl/worksheets/") && ".." !in resolved.split('/')) { "Invalid worksheet location." }
                    locations[attribute("Id").orEmpty()] = resolved
                }
            }
        }
        val sheets = mutableListOf<Pair<String, String>>()
        var epoch1904 = false
        xml(required("xl/workbook.xml")).tags {
            if (eventType != XmlPullParser.START_TAG) return@tags
            if (name == "workbookPr") epoch1904 = attribute("date1904") in setOf("1", "true")
            if (name == "sheet") sheets += attribute("name").orEmpty() to attribute("id").orEmpty()
        }
        require(sheets.isNotEmpty()) { "The workbook has no worksheets." }
        return sheets.map { (name, id) ->
            val part = required(requireNotNull(locations[id]) { "Unsupported worksheet." })
            sheet(name, worksheet(part, strings), true, epoch1904)
        }
    }

    private fun worksheet(part: ByteArray, strings: List<String>): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        var index = 0
        var kind = ""
        var value = ""
        xml(part).tags {
            val start = eventType == XmlPullParser.START_TAG
            when {
                start && name == "row" -> row = mutableListOf()
                start && name == "c" -> {
                    val column = attribute("r").orEmpty().takeWhile { it in 'A'..'Z' }
                    index = if (column.isEmpty()) row.size else column.fold(0) { acc, char ->
                        require(acc < MAX_COLUMNS) { "The file has too many columns." }
                        acc * 26 + (char - 'A') + 1
                    } - 1
                    require(index in 0 until MAX_COLUMNS) { "The file has too many columns." }
                    kind = attribute("t").orEmpty()
                    value = ""
                }
                start && name == "f" -> throw IllegalArgumentException("Remove formulas before importing a workbook.")
                start && (name == "v" || name == "t") -> value += nextText()
                !start && name == "c" -> {
                    while (row.size <= index) row += ""
                    row[index] = if (kind == "s") strings.getOrNull(value.toIntOrNull() ?: -1)
                        ?: throw IllegalArgumentException("Invalid shared string.") else value
                }
                !start && name == "row" && row.any(String::isNotBlank) -> {
                    require(rows.size <= MAX_ROWS) { "The file contains too many rows." }
                    rows += row.toList()
                }
            }
        }
        return rows
    }

    private fun writeWorkbook(output: OutputStream, rows: List<List<String>>) {
        val spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        val office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        val packageRel = "http://schemas.openxmlformats.org/package/2006/relationships"
        ZipOutputStream(output).use { zip ->
            fun part(path: String, content: String) {
                zip.putNextEntry(ZipEntry(path))
                zip.write(content.encodeToByteArray())
                zip.closeEntry()
            }
            part("[Content_Types].xml", """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>""")
            part("_rels/.rels", """<Relationships xmlns="$packageRel"><Relationship Id="rId1" Type="$office/officeDocument" Target="xl/workbook.xml"/></Relationships>""")
            part("xl/workbook.xml", """<workbook xmlns="$spreadsheet" xmlns:r="$office"><sheets><sheet name="Transactions" sheetId="1" r:id="rId1"/></sheets></workbook>""")
            part("xl/_rels/workbook.xml.rels", """<Relationships xmlns="$packageRel"><Relationship Id="rId1" Type="$office/worksheet" Target="worksheets/sheet1.xml"/></Relationships>""")
            zip.putNextEntry(ZipEntry("xl/worksheets/sheet1.xml"))
            fun write(text: String) = zip.write(text.encodeToByteArray())
            write("""<worksheet xmlns="$spreadsheet"><sheetData>""")
            rows.forEachIndexed { index, row ->
                write("""<row r="${index + 1}">""")
                row.forEach { value ->
                    require(value.length <= 32767) { "A spreadsheet cell is too long." }
                    val text = value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                    write("""<c t="inlineStr"><is><t xml:space="preserve">$text</t></is></c>""")
                }
                write("</row>")
            }
            write("</sheetData></worksheet>")
            zip.closeEntry()
        }
    }
}
