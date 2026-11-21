package io.github.kristallzero.openbudget

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.net.URLEncoder
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.UUID

internal fun jsonObject(vararg fields: Pair<String, Any?>): JSONObject =
    JSONObject().apply { fields.forEach { (name, value) -> put(name, value ?: JSONObject.NULL) } }

internal fun JSONObject.copyObject(): JSONObject = JSONObject(toString())
internal fun JSONObject.textOrNull(key: String): String? = if (isNull(key)) null else optString(key)
internal fun JSONObject.idOrNull(key: String): Long? = if (isNull(key)) null else optLong(key)
internal fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
internal fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
internal fun JSONArray.ids(): List<Long> = (0 until length()).map { getLong(it) }
internal fun JSONObject.items(): List<JSONObject> = keys().asSequence().map { getJSONObject(it) }.toList()
internal fun JSONObject.item(id: Long): JSONObject? = optJSONObject(id.toString())
internal fun JSONObject.setItem(row: JSONObject) { put(row.getLong("id").toString(), row) }
internal fun JSONObject.overlay(source: JSONObject): JSONObject = copyObject().apply {
    source.keys().forEach { key -> put(key, source.get(key)) }
}
internal fun String.urlEncode(): String = URLEncoder.encode(this, Charsets.UTF_8.name())
internal fun String.sha256(): String = MessageDigest.getInstance("SHA-256")
    .digest(toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

internal fun defaultPreferences(): JSONObject = jsonObject(
    "theme" to "system", "language" to "en", "date_format" to "DD.MM.YYYY",
    "timezone" to ZoneId.systemDefault().id, "main_currency" to "USD",
    "record_sort" to "occurred_on", "record_sort_direction" to "desc",
    "category_sort" to "manual", "category_sort_direction" to "asc"
)

internal fun newWorkspace(account: JSONObject? = null): JSONObject = jsonObject(
    "account" to (account ?: jsonObject("id" to -1L, "preferences" to defaultPreferences())),
    "records" to JSONObject(), "categories" to JSONObject(), "queue" to JSONArray(),
    "ready" to (account == null), "next_id" to -1L, "rates" to JSONObject(),
    "installation" to UUID.randomUUID().toString()
)

internal fun JSONObject.allocateLocalId(): Long = getLong("next_id").also { put("next_id", it - 1) }

internal data class ProjectedLedger(val records: JSONObject, val categories: JSONObject, var account: JSONObject) {
    fun apply(entry: JSONObject) {
        entry.optJSONArray("record_deletions")?.ids()?.forEach { records.remove(it.toString()) }
        entry.optJSONArray("category_deletions")?.ids()?.forEach { categories.remove(it.toString()) }
        applyRows(records, entry, "records")
        applyRows(categories, entry, "categories")
        entry.optJSONObject("account")?.let { row ->
            val patch = if (entry.getString("kind") == "currency") {
                jsonObject("main_currency" to entry.getString("target_currency"))
            } else {
                entry.getJSONObject("body").getJSONObject("preferences")
            }
            account = account.copyObject()
                .put("preferences", account.getJSONObject("preferences").overlay(patch))
                .put("etag", row.getString("etag"))
        }
    }

    private fun applyRows(table: JSONObject, entry: JSONObject, key: String) {
        for (row in entry.optJSONArray(key)?.objects().orEmpty()) {
            val id = row.getLong("id")
            if (entry.optBoolean("move") && id != entry.getLong("target")) {
                table.item(id)?.let { current -> table.setItem(current.copyObject().put("position", row.getString("position"))) }
            } else {
                table.setItem(row)
            }
        }
    }
}

internal fun JSONObject.projectLedger(): ProjectedLedger {
    val projection = ProjectedLedger(
        getJSONObject("records").copyObject(), getJSONObject("categories").copyObject(),
        getJSONObject("account").copyObject()
    )
    val blocked = mutableSetOf<String>()
    for (entry in getJSONArray("queue").objects()) {
        if (entry.has("conflict") || entry.getJSONArray("dependencies").strings().any(blocked::contains)) {
            blocked += entry.getString("key")
        } else {
            projection.apply(entry)
        }
    }
    return projection
}

internal fun JSONObject.applyLocally(entry: JSONObject) {
    val ledger = ProjectedLedger(getJSONObject("records"), getJSONObject("categories"), getJSONObject("account"))
    ledger.apply(entry)
    put("account", ledger.account)
}

internal fun categoryBranch(rootId: Long, categories: JSONObject): Set<Long> {
    val children = categories.items().groupBy { it.idOrNull("parent_id") }
    val seen = linkedSetOf<Long>()
    val pending = ArrayDeque<Long>()
    pending.add(rootId)
    while (pending.isNotEmpty()) {
        val id = pending.removeFirst()
        if (seen.add(id)) children[id].orEmpty().forEach { pending.addLast(it.getLong("id")) }
    }
    return seen
}

internal fun categoryPath(id: Long, categories: JSONObject): List<String> {
    val names = ArrayDeque<String>()
    val seen = hashSetOf<Long>()
    var current: Long? = id
    while (current != null && seen.add(current)) {
        val category = categories.item(current) ?: break
        names.addFirst(category.getString("name"))
        current = category.idOrNull("parent_id")
    }
    return names.toList()
}

internal fun JSONObject.recordCategory(): Long = getJSONObject("category").getLong("id")

internal fun validateCategoryParent(id: Long?, parentId: Long?, type: String, categories: JSONObject) {
    var current = parentId
    var depth = 1
    val ancestors = hashSetOf<Long>()
    while (current != null) {
        require(current != id && ancestors.add(current)) { "A category cannot contain itself." }
        val parent = categories.item(current) ?: throw IllegalArgumentException("Parent category was removed.")
        require(parent.getString("record_type") == type) { "Choose a category of the same type." }
        depth++
        current = parent.idOrNull("parent_id")
    }
    val subtreeDepth = if (id == null) 0 else categoryBranch(id, categories)
        .maxOf { categoryPath(it, categories).size - categoryPath(id, categories).size }
    require(depth + subtreeDepth <= 5) { "Categories can be nested at most five levels." }
}

internal fun deletionSnapshot(categoryIds: List<Long>, recordIds: List<Long>): String = buildString {
    categoryIds.sorted().forEach { append("category:").append(it).append('\n') }
    recordIds.sorted().forEach { append("record:").append(it).append('\n') }
}.sha256()

internal fun recordDigest(rows: List<JSONObject>): String = buildString {
    rows.sortedBy { it.getLong("id") }.forEach { append(it.getLong("id")).append(':').append(it.getString("etag")).append('\n') }
}.sha256()

internal fun newWrite(kind: String, method: String, target: Long?, tag: String?, body: JSONObject?): JSONObject =
    jsonObject("kind" to kind, "method" to method, "target" to target, "tag" to tag,
        "body" to body, "key" to UUID.randomUUID().toString(), "dependencies" to JSONArray())

internal fun JSONObject.markLocal(row: JSONObject): JSONObject =
    row.put("etag", "\"local-${getString("key")}\"")

internal fun JSONObject.addDependencies(prior: List<JSONObject>) {
    put("dependencies", JSONArray(prior.map { it.getString("key") }.distinct()))
}

internal fun JSONObject.expectedOrder(kind: String): String? {
    val base = textOrNull("${kind}_order_revision") ?: return null
    val deltas = getJSONArray("queue").objects().sumOf { it.optJSONObject("order_delta")?.optLong(kind) ?: 0L }
    return addOrderRevision(base, deltas)
}

internal fun addOrderRevision(base: String, delta: Long): String? {
    val number = base.substringAfterLast('-').trimEnd('"').toLongOrNull() ?: return null
    return base.substringBeforeLast('-') + "-" + (number + delta) + "\""
}

internal fun ledgerRecordFingerprint(record: JSONObject, categories: JSONObject): String = JSONArray(listOf(
    record.optString("record_type"), record.optString("occurred_on"),
    record.getString("amount").toBigDecimal().stripTrailingZeros().toPlainString(), record.getString("currency"),
    JSONArray(categoryPath(record.recordCategory(), categories).map { it.trim().lowercase(Locale.ROOT) }),
    record.textOrNull("description")?.trim().orEmpty()
)).toString()

internal val categoryTypes = setOf("expense", "income")

/* Supported currencies and minor-unit precision from backend/internal/money. */
private val threeMinorDigits = """
    BHD IQD JOD KWD LYD OMR TND
""".trim().split(Regex("\\s+")).toSet()

private val zeroMinorDigits = """
    BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF
""".trim().split(Regex("\\s+")).toSet()

private val twoMinorDigits = """
    AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF
    CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL
    HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP
    MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD
    SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS
    VED VES WST YER ZAR ZMW ZWG
""".trim().split(Regex("\\s+")).toSet()

internal fun decimalPrecision(currency: String): Int = when (currency) {
    in threeMinorDigits -> 3
    in zeroMinorDigits -> 0
    in twoMinorDigits -> 2
    else -> throw IllegalArgumentException("Unsupported currency.")
}

internal fun validAmount(amount: String, currency: String): String {
    val raw = amount.trim().replace(',', '.')
    require(raw.matches(Regex("[0-9]+(?:\\.[0-9]+)?"))) { "Enter a positive decimal amount." }
    val decimal = raw.toBigDecimal()
    val precision = decimalPrecision(currency)
    require(decimal.signum() > 0 && decimal.stripTrailingZeros().scale() <= precision &&
        decimal.movePointRight(precision).toBigInteger().toString().length <= 38) { "Amount is out of range or uses too many decimals." }
    return decimal.setScale(precision).toPlainString()
}

internal fun validRate(rate: String): String {
    val raw = rate.trim().replace(',', '.')
    require(raw.matches(Regex("[0-9]+(?:\\.[0-9]+)?"))) { "Enter a positive decimal exchange rate." }
    val decimal = raw.toBigDecimal().stripTrailingZeros()
    require(decimal.signum() > 0 && decimal.scale() <= 18 && decimal.precision() - decimal.scale() <= 38) {
        "Exchange rate is out of range or uses too many decimals."
    }
    return decimal.toPlainString()
}

internal fun cachedRate(rates: JSONObject, original: String, target: String, date: String): JSONObject? {
    val wanted = LocalDate.parse(date)
    return rates.items().asSequence()
        .filter { it.getString("original") == original && it.getString("target") == target }
        .minWithOrNull(compareBy<JSONObject> { kotlin.math.abs(ChronoUnit.DAYS.between(wanted, LocalDate.parse(it.getString("date")))) }
            .thenBy { it.getString("date") })
}

internal fun JSONObject.cacheRate(original: String, target: String, date: String, rate: String) {
    put("$original/$target/$date", jsonObject("original" to original, "target" to target, "date" to date, "rate" to rate))
}

internal fun conversionFor(
    amount: String, original: String, target: String, date: String, rates: JSONObject, manual: String?,
    previous: JSONObject? = null
): JSONObject {
    val rate: String?
    val effectiveDate: String?
    val source: String
    val status: String
    val prior = previous?.takeIf {
        it.optString("source_currency") == original && it.optString("target_currency") == target &&
            it.optString("rate").isNotBlank() && it.optString("status") != "missing"
    }
    when {
        manual != null -> {
            rate = validRate(manual)
            require(original != target || rate == "1") { "Same-currency rate must be 1." }
            effectiveDate = date
            source = "manual"
            status = ""
        }
        original == target -> {
            rate = "1"
            effectiveDate = date
            source = "identity"
            status = ""
        }
        prior != null -> {
            rate = prior.textOrNull("rate")?.takeIf(String::isNotBlank)
            effectiveDate = prior.textOrNull("effective_date")?.takeIf(String::isNotBlank)
            source = prior.optString("source", "cached")
            status = prior.optString("status")
        }
        else -> {
            val cached = cachedRate(rates, original, target, date)
            rate = cached?.getString("rate")
            effectiveDate = cached?.getString("date")
            source = when (effectiveDate) {
                null -> "unavailable"
                date -> "frankfurter"
                else -> "cached"
            }
            status = when (effectiveDate) {
                null -> "missing"
                date -> ""
                else -> "provisional"
            }
        }
    }
    val converted = rate?.let { amount.toBigDecimal().multiply(it.toBigDecimal())
        .setScale(decimalPrecision(target), RoundingMode.HALF_EVEN) } ?: BigDecimal.ZERO.setScale(decimalPrecision(target))
    require(converted.unscaledValue().toString().length <= 38) { "Converted amount is out of range." }
    val requested = if (manual == null && prior != null) prior.optString("requested_date", date) else date
    return jsonObject("source_amount" to amount, "source_precision" to decimalPrecision(original),
        "source_currency" to original, "target_currency" to target, "rate" to rate.orEmpty(),
        "requested_date" to requested, "effective_date" to effectiveDate.orEmpty(), "source" to source,
        "converted_amount" to converted.toPlainString()).apply { if (status.isNotBlank()) put("status", status) }
}

internal fun JSONObject.writeConversion(record: JSONObject, previous: JSONObject?, manual: String?) {
    val fx = record.getJSONObject("conversion")
    if (manual != null) {
        put("manual_rate", validRate(manual))
    } else if (record.getString("currency") != fx.getString("target_currency") &&
        (previous == null || previous.optString("occurred_on") != record.getString("occurred_on") ||
            previous.optString("currency") != record.getString("currency"))) {
        put("deferred_conversion", if (fx.optString("rate").isBlank()) JSONObject() else jsonObject(
            "rate" to fx.getString("rate"), "effective_date" to fx.getString("effective_date")))
    }
}

internal fun nowIso(): String = Instant.now().toString()
