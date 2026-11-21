package io.github.kristallzero.openbudget

import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(AndroidJUnit4::class)
class BudgetSyncTest {
    @Test
    fun emailChangeSendsCurrentPasswordAndKeepsUnsyncedEditsForSignIn() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = context.cacheDir.resolve("credentials-test-" + UUID.randomUUID())
        check(directory.mkdir())
        val local = object : ContextWrapper(context) { override fun getNoBackupFilesDir(): File = directory }
        val storage = BudgetStorage(local)
        val http = BudgetHttp(allowLocalCleartext = true)
        try {
            SyncFixture().use { fixture ->
                val repository = BudgetRepository(storage, http)
                repository.signIn(fixture.address, "mobile@example.test", "fixture-password")
                repository.saveCategory("Pending category", "expense")
                assertFalse(repository.updateCredentials("MOBILE@example.test", null, null))
                val missing = runCatching { repository.updateCredentials("updated@example.test", null, null) }
                assertTrue(missing.exceptionOrNull() is IllegalArgumentException)
                assertFalse(fixture.requests.contains("PATCH /api/v1/account"))

                assertTrue(repository.updateCredentials(" UPDATED@example.test ", "fixture-password", null))
                assertEquals("updated@example.test", repository.state.value.account.email)
                assertEquals(SyncStatus.SIGN_IN_REQUIRED, repository.state.value.syncStatus)
                assertEquals(1, repository.state.value.pending)

                val reopened = BudgetRepository(storage, http)
                reopened.open()
                reopened.sync()
                assertEquals(SyncStatus.SIGN_IN_REQUIRED, reopened.state.value.syncStatus)
                assertEquals("Pending category", reopened.state.value.categories.single().name)
                assertFalse(fixture.requests.contains("POST /api/v1/auth/refresh"))
            }
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun linkedQueueSurvivesRestartAndIncrementalPullRemapsLocalDependencies() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = context.cacheDir.resolve("sync-test-" + UUID.randomUUID())
        check(directory.mkdir())
        val local = object : ContextWrapper(context) { override fun getNoBackupFilesDir(): File = directory }
        try {
            SyncFixture().use { fixture ->
                val first = BudgetRepository(BudgetStorage(local), BudgetHttp(allowLocalCleartext = true))
                first.open()
                first.signIn(fixture.address, "mobile@example.test", "fixture-password")
                assertEquals(SyncStatus.SYNCED, first.state.value.syncStatus)
                first.saveCategory("Food", "expense")
                val pendingCategory = first.state.value.categories.single().id
                first.saveTransaction(TransactionDraft(pendingCategory, "3.50", "USD", "2026-11-19", "Local"))
                assertEquals(2, first.state.value.pending)
                assertEquals(1, fixture.requests.count { it.startsWith("GET /api/v1/records?") })

                val reopened = BudgetRepository(BudgetStorage(local), BudgetHttp(allowLocalCleartext = true))
                reopened.open()
                assertEquals(SyncStatus.OFFLINE, reopened.state.value.syncStatus)
                assertEquals("Local", reopened.state.value.transactions.single().note)
                reopened.sync()
                assertEquals(SyncStatus.SYNCED, reopened.state.value.syncStatus)
                assertEquals(0, reopened.state.value.pending)
                assertEquals(10L, reopened.state.value.transactions.single().categoryId)
                assertEquals(20L, reopened.state.value.transactions.single().id)
                assertTrue(fixture.requests.contains("POST /api/v1/auth/refresh"))

                fixture.addWebTransaction()
                fixture.interruptNextPull()
                reopened.sync()
                assertEquals(SyncStatus.OFFLINE, reopened.state.value.syncStatus)
                assertEquals("Local", reopened.state.value.transactions.single().note)
                reopened.sync()
                assertEquals(2, reopened.state.value.transactions.size)
                assertTrue(reopened.state.value.transactions.any { it.note == "Changed on web" })
                assertTrue(reopened.state.value.transactions.any { it.note == "Edited on web" })
                assertEquals(1, fixture.requests.count { it.startsWith("GET /api/v1/records?") })
                assertEquals(2, fixture.requests.count { it.startsWith("GET /api/v1/categories?") })
                assertTrue(fixture.requests.any { it.startsWith("GET /api/v1/sync/changes?after=2") })
            }
        } finally {
            directory.deleteRecursively()
        }
    }
}

private class SyncFixture : AutoCloseable {
    private val listener = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    val address = "http://127.0.0.1:" + listener.localPort
    val requests = CopyOnWriteArrayList<String>()
    private val lock = Any()
    private val changes = mutableListOf<JSONObject>()
    private var category: JSONObject? = null
    private var record: JSONObject? = null
    private var stopped = false
    private var interrupt = false
    private val worker = Thread {
        try {
            while (true) listener.accept().use(::reply)
        } catch (error: SocketException) {
            if (!listener.isClosed) throw error
        }
    }

    init { worker.start() }

    fun addWebTransaction() = synchronized(lock) {
        val extra = checkNotNull(record).copyObject().put("id", 21L).put("etag", "\"record-21-1-1\"")
            .put("description", "Changed on web").put("position", "2")
        changes += jsonObject("kind" to "records", "id" to 21L, "item" to extra)
        val edited = checkNotNull(record).copyObject().put("etag", "\"record-20-2-1\"").put("description", "Edited on web")
        changes += jsonObject("kind" to "records", "id" to 20L, "item" to edited)
    }

    fun interruptNextPull() = synchronized(lock) { interrupt = true }

    override fun close() {
        if (stopped) return
        stopped = true
        listener.close()
        worker.join(3_000)
    }

    private fun reply(socket: Socket) {
        socket.soTimeout = 3_000
        val reader = socket.getInputStream().bufferedReader()
        val first = reader.readLine().split(" ")
        val verb = first[0]
        val path = first[1]
        val headers = buildMap {
            while (true) {
                val line = reader.readLine()
                if (line.isNullOrEmpty()) break
                put(line.substringBefore(':').lowercase(), line.substringAfter(':').trim())
            }
        }
        val count = headers["content-length"]?.toIntOrNull() ?: 0
        val chars = CharArray(count)
        var offset = 0
        while (offset < count) {
            val read = reader.read(chars, offset, count - offset)
            check(read > 0)
            offset += read
        }
        val request = if (count == 0) JSONObject() else JSONObject(String(chars))
        requests += "$verb $path"
        val response = synchronized(lock) { answer(verb, path, headers, request) }
        val bytes = response.body.toString().encodeToByteArray()
        val status = if (response.status == 201) "Created" else if (response.status == 200) "OK" else "Invalid"
        val output = socket.getOutputStream()
        val head = buildString {
            append("HTTP/1.1 ").append(response.status).append(' ').append(status).append("\r\n")
            append("Content-Type: application/json\r\nContent-Length: ").append(bytes.size).append("\r\nConnection: close\r\n")
            response.headers.forEach { (name, value) -> append(name).append(": ").append(value).append("\r\n") }
            append("\r\n")
        }
        output.write(head.encodeToByteArray())
        output.write(bytes)
        output.flush()
    }

    private fun answer(verb: String, path: String, headers: Map<String, String>, request: JSONObject): HttpResult {
        fun ok(body: JSONObject, extra: Map<String, String> = emptyMap()) = HttpResult(200, body, extra)
        val endpoint = path.substringBefore('?').removePrefix("/api/v1")
        val invalid = HttpResult(400, jsonObject("error" to jsonObject("message" to "Unexpected fixture request.")), emptyMap())
        return when (endpoint) {
            "/auth/login" -> ok(jsonObject("access_token" to "one"), mapOf("Set-Cookie" to "refresh_token=first; Path=/api/v1/auth; HttpOnly"))
            "/auth/refresh" -> {
                if (headers["cookie"] != "refresh_token=first") return invalid
                ok(jsonObject("access_token" to "two"), mapOf("Set-Cookie" to "refresh_token=next; Path=/api/v1/auth; HttpOnly"))
            }
            "/account" -> if (verb == "PATCH") {
                if (request.optString("email") != "updated@example.test" ||
                    request.optString("current_password") != "fixture-password") return invalid
                ok(jsonObject("id" to 1L, "email" to "updated@example.test", "preferences" to defaultPreferences()),
                    mapOf("ETag" to "\"account-1-2\"", "X-Session-Revoked" to "true"))
            } else ok(jsonObject("id" to 1L, "email" to "mobile@example.test",
                "preferences" to defaultPreferences()), mapOf("ETag" to "\"account-1-1\""))
            "/sync/changes" -> {
                val after = Regex("after=([0-9]+)").find(path)?.groupValues?.get(1)?.toInt() ?: changes.size
                if (interrupt && after == 3) {
                    interrupt = false
                    return HttpResult(503, jsonObject("error" to jsonObject("message" to "Interrupted fixture.")), emptyMap())
                }
                val end = if (interrupt && after == 2) 3 else changes.size
                ok(jsonObject("cursor" to end.toString(), "has_more" to (end < changes.size),
                    "record_order_revision" to "\"record-order-1\"", "category_order_revision" to "\"category-order-1\"",
                    "changes" to JSONArray(changes.subList(after, end))))
            }
            "/categories" -> if (verb == "POST") {
                val saved = jsonObject("id" to 10L, "name" to request.getString("name"), "record_type" to request.getString("record_type"),
                    "parent_id" to null, "position" to "1", "etag" to "\"category-10-1\"")
                category = saved
                changes += jsonObject("kind" to "categories", "id" to 10L, "item" to saved)
                HttpResult(201, saved, emptyMap())
            } else ok(jsonObject("items" to JSONArray(), "order_revision" to "\"category-order-1\""))
            "/records" -> if (verb == "POST") {
                if (request.getLong("category_id") != 10L || category == null) return invalid
                val saved = jsonObject("id" to 20L, "category" to jsonObject("id" to 10L, "name" to "Food"),
                    "record_type" to "expense", "occurred_on" to request.getString("occurred_on"), "amount" to request.getString("amount"),
                    "currency" to "USD", "description" to request.getString("description"), "etag" to "\"record-20-1-1\"", "position" to "1",
                    "conversion" to conversionFor("3.50", "USD", "USD", "2026-11-19", JSONObject(), null))
                record = saved
                changes += jsonObject("kind" to "records", "id" to 20L, "item" to saved)
                HttpResult(201, saved, emptyMap())
            } else ok(jsonObject("items" to JSONArray(), "order_revision" to "\"record-order-1\"", "next_cursor" to null))
            else -> invalid
        }
    }
}
