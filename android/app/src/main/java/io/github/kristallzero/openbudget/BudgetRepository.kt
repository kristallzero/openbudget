package io.github.kristallzero.openbudget

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.UUID

class BudgetRepository(private val store: BudgetStorage, private val http: BudgetHttp) {
    private val mutex = Mutex()
    private val output = MutableStateFlow(BudgetState())
    val state: StateFlow<BudgetState> = output
    private var root: JSONObject? = null
    private var accessToken: String? = null
    private var sessionScope: String? = null
    private var status = SyncStatus.STARTING
    private val rateAttempts = mutableMapOf<String, Long>()
    private var reconciliationOffset = 0

    suspend fun open() = serial { loaded() }

    suspend fun signIn(server: String, email: String, password: String, register: Boolean = false) = serial {
        loaded()
        val origin = normalizeServer(server)
        val credentials = jsonObject("email" to email.trim(), "password" to password)
        if (register) credentials.put("timezone", ZoneId.systemDefault().id)
        val response = http.request(origin, "POST", if (register) "/auth/register" else "/auth/login", credentials)
        val bearer = response.requireBody().getString("access_token")
        val cookie = response.refreshCookie() ?: throw IOException("The server did not provide a refresh session.")
        val account = readAccount(origin, bearer)
        val scope = "$origin|${account.getLong("id")}"
        val linked = workspaces().optJSONObject(scope)?.copyObject() ?: newWorkspace(account)
        val downloaded = download(origin, bearer, linked, account)
        downloaded.put("refresh_token", cookie)
        val candidate = currentRoot().copyObject()
            .put("active", scope)
            .put("server", origin)
        candidate.getJSONObject("workspaces").put(scope, downloaded)
        persist(candidate)
        accessToken = bearer
        sessionScope = scope
        status = SyncStatus.SYNCED
        publish()
    }

    suspend fun signOut() = serial {
        loaded()
        if (isGuest()) return@serial
        val refresh = workspace().textOrNull("refresh_token")
        val origin = server()
        val candidate = currentRoot().copyObject().put("active", GUEST)
        candidate.getJSONObject("workspaces").getJSONObject(scope()).remove("refresh_token")
        persist(candidate)
        accessToken = null
        sessionScope = null
        status = SyncStatus.GUEST
        publish()
        if (refresh != null) {
            try { http.request(origin, "POST", "/auth/logout", headers = mapOf("Cookie" to "refresh_token=$refresh")) }
            catch (_: IOException) { /* Local sign-out is already durable. */ }
        }
    }

    suspend fun sync() = serial {
        loaded()
        if (isGuest()) {
            warmRates()
            return@serial
        }
        updateStatus(SyncStatus.SYNCING)
        try {
            val account = currentSession()
            if (!workspace().optBoolean("ready")) replaceWorkspace(download(server(), bearer(), workspace(), account))
            replay()
            val current = currentSession()
            replaceWorkspace(download(server(), bearer(), workspace(), current))
            reconcileRates()
            warmRates()
            updateStatus(if (workspace().pending().any { it.has("conflict") }) SyncStatus.CONFLICT else SyncStatus.SYNCED)
        } catch (_: SignInNeeded) {
            updateStatus(SyncStatus.SIGN_IN_REQUIRED)
        } catch (_: IOException) {
            updateStatus(SyncStatus.OFFLINE)
        }
    }

    suspend fun saveTransaction(draft: TransactionDraft, id: Long? = null) = serial {
        edit { working -> stageTransaction(working, draft, id) }
    }

    internal suspend fun saveReportPeriod(period: BudgetReportSelection) = serial {
        edit { it.put("report_period", period.toJson()) }
    }

    suspend fun deleteTransaction(id: Long) = serial {
        edit { working ->
            val record = working.projectLedger().records.item(id) ?: throw IllegalArgumentException("Transaction was removed.")
            val entry = newWrite("records", "DELETE", id, record.getString("etag"), null)
                .put("record_deletions", JSONArray(listOf(id)))
                .put("order_delta", jsonObject("record" to 1L))
            selectDependencies(working, entry, id, listOf(record.getString("etag")))
            stage(working, entry)
        }
    }

    suspend fun saveCategory(name: String, type: String, parentId: Long? = null, id: Long? = null) = serial {
        edit { working -> stageCategory(working, name, type, parentId, id) }
    }

    suspend fun previewDeleteCategory(id: Long): CategoryDeletion = serial {
        loaded()
        previewDeletion(workspace().projectLedger(), id)
    }

    suspend fun deleteCategory(preview: CategoryDeletion) = serial {
        edit { working ->
            val local = working.projectLedger()
            require(preview == previewDeletion(local, preview.id)) { "The branch changed. Review the new deletion preview." }
            val category = checkNotNull(local.categories.item(preview.id))
            val categories = categoryBranch(preview.id, local.categories).toList()
            val records = local.records.items().filter { it.recordCategory() in categories }.map { it.getLong("id") }
            val entry = newWrite("categories", "DELETE", preview.id, category.getString("etag"), null)
                .put("category_deletions", JSONArray(categories))
                .put("record_deletions", JSONArray(records))
                .put("order_delta", jsonObject("category" to 1L, "record" to if (records.isEmpty()) 0L else 1L))
            entry.addDependencies(working.pending().filter {
                val target = it.idOrNull("target")
                it.getString("kind") == "currency" ||
                    target in (if (it.getString("kind") == "categories") categories else records)
            })
            stage(working, entry)
        }
    }

    suspend fun moveCategory(id: Long, parentId: Long?, beforeId: Long?) = serial {
        edit { working ->
            val local = working.projectLedger()
            val current = local.categories.item(id) ?: throw IllegalArgumentException("Category was removed.")
            val type = current.getString("record_type")
            validateCategoryParent(id, parentId, type, local.categories)
            val siblings = local.categories.items().filter { it.idOrNull("parent_id") == parentId && it.getString("record_type") == type }
            val reordered = arrange(siblings, current.copyObject().put("parent_id", parentId ?: JSONObject.NULL), beforeId)
            val unchanged = current.idOrNull("parent_id") == parentId &&
                siblings.sortedWith(positionComparator).map { it.getLong("id") } == reordered.map { it.getLong("id") }
            if (unchanged) return@edit
            val body = jsonObject("parent_id" to parentId, "order_revision" to working.expectedOrder("category") )
            beforeId?.let { body.put("before_id", it) }
            val entry = newWrite("categories", "POST", id, current.getString("etag"), body).put("move", true)
                .put("order_delta", jsonObject("category" to 1L))
            reordered.find { it.getLong("id") == id }?.let {
                entry.markLocal(it)
                if (parentId != current.idOrNull("parent_id")) it.put("updated_at", nowIso())
            }
            entry.put("categories", JSONArray(reordered))
            selectDependencies(working, entry, id,
                listOfNotNull(current.getString("etag"), parentId?.let(local.categories::item)?.textOrNull("etag"),
                    beforeId?.let(local.categories::item)?.textOrNull("etag")), "category")
            stage(working, entry)
        }
    }

    suspend fun moveTransaction(id: Long, date: String, beforeId: Long?) = serial {
        edit { working ->
            val day = validDate(date)
            val local = working.projectLedger()
            val current = local.records.item(id) ?: throw IllegalArgumentException("Transaction was removed.")
            val siblings = local.records.items().filter { it.getString("occurred_on") == day }
            val reordered = arrange(siblings, current.copyObject().put("occurred_on", day), beforeId)
            val unchanged = current.getString("occurred_on") == day &&
                siblings.sortedWith(positionComparator).map { it.getLong("id") } == reordered.map { it.getLong("id") }
            if (unchanged) return@edit
            val body = jsonObject("occurred_on" to day, "order_revision" to working.expectedOrder("record"))
            beforeId?.let { body.put("before_id", it) }
            val entry = newWrite("records", "POST", id, current.getString("etag"), body).put("move", true)
                .put("order_delta", jsonObject("record" to 1L))
            reordered.find { it.getLong("id") == id }?.let {
                if (current.getString("occurred_on") != day) it.put("updated_at", nowIso())
                entry.markLocal(it)
            }
            entry.put("records", JSONArray(reordered))
            selectDependencies(working, entry, id, listOfNotNull(
                current.getString("etag"), beforeId?.let(local.records::item)?.textOrNull("etag")
            ), "record")
            stage(working, entry)
        }
    }

    suspend fun updatePreferences(preferences: BudgetPreferences) = serial {
        edit { working ->
            val account = working.projectLedger().account
            val previous = account.getJSONObject("preferences")
            val editable = preferences.toJson().also { it.remove("main_currency") }
            val patch = JSONObject()
            editable.keys().forEach { field ->
                val value = editable.getString(field)
                if (value != previous.optString(field)) patch.put(field, value)
            }
            if (patch.length() == 0) return@edit
            validatePreferences(editable)
            val entry = newWrite("account", "PATCH", account.getLong("id"), account.optString("etag"),
                jsonObject("preferences" to patch))
            val changed = entry.markLocal(account.copyObject().put("preferences", previous.overlay(patch)))
            entry.put("account", changed)
            selectDependencies(working, entry, account.getLong("id"), listOf(account.optString("etag")))
            stage(working, entry)
        }
    }

    suspend fun updateCredentials(email: String?, currentPassword: String?, newPassword: String?): Boolean = serial {
        loaded()
        require(!isGuest()) { "Sign in to edit account credentials." }
        val previous = currentSession()
        val tag = previous.getString("etag")
        val body = JSONObject()
        email?.trim()?.lowercase(Locale.ROOT)?.takeUnless { it == previous.getString("email") }?.let { body.put("email", it) }
        newPassword?.takeIf(String::isNotBlank)?.let { body.put("new_password", it) }
        if (body.length() == 0) return@serial false
        require(!currentPassword.isNullOrBlank()) { "Enter your current password." }
        body.put("current_password", currentPassword)
        val response = http.request(server(), "PATCH", "/account", body, authHeaders(bearer()) +
            mapOf("Idempotency-Key" to UUID.randomUUID().toString(), "If-Match" to tag))
        val updated = verifyAccount(response.requireBody().copyObject().put("etag", response.headers["etag"]
            ?: throw IOException("The account response has no revision.")))
        val revoked = response.headers["x-session-revoked"] == "true"
        val prior = workspace()
        val candidate = if (!revoked && updated.getJSONObject("preferences").getString("main_currency") !=
            prior.getJSONObject("account").getJSONObject("preferences").getString("main_currency")) {
            download(server(), bearer(), prior, updated)
        } else {
            prior.copyObject().put("account", updated)
        }
        candidate.pending().filter { it.getString("kind") == "account" && !it.has("conflict") &&
            it.textOrNull("tag") == tag }.forEach { it.put("tag", updated.getString("etag")) }
        if (revoked) {
            candidate.remove("refresh_token")
            accessToken = null
            sessionScope = null
            status = SyncStatus.SIGN_IN_REQUIRED
        }
        replaceWorkspace(candidate)
        revoked
    }

    suspend fun previewCurrency(target: String, manualRates: Map<Long, String> = emptyMap()): CurrencyReview = serial {
        loaded()
        buildCurrencyReview(workspace(), target.trim().uppercase(Locale.ROOT), manualRates)
    }

    suspend fun applyCurrency(review: CurrencyReview, allowMissing: Boolean) = serial {
        edit { working ->
            val local = working.projectLedger()
            val manual = review.rows.mapNotNull { row ->
                row.conversion?.rate?.takeIf { row.conversion.source == "manual" }?.let { row.transaction.id to it }
            }.toMap()
            val checked = buildCurrencyReview(working, review.target, manual)
            require(checked == review) { "The journal changed. Review the conversion again." }
            require(allowMissing || review.rows.none { it.conversion?.status == "missing" }) {
                "Confirm how to handle missing exchange rates."
            }
            val account = local.account
            val previous = account.getJSONObject("preferences").getString("main_currency")
            val entry = newWrite("currency", "POST", account.getLong("id"), null, null)
            val changed = review.rows.map { row ->
                val record = checkNotNull(local.records.item(row.transaction.id)).copyObject()
                val conversion = conversionFor(record.getString("amount"), record.getString("currency"), review.target,
                    record.getString("occurred_on"), working.getJSONObject("rates"), manual[row.transaction.id])
                record.put("conversion", conversion)
                entry.markLocal(record)
            }
            entry.put("reviewed_records", JSONArray(local.records.items().map {
                jsonObject("id" to it.getLong("id"), "etag" to it.getString("etag"))
            }))
            entry.put("from_currency", previous)
            entry.put("target_currency", review.target)
            entry.put("records", JSONArray(changed))
            entry.put("account", entry.markLocal(account.copyObject().put("preferences",
                account.getJSONObject("preferences").copyObject().put("main_currency", review.target))))
            entry.addDependencies(working.pending())
            stage(working, entry)
        }
    }

    suspend fun mergeGuest(review: MergeReview, keepSeparate: Boolean, skipIds: Set<Long>) = serial {
        loaded()
        require(!isGuest() && workspace().optBoolean("ready")) { "Connect to a budget before merging." }
        if (!keepSeparate) {
            val authenticated = currentSession()
            replaceWorkspace(download(server(), bearer(), workspace(), authenticated))
        }
        val current = mergeReview(workspace()) ?: throw IllegalStateException("The guest budget is already reviewed.")
        require(current.token == review.token || keepSeparate) { "The budgets changed. Review matching transactions again." }
        val allowed = current.duplicates.associate { it.local.id to it.matches.map(BudgetTransaction::id) }
        val matches = mutableSetOf<Long>()
        for (id in skipIds) {
            val match = allowed[id]?.firstOrNull { it !in matches }
                ?: throw IllegalArgumentException("A matching server transaction can only be used once.")
            matches += match
        }
        edit { working ->
            if (!keepSeparate) {
                val guest = workspaces().getJSONObject(GUEST).projectLedger()
                val batch = batchFor(working)
                val mapping = mutableMapOf<Long, Long>()
                guest.categories.items().sortedBy { categoryPath(it.getLong("id"), guest.categories).size }.forEach { category ->
                    val parent = category.idOrNull("parent_id")?.let(mapping::getValue)
                    val type = category.getString("record_type")
                    val newId = categoryByName(batch.ledger.categories, type, category.getString("name"), parent)
                        ?: stageCategory(working, category.getString("name"), type, parent, null, batch)
                    mapping[category.getLong("id")] = newId
                }
                for (record in guest.records.items()) {
                    if (record.getLong("id") in skipIds) continue
                    val fx = record.getJSONObject("conversion")
                    val manual = fx.getString("rate").takeIf { fx.getString("source") == "manual" &&
                        fx.getString("target_currency") == batch.ledger.account.getJSONObject("preferences").getString("main_currency") }
                    stageTransaction(working, TransactionDraft(mapping.getValue(record.recordCategory()),
                        record.getString("amount"), record.getString("currency"), record.getString("occurred_on"),
                        record.textOrNull("description").orEmpty(), manual), null, record.portableIdentity(), fx.toConversion(), batch)
                }
            }
            working.put("reviewed_guest", true)
        }
    }

    suspend fun resolveConflict(id: String, keepLocal: Boolean) = serial {
        edit { working ->
            val queue = working.pending()
            val entry = queue.firstOrNull { it.getString("key") == id && it.has("conflict") }
                ?: throw IllegalArgumentException("The conflict has already been resolved.")
            if (keepLocal) {
                val conflict = entry.getJSONObject("conflict")
                val tag = conflict.optJSONObject("remote")?.textOrNull("etag")
                require(mayKeepLocal(entry) && !tag.isNullOrBlank()) { "Review the current version before trying the change again." }
                val newKey = UUID.randomUUID().toString()
                val previousTag = localTag(id)
                entry.put("key", newKey).put("tag", tag).remove("conflict")
                replaceDependencyTags(queue, id, newKey, previousTag, localTag(newKey))
                working.put("queue", JSONArray(queue))
            } else {
                val removed = linkedSetOf(id)
                for (item in queue) if (item.getJSONArray("dependencies").strings().any(removed::contains)) {
                    removed += item.getString("key")
                }
                working.put("queue", JSONArray(queue.filter { it.getString("key") !in removed }))
            }
        }
        if (!isGuest() && workspace().pending().none { it.has("conflict") }) updateStatus(SyncStatus.OFFLINE)
    }

    suspend fun importRows(rows: List<PortableRow>) = serial {
        edit { working ->
            val batch = batchFor(working)
            val identities = batch.ledger.records.items().mapNotNull { it.portableIdentity() }.toMutableSet()
            val main = batch.ledger.account.getJSONObject("preferences").getString("main_currency")
            for (row in rows) {
                if (row.identity != null && !identities.add(row.identity)) continue
                require(row.categoryPath.size in 1..5) { "Every transaction needs a valid category path." }
                var parentId: Long? = null
                for (part in row.categoryPath) {
                    parentId = categoryByName(batch.ledger.categories, row.type, part, parentId)
                        ?: stageCategory(working, part, row.type, parentId, null, batch)
                }
                val manual = row.manualRate.takeIf { row.conversion == null || row.conversion.target == main }
                stageTransaction(working, TransactionDraft(requireNotNull(parentId), row.amount, row.currency,
                    row.date, row.note, manual), null, row.identity, row.conversion, batch)
            }
        }
    }

    private suspend fun <T> serial(action: suspend () -> T): T = withContext(Dispatchers.IO) { mutex.withLock { action() } }

    private fun loaded() {
        if (root != null) return
        val saved = store.read()
        if (saved != null) root = saved
        else persist(jsonObject("version" to 1, "active" to GUEST, "server" to DEFAULT_SERVER,
            "workspaces" to jsonObject(GUEST to newWorkspace())))
        require(currentRoot().getInt("version") == 1) { "Unsupported budget storage version." }
        status = when {
            isGuest() -> SyncStatus.GUEST
            workspace().textOrNull("refresh_token") == null -> SyncStatus.SIGN_IN_REQUIRED
            else -> SyncStatus.OFFLINE
        }
        publish()
    }

    private fun currentRoot() = checkNotNull(root)
    private fun scope() = currentRoot().getString("active")
    private fun server() = currentRoot().getString("server")
    private fun isGuest() = scope() == GUEST
    private fun workspaces() = currentRoot().getJSONObject("workspaces")
    private fun workspace() = workspaces().getJSONObject(scope())
    private fun JSONObject.pending() = getJSONArray("queue").objects()

    private fun persist(candidate: JSONObject) {
        store.write(candidate)
        root = candidate
    }

    private fun replaceWorkspace(updated: JSONObject) {
        val candidate = currentRoot().copyObject()
        candidate.getJSONObject("workspaces").put(scope(), updated)
        persist(candidate)
        publish()
    }

    private fun edit(action: (JSONObject) -> Unit) {
        loaded()
        val working = workspace().copyObject()
        action(working)
        replaceWorkspace(working)
    }

    private class Batch(
        val ledger: ProjectedLedger,
        val pendingByTag: MutableMap<String, JSONObject>,
        val currency: JSONObject?,
        val positions: MutableMap<String, Long>,
    )

    private fun batchFor(working: JSONObject): Batch {
        val ledger = working.projectLedger()
        val pending = working.pending()
        return Batch(ledger, pending.associateBy { localTag(it.getString("key")) }.toMutableMap(),
            pending.lastOrNull { it.getString("kind") == "currency" },
            ledger.records.items().groupBy { it.getString("occurred_on") }.mapValues { (_, rows) ->
                rows.maxOf { it.optLong("position") }
            }.toMutableMap())
    }

    private fun stage(working: JSONObject, entry: JSONObject, batch: Batch? = null) {
        if (isGuest()) working.applyLocally(entry)
        else working.getJSONArray("queue").put(entry)
        batch?.ledger?.apply(entry)
        if (batch != null && !isGuest()) batch.pendingByTag[localTag(entry.getString("key"))] = entry
    }

    private fun stageCategory(working: JSONObject, name: String, type: String, parentId: Long?, id: Long?, batch: Batch? = null): Long {
        require(type in categoryTypes) { "Choose income or expense." }
        val label = validLabel(name)
        val local = batch?.ledger ?: working.projectLedger()
        val old = id?.let { local.categories.item(it) ?: throw IllegalArgumentException("Category was removed.") }
        require(old == null || old.getString("record_type") == type) { "A category type cannot change." }
        val parent = if (old != null) old.idOrNull("parent_id") else parentId
        validateCategoryParent(id, parent, type, local.categories)
        require(local.categories.items().none {
            it.getLong("id") != id && it.getString("record_type") == type && it.getString("name").equals(label, ignoreCase = true)
        }) { "A category with this name already exists." }
        val target = id ?: working.allocateLocalId()
        if (old?.getString("name") == label) return target
        val request = if (old == null) jsonObject("name" to label, "record_type" to type, "parent_id" to parent)
            else jsonObject("name" to label)
        val position = old?.getLong("position") ?: (local.categories.items().filter {
            it.getString("record_type") == type && it.idOrNull("parent_id") == parent
        }.maxOfOrNull { it.optLong("position") } ?: 0) + 1
        val entry = newWrite("categories", if (old == null) "POST" else "PATCH", target, old?.textOrNull("etag"), request)
        val row = entry.markLocal(jsonObject("id" to target, "name" to label, "record_type" to type,
            "parent_id" to parent, "position" to position.toString(), "created_at" to (old?.textOrNull("created_at") ?: nowIso()),
            "updated_at" to nowIso()))
        entry.put("categories", JSONArray(listOf(row)))
        if (old == null) entry.put("order_delta", jsonObject("category" to 1L))
        selectDependencies(working, entry, target,
            listOfNotNull(old?.textOrNull("etag"), parent?.let(local.categories::item)?.textOrNull("etag")), batch = batch)
        stage(working, entry, batch)
        return target
    }

    private fun stageTransaction(
        working: JSONObject, draft: TransactionDraft, id: Long?,
        identity: PortableIdentity? = null, imported: BudgetConversion? = null, batch: Batch? = null
    ): Long {
        val local = batch?.ledger ?: working.projectLedger()
        val old = id?.let { local.records.item(it) ?: throw IllegalArgumentException("Transaction was removed.") }
        val category = local.categories.item(draft.categoryId) ?: throw IllegalArgumentException("Choose an existing category.")
        require(old == null || category.getString("record_type") == old.getString("record_type")) {
            "Choose a category of the same type."
        }
        val date = validDate(draft.date)
        val currency = draft.currency.trim().uppercase(Locale.ROOT)
        val amount = validAmount(draft.amount, currency)
        val note = draft.note.trim().takeIf(String::isNotEmpty)
        require((note?.codePointCount(0, note.length) ?: 0) <= 128) { "Description is too long." }
        val manual = draft.manualRate?.trim()?.takeIf(String::isNotEmpty)
        if (old != null && manual == null && imported == null && old.recordCategory() == draft.categoryId &&
            old.getString("occurred_on") == date && old.getString("amount") == amount && old.getString("currency") == currency &&
            old.textOrNull("description") == note) return old.getLong("id")
        val main = local.account.getJSONObject("preferences").getString("main_currency")
        val previous = old?.optJSONObject("conversion")
        val conversion = if (manual == null && currency != main && imported?.target == main &&
            !imported.rate.isNullOrBlank() && !imported.rateDate.isNullOrBlank()) {
            conversionFor(amount, currency, main, date, JSONObject(), imported.rate)
                .put("source", "cached").put("status", "provisional").put("effective_date", validDate(imported.rateDate))
        } else conversionFor(amount, currency, main, date, working.getJSONObject("rates"), manual, previous)
        val target = id ?: working.allocateLocalId()
        val sameDay = old?.getString("occurred_on") == date
        val position = when {
            sameDay -> old.optLong("position")
            batch != null -> ((batch.positions[date] ?: 0) + 1).also { batch.positions[date] = it }
            else -> (local.records.items().filter { it.getString("occurred_on") == date }.maxOfOrNull { it.optLong("position") } ?: 0) + 1
        }
        val body = jsonObject("category_id" to draft.categoryId, "occurred_on" to date, "amount" to amount,
            "currency" to currency, "description" to note)
        if (old != null && currency != old.getString("currency")) body.put("currency_change_confirmed", true)
        val row = jsonObject("id" to target, "category" to jsonObject("id" to draft.categoryId, "name" to category.getString("name")),
            "record_type" to category.getString("record_type"), "occurred_on" to date, "amount" to amount, "currency" to currency,
            "description" to note, "conversion" to conversion, "position" to position.toString(),
            "created_at" to (old?.textOrNull("created_at") ?: nowIso()), "updated_at" to nowIso())
        val portable = identity ?: old?.portableIdentity() ?: if (old == null) PortableIdentity(
            "android:" + workspaces().getJSONObject(GUEST).getString("installation"),
            local.account.getLong("id").takeIf { it > 0 }?.toString() ?: "local", UUID.randomUUID().toString()
        ) else null
        portable?.let { row.put("portable", jsonObject("source" to it.source, "account" to it.account, "id" to it.id)) }
        body.writeConversion(row, old, manual)
        val entry = newWrite("records", if (old == null) "POST" else "PATCH", target, old?.textOrNull("etag"), body)
        entry.put("records", JSONArray(listOf(entry.markLocal(row))))
        if (!sameDay) entry.put("order_delta", jsonObject("record" to 1L))
        selectDependencies(working, entry, target, listOfNotNull(old?.textOrNull("etag"), category.textOrNull("etag")), batch = batch)
        stage(working, entry, batch)
        return target
    }

    private fun selectDependencies(
        working: JSONObject, entry: JSONObject, id: Long, etags: List<String>, orderKind: String? = null, batch: Batch? = null
    ) {
        if (batch != null) {
            entry.addDependencies(listOfNotNull(batch.currency) + etags.mapNotNull(batch.pendingByTag::get))
            return
        }
        val kind = entry.getString("kind")
        entry.addDependencies(working.pending().filter {
            val previousKind = it.getString("kind")
            previousKind == "currency" ||
                previousKind == kind && it.idOrNull("target") == id ||
                localTag(it.getString("key")) in etags ||
                orderKind != null && (it.optJSONObject("order_delta")?.optLong(orderKind) ?: 0L) > 0
        })
    }

    private fun arrange(rows: List<JSONObject>, moved: JSONObject, beforeId: Long?): List<JSONObject> {
        val target = moved.getLong("id")
        val peers = rows.filter { it.getLong("id") != target }.sortedWith(positionComparator).map { it.copyObject() }.toMutableList()
        val index = if (beforeId == null) peers.size else peers.indexOfFirst { it.getLong("id") == beforeId }
        require(index >= 0) { "The destination changed. Review the order again." }
        peers.add(index, moved)
        peers.forEachIndexed { i, row -> row.put("position", (i + 1L).toString()) }
        return peers
    }

    private fun categoryByName(categories: JSONObject, type: String, name: String, parent: Long?): Long? =
        categories.items().firstOrNull {
            it.getString("record_type") == type && it.idOrNull("parent_id") == parent &&
                it.getString("name").equals(name.trim(), ignoreCase = true)
        }?.getLong("id")

    private fun previewDeletion(local: ProjectedLedger, id: Long): CategoryDeletion {
        val category = local.categories.item(id) ?: throw IllegalArgumentException("Category was removed.")
        val categories = categoryBranch(id, local.categories).toList()
        val records = local.records.items().filter { it.recordCategory() in categories }.map { it.getLong("id") }
        return CategoryDeletion(id, categories.size, records.size,
            (deletionSnapshot(categories, records) + category.optString("etag")).sha256())
    }

    private fun buildCurrencyReview(working: JSONObject, target: String, manual: Map<Long, String>): CurrencyReview {
        decimalPrecision(target)
        val ledger = working.projectLedger()
        val account = ledger.account.getJSONObject("preferences")
        require(target != account.getString("main_currency")) { "Choose a different reporting currency." }
        val records = ledger.records.items().sortedBy { it.getLong("id") }
        val revision = (account.getString("main_currency") + target + recordDigest(records)).sha256()
        return CurrencyReview(revision, target, records.map { row ->
            val record = row.toTransaction()
            val conversion = conversionFor(record.amount, record.currency, target, record.date,
                working.getJSONObject("rates"), manual[record.id])
            CurrencyReviewRow(record, conversion.toConversion())
        })
    }

    private fun currentSession(): JSONObject {
        if (sessionScope != scope() || accessToken == null) renew()
        return try {
            verifyAccount(readAccount(server(), bearer()))
        } catch (error: ApiFailure) {
            if (error.status != 401) throw error
            renew()
            verifyAccount(readAccount(server(), bearer()))
        }
    }

    private fun verifyAccount(account: JSONObject): JSONObject {
        if (account.getLong("id") != workspace().getJSONObject("account").getLong("id")) throw SignInNeeded()
        return account
    }

    private fun renew() {
        val refresh = workspace().textOrNull("refresh_token") ?: throw SignInNeeded()
        val response = http.request(server(), "POST", "/auth/refresh", headers = mapOf("Cookie" to "refresh_token=$refresh"))
        if (response.status == 401) {
            val candidate = workspace().copyObject()
            candidate.remove("refresh_token")
            replaceWorkspace(candidate)
            accessToken = null
            sessionScope = null
            throw SignInNeeded()
        }
        val token = response.requireBody().getString("access_token")
        val next = response.refreshCookie() ?: throw IOException("The server did not rotate the refresh session.")
        val candidate = workspace().copyObject().put("refresh_token", next)
        replaceWorkspace(candidate)
        accessToken = token
        sessionScope = scope()
    }

    private fun bearer() = accessToken ?: throw SignInNeeded()

    private fun readAccount(origin: String, bearer: String): JSONObject {
        val response = http.request(origin, "GET", "/account", headers = authHeaders(bearer))
        return response.requireBody().copyObject()
            .put("etag", response.headers["etag"] ?: throw IOException("The account response has no revision."))
    }

    private fun authHeaders(bearer: String) = mapOf("Authorization" to "Bearer $bearer")

    private fun download(origin: String, bearer: String, previous: JSONObject, account: JSONObject): JSONObject {
        val cursor = previous.textOrNull("cursor")
        if (previous.optBoolean("ready") && cursor != null) {
            val incremental = pullDelta(origin, bearer, previous, cursor, account)
            if (incremental != null) return incremental
        }
        return bootstrap(origin, bearer, previous, account)
    }

    private fun bootstrap(origin: String, bearer: String, previous: JSONObject, initialAccount: JSONObject): JSONObject {
        val headers = authHeaders(bearer)
        repeat(3) { attempt ->
            val startResponse = http.request(origin, "GET", "/sync/changes", headers = headers)
            val start = if (startResponse.status == 404) null else parseFeed(startResponse.requireBody())
            val account = if (attempt == 0 && start == null) initialAccount else readAccount(origin, bearer)
            if (account.getLong("id") != initialAccount.getLong("id")) throw SignInNeeded()
            val categories = JSONObject()
            val records = JSONObject()
            var categoryRevision: String? = null
            var consistentCategories = true
            for (type in categoryTypes) {
                val page = http.request(origin, "GET", "/categories?record_type=$type&sort=manual&direction=asc", headers = headers)
                    .requireBody()
                val revision = page.textOrNull("order_revision")
                if (categoryRevision != null && categoryRevision != revision) {
                    consistentCategories = false
                    break
                }
                categoryRevision = revision
                flattenCategories(page.getJSONArray("items"), categories)
            }
            if (!consistentCategories) return@repeat
            var next: String? = null
            val seen = hashSetOf<String>()
            var recordRevision: String? = null
            do {
                val suffix = next?.let { "&cursor=${it.urlEncode()}" }.orEmpty()
                val response = http.request(origin, "GET", "/records?record_type=all&sort=occurred_on&direction=desc&limit=1000$suffix",
                    headers = headers)
                if (next != null && response.status == 400) break
                val page = response.requireBody()
                val revision = page.textOrNull("order_revision")
                if (recordRevision != null && recordRevision != revision) break
                recordRevision = revision
                page.getJSONArray("items").objects().forEach(records::setItem)
                next = page.textOrNull("next_cursor")
                if (next != null && !seen.add(next)) throw IOException("The server repeated a history page.")
            } while (next != null)
            if (next != null) return@repeat
            if (start != null) {
                val end = parseFeed(http.request(origin, "GET", "/sync/changes", headers = headers).requireBody())
                if (end.cursor != start.cursor) return@repeat
            }
            if (validSnapshot(categories, records, account)) {
                return saveSnapshot(previous, account, categories, records, start?.cursor,
                    start?.recordOrder ?: recordRevision, start?.categoryOrder ?: categoryRevision)
            }
        }
        throw IOException("The budget changed while it was downloading. Try again.")
    }

    private fun pullDelta(
        origin: String, bearer: String, previous: JSONObject, cursor: String, account: JSONObject
    ): JSONObject? {
        val categories = previous.getJSONObject("categories").copyObject()
        val records = previous.getJSONObject("records").copyObject()
        var next = cursor
        var feed: Feed
        do {
            val response = http.request(origin, "GET", "/sync/changes?after=${next.urlEncode()}&limit=1000",
                headers = authHeaders(bearer))
            if (response.status in setOf(404, 409)) return null
            feed = parseFeed(response.requireBody())
            if (feed.cursor.toLong() < next.toLong() || feed.more && feed.cursor == next) {
                throw IOException("The server repeated a sync page.")
            }
            for (change in feed.changes.objects()) {
                val target = when (change.getString("kind")) {
                    "categories" -> categories
                    "records" -> records
                    else -> throw IOException("The server returned an unknown change.")
                }
                val id = change.getLong("id")
                val row = change.optJSONObject("item")
                if (change.isNull("item") && change.has("item")) target.remove(id.toString())
                else if (row == null || id != row.getLong("id")) throw IOException("The server returned an invalid change.")
                else target.setItem(row)
            }
            next = feed.cursor
        } while (feed.more)
        val recent = readAccount(origin, bearer)
        if (recent.getLong("id") != account.getLong("id")) throw SignInNeeded()
        if (!validSnapshot(categories, records, recent)) throw IOException("The budget changed while it was downloading. Try again.")
        return saveSnapshot(previous, recent, categories, records, feed.cursor, feed.recordOrder, feed.categoryOrder)
    }

    private data class Feed(
        val cursor: String, val changes: JSONArray, val more: Boolean, val recordOrder: String, val categoryOrder: String
    )

    private fun parseFeed(value: JSONObject): Feed {
        val cursor = value.optString("cursor")
        if (!cursor.matches(Regex("[0-9]+")) || cursor.toLongOrNull() == null) {
            throw IOException("The server returned an invalid sync cursor.")
        }
        return Feed(cursor, value.getJSONArray("changes"), value.getBoolean("has_more"),
            value.getString("record_order_revision"), value.getString("category_order_revision"))
    }

    private fun flattenCategories(rows: JSONArray, output: JSONObject) {
        rows.objects().forEach { category ->
            val row = category.copyObject()
            row.remove("children")
            output.setItem(row)
            category.optJSONArray("children")?.let { flattenCategories(it, output) }
        }
    }

    private fun validSnapshot(categories: JSONObject, records: JSONObject, account: JSONObject): Boolean {
        val main = account.getJSONObject("preferences").getString("main_currency")
        return categories.items().all { it.idOrNull("parent_id")?.let(categories::item) != null || it.isNull("parent_id") } &&
            records.items().all { record ->
                record.optJSONObject("conversion")?.optString("target_currency") == main &&
                    categories.item(record.recordCategory())?.optString("record_type") == record.optString("record_type")
            }
    }

    private fun saveSnapshot(
        previous: JSONObject, account: JSONObject, categories: JSONObject, records: JSONObject,
        cursor: String?, recordOrder: String?, categoryOrder: String?
    ): JSONObject = previous.copyObject()
        .put("account", account)
        .put("categories", categories)
        .put("records", records)
        .put("cursor", cursor ?: JSONObject.NULL)
        .put("record_order_revision", recordOrder ?: JSONObject.NULL)
        .put("category_order_revision", categoryOrder ?: JSONObject.NULL)
        .put("ready", true)
        .put("last_sync", nowIso())
        .apply {
            val identities = getJSONObject("records")
            val prior = previous.getJSONObject("records")
            identities.items().forEach { row ->
                prior.item(row.getLong("id"))?.optJSONObject("portable")?.let { row.put("portable", it) }
                rememberRate(getJSONObject("rates"), row)
            }
        }

    private fun replay() {
        while (true) {
            val queue = workspace().pending()
            val keys = queue.map { it.getString("key") }.toSet()
            val entry = queue.firstOrNull { !it.has("conflict") && it.getJSONArray("dependencies").strings().none(keys::contains) }
                ?: return
            val response = write(entry)
            when {
                response.status in 200..299 -> acknowledge(entry, response)
                response.status >= 500 || response.status in setOf(408, 425, 429) -> throw response.failure()
                else -> recordConflict(entry, response)
            }
        }
    }

    private fun write(entry: JSONObject): HttpResult {
        val headers = linkedMapOf("Idempotency-Key" to entry.getString("key"))
        entry.textOrNull("tag")?.takeIf(String::isNotBlank)?.let { headers["If-Match"] = it }
        val kind = entry.getString("kind")
        val method = entry.getString("method")
        val id = entry.idOrNull("target")
        val path = when {
            kind == "currency" -> "/sync/main-currency"
            kind == "account" -> "/account"
            entry.optBoolean("move") -> "/$kind/$id/move"
            method == "POST" -> "/$kind"
            method == "DELETE" && kind == "categories" -> {
                val categories = entry.getJSONArray("category_deletions").ids()
                val records = entry.getJSONArray("record_deletions").ids()
                "/categories/$id?expected_category_count=${categories.size}&expected_record_count=${records.size}&expected_snapshot=${deletionSnapshot(categories, records)}"
            }
            else -> "/$kind/$id"
        }
        val body = if (kind == "currency") currencyBody(entry) else entry.optJSONObject("body")
        fun send(): HttpResult = http.request(server(), method, path, body, headers + authHeaders(bearer()))
        val first = send()
        if (first.status != 401) return first
        renew()
        verifyAccount(readAccount(server(), bearer()))
        val second = send()
        if (second.status == 401) throw SignInNeeded()
        return second
    }

    private fun currencyBody(entry: JSONObject): JSONObject {
        val conversions = entry.getJSONArray("records").objects().mapNotNull { record ->
            val fx = record.getJSONObject("conversion")
            if (fx.getString("source_currency") == fx.getString("target_currency") || fx.optString("status") == "missing") null
            else jsonObject("id" to record.getLong("id")).apply {
                if (fx.getString("source") == "manual") put("manual_rate", fx.getString("rate"))
                else put("deferred_conversion", jsonObject("rate" to fx.getString("rate"),
                    "effective_date" to fx.getString("effective_date")))
            }
        }
        return jsonObject("source_currency" to entry.getString("from_currency"), "target_currency" to entry.getString("target_currency"),
            "record_revision" to recordDigest(entry.getJSONArray("reviewed_records").objects()), "rates" to JSONArray(conversions))
    }

    private fun acknowledge(entry: JSONObject, response: HttpResult) {
        val key = entry.getString("key")
        val kind = entry.getString("kind")
        val target = entry.idOrNull("target")
        val candidate: JSONObject
        var acknowledged: JSONObject? = null
        if (kind == "currency") {
            val account = currentSession()
            candidate = download(server(), bearer(), workspace(), account)
        } else {
            candidate = workspace().copyObject()
            candidate.applyLocally(entry)
            val body = response.body
            if (kind == "account") {
                acknowledged = response.requireBody().copyObject().put("etag", response.headers["etag"]
                    ?: throw IOException("The account response has no revision."))
                candidate.put("account", acknowledged)
            } else if (entry.getString("method") != "DELETE") {
                val row = if (entry.optBoolean("move")) body?.optJSONObject(if (kind == "records") "record" else "category") else body
                if (row == null || row.getLong("id") <= 0) throw IOException("The server omitted the saved resource.")
                acknowledged = row
                val table = candidate.getJSONObject(kind)
                val prior = target?.let(table::item)
                if (kind == "records") prior?.optJSONObject("portable")?.let { row.put("portable", it) }
                if (target != null && target != row.getLong("id")) table.remove(target.toString())
                table.setItem(row)
                if (kind == "records") rememberRate(candidate.getJSONObject("rates"), row)
            }
            val deltas = entry.optJSONObject("order_delta")
            deltas?.keys()?.forEach { order ->
                val field = "${order}_order_revision"
                val base = candidate.textOrNull(field)
                val confirmed = if (entry.optBoolean("move")) body?.textOrNull("order_revision") else null
                if (confirmed != null) candidate.put(field, confirmed)
                else if (base != null) addOrderRevision(base, deltas.getLong(order))?.let { candidate.put(field, it) }
            }
        }
        val rest = candidate.pending().filter { it.getString("key") != key }
        for (queued in rest) {
            if (target != null && acknowledged != null && acknowledged.optLong("id") > 0 && acknowledged.getLong("id") != target) {
                remapQueued(queued, kind, target, acknowledged)
            }
            refreshQueuedTags(queued, entry, acknowledged, candidate)
            queued.put("dependencies", JSONArray(queued.getJSONArray("dependencies").strings().filterNot { it == key }))
        }
        candidate.put("queue", JSONArray(rest))
        replaceWorkspace(candidate)
    }

    private fun refreshQueuedTags(queued: JSONObject, entry: JSONObject, serverRow: JSONObject?, candidate: JSONObject) {
        val tag = localTag(entry.getString("key"))
        val kind = queued.getString("kind")
        val target = queued.idOrNull("target")
        val records = candidate.getJSONObject("records")
        if (queued.textOrNull("tag") == tag) {
            val remote = if (entry.getString("kind") == "currency") {
                if (kind == "account") candidate.getJSONObject("account") else target?.let(records::item)
            } else serverRow
            remote?.textOrNull("etag")?.let { queued.put("tag", it) }
        }
        if (kind != "currency") return
        queued.getJSONArray("reviewed_records").objects().forEach { row ->
            if (row.textOrNull("etag") != tag) return@forEach
            val server = records.item(row.getLong("id"))
            server?.textOrNull("etag")?.let { row.put("etag", it) }
        }
    }

    private fun remapQueued(queued: JSONObject, kind: String, from: Long, row: JSONObject) {
        val to = row.getLong("id")
        val queuedKind = queued.getString("kind")
        if (queuedKind == kind) queued.replaceId("target", from, to)
        val body = queued.optJSONObject("body")
        if (kind == "categories") {
            body?.replaceId("category_id", from, to)
            body?.replaceId("parent_id", from, to)
            queued.optJSONArray("categories")?.objects()?.forEach {
                it.replaceId("id", from, to)
                it.replaceId("parent_id", from, to)
            }
            queued.optJSONArray("records")?.objects()?.forEach {
                val category = it.getJSONObject("category")
                if (category.optLong("id") == from) category.put("id", to).put("name", row.getString("name"))
            }
        } else if (kind == "records") {
            queued.optJSONArray("records")?.objects()?.forEach { it.replaceId("id", from, to) }
            queued.optJSONArray("reviewed_records")?.objects()?.forEach { it.replaceId("id", from, to) }
        }
        if (queuedKind == kind) {
            body?.replaceId("before_id", from, to)
            body?.replaceId("after_id", from, to)
        }
        val deletions = if (kind == "categories") "category_deletions" else "record_deletions"
        queued.optJSONArray(deletions)?.let { ids ->
            queued.put(deletions, JSONArray(ids.ids().map { if (it == from) to else it }))
        }
    }

    private fun JSONObject.replaceId(field: String, from: Long, to: Long) {
        if (idOrNull(field) == from) put(field, to)
    }

    private fun replaceDependencyTags(entries: List<JSONObject>, priorKey: String, newKey: String, prior: String, next: String) {
        entries.forEach { entry ->
            entry.put("dependencies", JSONArray(entry.getJSONArray("dependencies").strings().map { if (it == priorKey) newKey else it }))
            if (entry.textOrNull("tag") == prior) entry.put("tag", next)
            entry.optJSONObject("account")?.replaceTag(prior, next)
            for (field in listOf("categories", "records", "reviewed_records")) {
                entry.optJSONArray(field)?.objects()?.forEach { it.replaceTag(prior, next) }
            }
        }
    }

    private fun JSONObject.replaceTag(prior: String, next: String) {
        if (textOrNull("etag") == prior) put("etag", next)
    }

    private fun recordConflict(entry: JSONObject, response: HttpResult) {
        val kind = entry.getString("kind")
        val target = entry.idOrNull("target")
        val remote = when {
            kind in setOf("account", "currency") -> currentSession()
            target == null || target < 0 -> null
            else -> http.request(server(), "GET", "/$kind/$target", headers = authHeaders(bearer())).body
                ?.takeIf { it.optLong("id") == target }
        }
        val candidate = workspace().copyObject()
        val prior = candidate.pending().first { it.getString("key") == entry.getString("key") }
        prior.put("conflict", jsonObject("message" to response.failure().message, "remote" to remote, "status" to response.status))
        replaceWorkspace(candidate)
    }

    private fun mayKeepLocal(entry: JSONObject): Boolean =
        entry.optJSONObject("conflict")?.optInt("status") == 412 &&
            entry.getString("method") == "PATCH" && entry.getString("kind") in setOf("categories", "records", "account")

    private fun updateStatus(value: SyncStatus) {
        status = value
        publish()
    }

    private fun mergeReview(working: JSONObject): MergeReview? {
        if (isGuest() || working.optBoolean("reviewed_guest") || !working.optBoolean("ready")) return null
        val guest = workspaces().getJSONObject(GUEST).projectLedger()
        if (guest.records.length() == 0 && guest.categories.length() == 0) return null
        val linked = working.projectLedger()
        val groups = linked.records.items().groupBy { ledgerRecordFingerprint(it, linked.categories) }
        val matches = guest.records.items().mapNotNull { row ->
            val remote = groups[ledgerRecordFingerprint(row, guest.categories)] ?: return@mapNotNull null
            DuplicateCandidate(row.toTransaction(), remote.map { it.toTransaction() })
        }
        val fingerprint = JSONArray(listOf(scope(), recordDigest(guest.records.items()),
            guest.categories.toString(), recordDigest(linked.records.items()), linked.categories.toString())).toString().sha256()
        return MergeReview(fingerprint, guest.records.length(), matches)
    }

    private fun publish() {
        val working = workspace()
        val ledger = working.projectLedger()
        val conflicts = working.pending().mapNotNull { entry ->
            val conflict = entry.optJSONObject("conflict") ?: return@mapNotNull null
            val kind = entry.getString("kind")
            val remote = conflict.optJSONObject("remote")
            val activeRow = when (kind) {
                "records" -> entry.optJSONArray("records")?.objects()?.firstOrNull { it.optLong("id") == entry.optLong("target") }
                "categories" -> entry.optJSONArray("categories")?.objects()?.firstOrNull { it.optLong("id") == entry.optLong("target") }
                else -> entry.optJSONObject("account")
            }
            val label = when {
                kind == "currency" -> "Reporting currency"
                kind == "account" -> "Preferences"
                entry.optBoolean("move") && kind == "categories" -> "Move category"
                entry.optBoolean("move") -> "Move transaction"
                entry.getString("method") == "DELETE" && kind == "categories" -> "Delete category branch"
                entry.getString("method") == "DELETE" -> "Delete transaction"
                kind == "categories" -> "Category edit"
                else -> "Transaction edit"
            }
            val summary = activeRow?.let(::summarize)?.takeIf(String::isNotBlank)
            BudgetConflict(entry.getString("key"), label, listOfNotNull(summary, conflict.textOrNull("message")).joinToString(" · "),
                remote?.let(::summarize), mayKeepLocal(entry) && !remote?.textOrNull("etag").isNullOrBlank())
        }
        output.value = BudgetState(account = ledger.account.toAccount(), server = server(),
            transactions = ledger.records.items().map { it.toTransaction() },
            categories = ledger.categories.items().map { it.toCategory() },
            syncStatus = status, pending = working.getJSONArray("queue").length(),
            lastSync = working.textOrNull("last_sync"), conflicts = conflicts,
            mergeReview = mergeReview(working), ready = working.optBoolean("ready"),
            installationId = workspaces().getJSONObject(GUEST).getString("installation"),
            reportPeriod = working.optJSONObject("report_period")?.toReportPeriod(),
            reportWorkspace = scope())
    }

    private fun summarize(row: JSONObject): String {
        val details = listOfNotNull(row.textOrNull("name"), row.textOrNull("amount")?.let { "$it ${row.optString("currency")}" },
            row.textOrNull("occurred_on"), row.textOrNull("description"), row.optJSONObject("preferences")?.textOrNull("main_currency"))
        return details.joinToString(" · ")
    }

    private fun reconcileRates() {
        val pending = workspace().pending()
        if (pending.any { it.getString("kind") == "currency" }) return
        val excluded = pending.filter { it.getString("kind") == "records" }.mapNotNull { it.idOrNull("target") }.toSet()
        val unsettled = workspace().getJSONObject("records").items().filter {
            it.getLong("id") !in excluded && it.getJSONObject("conversion").optString("status") in setOf("missing", "provisional")
        }
        if (unsettled.isEmpty()) return
        val start = reconciliationOffset % unsettled.size
        val candidates = (unsettled.drop(start) + unsettled.take(start)).take(4)
        reconciliationOffset = (start + candidates.size) % unsettled.size
        val updated = workspace().copyObject()
        val table = updated.getJSONObject("records")
        var changed = false
        for (row in candidates) {
            val key = "${scope()}/${row.getLong("id")}/${row.getString("etag")}"
            if (!reserveRateAttempt(key)) continue
            val response = http.request(server(), "POST", "/records/${row.getLong("id")}/reconcile-rate",
                headers = authHeaders(bearer()) + ("If-Match" to row.getString("etag")))
            if (response.status == 401) return
            val replacement = response.body?.takeIf {
                response.status == 200 && it.getLong("id") == row.getLong("id") && it.getString("etag") != row.getString("etag")
            } ?: continue
            row.optJSONObject("portable")?.let { replacement.put("portable", it) }
            table.setItem(replacement)
            rememberRate(updated.getJSONObject("rates"), replacement)
            changed = true
        }
        if (changed) replaceWorkspace(updated)
    }

    private suspend fun warmRates() {
        val working = workspace().copyObject()
        val projected = working.projectLedger()
        val records = projected.records.items()
        val rates = working.getJSONObject("rates")
        val foreign = records.filter { it.getJSONObject("conversion").optString("status") in setOf("missing", "provisional") }
        val target = projected.account.getJSONObject("preferences").getString("main_currency")
        val requests = linkedSetOf<Triple<String, String, String?>>()
        if (isGuest()) foreign.forEach { row ->
            requests += Triple(row.getString("currency"), target, row.getString("occurred_on"))
        }
        records.map { it.getString("currency") }.filter { it != target }.forEach { requests += Triple(it, target, null) }
        val batch = requests.asSequence().filter { reserveRateAttempt(it.toString()) }.take(4).toList()
        val results = coroutineScope {
            batch.map { (original, quote, date) ->
                async { http.fetchRate(original, quote, date)?.let { Triple(original, quote, it) } }
            }.awaitAll().filterNotNull()
        }
        if (results.isEmpty()) return
        results.forEach { (original, quote, observed) -> rates.cacheRate(original, quote, observed.date, observed.rate) }
        if (isGuest()) {
            val table = working.getJSONObject("records")
            for (row in foreign) {
                val snapshot = conversionFor(row.getString("amount"), row.getString("currency"), target,
                    row.getString("occurred_on"), rates, null)
                table.setItem(row.put("conversion", snapshot))
            }
        }
        replaceWorkspace(working)
    }

    private fun reserveRateAttempt(key: String): Boolean {
        val now = System.currentTimeMillis()
        if (now - (rateAttempts[key] ?: 0) < 30_000) return false
        if (rateAttempts.size > 1_000) rateAttempts.entries.removeAll { now - it.value >= 30_000 }
        rateAttempts[key] = now
        return true
    }

    private fun rememberRate(rates: JSONObject, row: JSONObject) {
        val fx = row.optJSONObject("conversion") ?: return
        if (fx.optString("source") != "frankfurter" || fx.optString("rate").isBlank()) return
        rates.cacheRate(fx.getString("source_currency"), fx.getString("target_currency"),
            fx.getString("effective_date"), fx.getString("rate"))
    }

    private fun validatePreferences(prefs: JSONObject) {
        fun requireOne(key: String, values: Set<String>) {
            require(prefs.optString(key) in values) { "Invalid budget preference." }
        }
        requireOne("theme", setOf("system", "light", "dark"))
        requireOne("language", setOf("en", "ru"))
        requireOne("date_format", setOf("DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"))
        requireOne("record_sort", setOf("occurred_on", "created_at", "updated_at"))
        requireOne("category_sort", setOf("manual", "name", "created_at", "updated_at"))
        requireOne("record_sort_direction", setOf("asc", "desc"))
        requireOne("category_sort_direction", setOf("asc", "desc"))
        try { ZoneId.of(prefs.getString("timezone")) }
        catch (_: java.time.DateTimeException) { throw IllegalArgumentException("Invalid time zone.") }
    }

    private fun validLabel(value: String): String {
        val name = value.trim()
        require(name.isNotEmpty() && name.codePointCount(0, name.length) <= 128) { "Enter a category name up to 128 characters." }
        return name
    }

    private fun validDate(value: String): String {
        val date = try { LocalDate.parse(value.trim()) }
            catch (_: java.time.DateTimeException) { throw IllegalArgumentException("Use a valid date in YYYY-MM-DD form.") }
        require(date.year in 1..9999) { "Date is outside the supported range." }
        return date.toString()
    }

    private fun localTag(key: String) = "\"local-$key\""

    private fun HttpResult.refreshCookie(): String? = headers["set-cookie"]?.substringBefore(';')
        ?.trim()?.takeIf { it.startsWith("refresh_token=") }?.substringAfter('=')?.takeIf(String::isNotBlank)

    private fun HttpResult.requireBody(): JSONObject {
        if (status !in 200..299) throw failure()
        return body ?: throw IOException("The server returned an empty response.")
    }

    private fun HttpResult.failure() = ApiFailure(status,
        body?.optJSONObject("error")?.optString("message")?.takeIf(String::isNotBlank) ?: "Server request failed ($status).")

    private class ApiFailure(val status: Int, message: String) : IOException(message)
    private class SignInNeeded : IOException("Sign in again to synchronize.")

    companion object {
        private const val GUEST = "guest"
        private val positionComparator = compareBy<JSONObject> { it.optLong("position") }.thenBy { it.getLong("id") }
    }
}

private fun JSONObject.toAccount() = BudgetAccount(getLong("id"), optString("email"),
    getJSONObject("preferences").toPreferences(), optString("etag"))

private fun JSONObject.toPreferences(): BudgetPreferences {
    val defaults = defaultPreferences()
    fun read(name: String) = optString(name, defaults.getString(name))
    return BudgetPreferences(currency = read("main_currency"), theme = read("theme"), language = read("language"),
        dateFormat = read("date_format"), timezone = read("timezone"), recordSort = read("record_sort"),
        recordDirection = read("record_sort_direction"), categorySort = read("category_sort"),
        categoryDirection = read("category_sort_direction"))
}

private fun BudgetPreferences.toJson() = jsonObject("main_currency" to currency, "theme" to theme,
    "language" to language, "date_format" to dateFormat, "timezone" to timezone,
    "record_sort" to recordSort, "record_sort_direction" to recordDirection, "category_sort" to categorySort,
    "category_sort_direction" to categoryDirection)

private fun JSONObject.toCategory() = BudgetCategory(getLong("id"), getString("name"), getString("record_type"),
    idOrNull("parent_id"), optLong("position"), optString("etag"), optString("created_at"), optString("updated_at"))

private fun JSONObject.toConversion() = BudgetConversion(getString("target_currency"),
    textOrNull("converted_amount")?.takeUnless { optString("status") == "missing" },
    textOrNull("rate")?.takeIf(String::isNotBlank), textOrNull("effective_date")?.takeIf(String::isNotBlank),
    optString("status"), optString("source"))

private fun JSONObject.toTransaction() = BudgetTransaction(getLong("id"), recordCategory(), getString("record_type"),
    getString("amount"), getString("currency"), getString("occurred_on"), textOrNull("description").orEmpty(),
    optLong("position"), optString("etag"), optJSONObject("conversion")?.toConversion(), optString("created_at"),
    optString("updated_at"), portableIdentity())

private fun JSONObject.portableIdentity() = optJSONObject("portable")?.let {
    PortableIdentity(it.getString("source"), it.getString("account"), it.getString("id"))
}
