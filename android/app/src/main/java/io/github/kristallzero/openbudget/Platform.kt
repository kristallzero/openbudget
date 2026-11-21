package io.github.kristallzero.openbudget

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.KeyStore
import java.time.LocalDate
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

val DEFAULT_SERVER = BuildConfig.CONFIGURED_SERVER.ifEmpty {
    if (BuildConfig.DEBUG) "http://127.0.0.1:8088" else "https://localhost:8088"
}

private val loopback = setOf("localhost", "127.0.0.1", "[::1]", "::1")

fun normalizeServer(server: String): String {
    val message = "Enter an HTTPS server address."
    val uri = runCatching { URI(server.trim()) }.getOrElse { throw IllegalArgumentException(message) }
    val scheme = uri.scheme?.lowercase(Locale.ROOT)
    val host = uri.host?.lowercase(Locale.ROOT)
    require(host != null && (scheme == "https" || scheme == "http" && host in loopback) &&
        uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
        uri.rawPath in listOf("", "/") && uri.port in -1..65535 && uri.port != 0) { message }
    val port = uri.port.takeUnless { it == 443 && scheme == "https" || it == 80 && scheme == "http" } ?: -1
    return URI(scheme, null, host, port, null, null, null).toASCIIString()
}

class BudgetStorage(context: Context, name: String = "budget-state") {
    init {
        require(name.matches(Regex("[a-z][a-z0-9-]{0,40}")))
    }

    private val file = AtomicFile(context.noBackupFilesDir.resolve("$name.bin"))
    private val keyAlias = if (name == "budget-state") "openbudget.local-budget" else "openbudget.$name"
    private val cipherName = "AES/GCM/NoPadding"

    @Synchronized
    fun read(): JSONObject? {
        val bytes = try { file.readFully() } catch (_: FileNotFoundException) { return null }
        require(bytes.size >= 29 && bytes[0] == 1.toByte()) { "Unsupported local budget storage." }
        val cipher = Cipher.getInstance(cipherName)
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        return JSONObject(cipher.doFinal(bytes, 13, bytes.size - 13).decodeToString())
    }

    @Synchronized
    fun write(root: JSONObject) {
        val cipher = Cipher.getInstance(cipherName)
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val encrypted = cipher.doFinal(root.toString().encodeToByteArray())
        val stream = file.startWrite()
        try {
            stream.write(1)
            stream.write(cipher.iv)
            stream.write(encrypted)
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        check(create) { "The Android keystore cannot open this budget." }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(
                KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
        }.generateKey()
    }
}

data class HttpResult(val status: Int, val body: JSONObject?, val headers: Map<String, String>)

class BudgetHttp(private val allowLocalCleartext: Boolean = false) {
    fun request(
        server: String,
        method: String,
        path: String,
        body: JSONObject? = null,
        headers: Map<String, String> = emptyMap(),
    ): HttpResult {
        val origin = normalizeServer(server)
        require(allowLocalCleartext || origin.startsWith("https://")) { "An HTTPS server address is required." }
        require(method in setOf("GET", "POST", "PATCH", "DELETE") && path.startsWith('/') && !path.startsWith("//"))
        val response = exchange(URI(origin + "/api/v1" + path), method, body, headers, 8_000)
        val parsed = response.text.takeIf { it.isNotBlank() }?.let {
            try { JSONObject(it) } catch (_: JSONException) { null }
        }
        return HttpResult(response.status, parsed, response.headers)
    }

    fun fetchRate(original: String, target: String, date: String? = null): RateObservation? {
        if (!currencyCode.matches(original) || !currencyCode.matches(target) || original == target) return null
        return runCatching {
            val day = date?.let(LocalDate::parse)
            val uri = URI("https://api.frankfurter.dev/v2/rate/$original/$target" + (day?.let { "?date=$it" } ?: ""))
            val response = exchange(uri, "GET", null, emptyMap(), 4_500)
            if (response.status != 200) return null
            val json = JSONObject(response.text)
            val actual = LocalDate.parse(json.getString("date"))
            if (json.optString("base") != original || json.optString("quote") != target || day != null && actual > day) return null
            val rate = rateNumber.find(response.text)?.groupValues?.get(1)?.toBigDecimalOrNull() ?: return null
            if (rate.signum() <= 0) return null
            RateObservation(rate.stripTrailingZeros().toPlainString(), actual.toString())
        }.getOrNull()
    }

    private data class Response(val status: Int, val text: String, val headers: Map<String, String>)

    private fun exchange(
        uri: URI,
        method: String,
        body: JSONObject?,
        headers: Map<String, String>,
        timeout: Int,
    ): Response {
        val connection = uri.toURL().openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.requestMethod = method
        connection.connectTimeout = timeout
        connection.readTimeout = timeout
        connection.useCaches = false
        connection.setRequestProperty("Accept", "application/json")
        try {
            headers.forEach(connection::setRequestProperty)
            if (body != null) {
                val bytes = body.toString().encodeToByteArray()
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            val receivedHeaders = connection.headerFields.entries.mapNotNull { (name, values) ->
                name?.lowercase(Locale.ROOT)?.let { key -> values.firstOrNull()?.let { key to it } }
            }.toMap()
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            return Response(status, stream?.use { readUTF8(it) }.orEmpty(), receivedHeaders)
        } finally {
            connection.disconnect()
        }
    }

    private fun readUTF8(stream: InputStream): String {
        val bytes = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val read = stream.read(buffer)
            if (read < 0) break
            if (bytes.size() + read > 32 * 1024 * 1024) throw IOException("The server response is too large.")
            bytes.write(buffer, 0, read)
        }
        return bytes.toString(Charsets.UTF_8.name())
    }

    private companion object {
        val currencyCode = Regex("[A-Z]{3}")
        val rateNumber = Regex("\"rate\"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)")
    }
}
