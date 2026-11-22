package io.github.kristallzero.openbudget

import android.content.SharedPreferences
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.util.Locale

private const val RELEASES = "https://github.com/kristallzero/openbudget/releases"
private const val UPDATE_MANIFEST = "$RELEASES/latest/download/openbudget-update.json"
private const val CHECK_INTERVAL_MS = 3_600_000L
private const val MAX_MANIFEST_BYTES = 65_536
private val versionPattern = Regex("(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})")

internal fun androidReleaseVersion(version: String, platforms: Set<String>, installed: String): String? {
    val published = versionPattern.matchEntire(version)?.groupValues?.drop(1)?.map(String::toInt) ?: return null
    val current = versionPattern.matchEntire(installed)?.groupValues?.drop(1)?.map(String::toInt) ?: return null
    if ("android" !in platforms) return null
    return version.takeIf {
        published.zip(current).firstOrNull { (left, right) -> left != right }?.let { (left, right) -> left > right } == true
    }
}

internal fun androidReleaseUrl(version: String): String {
    require(versionPattern.matches(version))
    return "$RELEASES/tag/v$version"
}

internal enum class UpdateCheckStatus { IDLE, CHECKING, CURRENT, FAILED }

internal data class BudgetUpdateState(
    val available: String? = null,
    val dismissed: Set<String> = emptySet(),
    val status: UpdateCheckStatus = UpdateCheckStatus.IDLE,
) {
    val banner get() = available?.takeUnless(dismissed::contains)
}

internal class BudgetUpdates(
    private val preferences: SharedPreferences,
    private val lookup: () -> String? = ::findRelease,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val output = MutableStateFlow(BudgetUpdateState(
        available = preferences.getString("available_version", null)
            ?.let { androidReleaseVersion(it, setOf("android"), BuildConfig.VERSION_NAME) },
        dismissed = preferences.getStringSet("dismissed_versions", emptySet()).orEmpty().toSet(),
    ))
    val state: StateFlow<BudgetUpdateState> = output
    private var checking = false
    private var reportResult = false

    suspend fun check(manual: Boolean) {
        val time = now()
        val lastCheck = preferences.getLong("last_check", 0)
        if (manual) {
            reportResult = true
            output.value = output.value.copy(status = UpdateCheckStatus.CHECKING)
        }
        if (checking || !manual && lastCheck > 0 && time - lastCheck in 0L until CHECK_INTERVAL_MS) return
        checking = true
        preferences.edit().putLong("last_check", time).apply()
        try {
            val version = withContext(Dispatchers.IO) { lookup() }
            preferences.edit().putString("available_version", version).apply()
            output.value = output.value.copy(
                available = version,
                status = if (reportResult && version == null) UpdateCheckStatus.CURRENT else UpdateCheckStatus.IDLE,
            )
        } catch (error: Exception) {
            if (error is CancellationException) {
                if (reportResult) output.value = output.value.copy(status = UpdateCheckStatus.IDLE)
                throw error
            }
            if (reportResult) output.value = output.value.copy(status = UpdateCheckStatus.FAILED)
        } finally {
            checking = false
            reportResult = false
        }
    }

    fun dismiss(version: String) {
        if (output.value.available != version) return
        val dismissed = output.value.dismissed + version
        preferences.edit().putStringSet("dismissed_versions", dismissed).apply()
        output.value = output.value.copy(dismissed = dismissed)
    }
}

private fun findRelease(): String? {
    var endpoint = URI(UPDATE_MANIFEST)
    repeat(4) {
        val host = endpoint.host?.lowercase(Locale.ROOT)
        if (endpoint.scheme != "https" || endpoint.rawUserInfo != null || endpoint.port !in listOf(-1, 443) ||
            host !in setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com")) {
            throw IOException("Unexpected update server.")
        }
        val connection = endpoint.toURL().openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 5_000
        connection.readTimeout = 5_000
        connection.useCaches = false
        connection.setRequestProperty("Accept", "application/json")
        try {
            when (connection.responseCode) {
                200 -> {
                    val bytes = connection.inputStream.use { input ->
                        val output = ByteArrayOutputStream()
                        val buffer = ByteArray(4096)
                        while (true) {
                            val count = input.read(buffer)
                            if (count == -1) break
                            if (output.size() + count > MAX_MANIFEST_BYTES) throw IOException("Update manifest is too large.")
                            output.write(buffer, 0, count)
                        }
                        output.toByteArray()
                    }
                    val manifest = JSONObject(bytes.decodeToString())
                    val version = manifest.getString("version")
                    if (!versionPattern.matches(version)) throw IOException("Invalid release version.")
                    val entries = manifest.getJSONArray("platforms")
                    val platforms = (0 until entries.length()).map(entries::getString).toSet()
                    return androidReleaseVersion(version, platforms, BuildConfig.VERSION_NAME)
                }
                301, 302, 303, 307, 308 -> {
                    endpoint = endpoint.resolve(connection.getHeaderField("Location") ?: throw IOException("Invalid update redirect."))
                }
                else -> throw IOException("The release could not be checked.")
            }
        } finally {
            connection.disconnect()
        }
    }
    throw IOException("Too many update redirects.")
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BudgetUpdateBanner(version: String, onOpen: () -> Unit, onLater: () -> Unit) {
    val t = LocalBudgetCopy.current
    BudgetPanel(
        Modifier.testTag("update-notice").semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.primaryContainer,
        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
    ) {
        Text(t("OpenBudget $version is available", "Доступна версия OpenBudget $version"),
            style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Button(onOpen, Modifier.testTag("open-update-release")) { Text(t("Open release", "Открыть релиз")) }
            TextButton(onLater, Modifier.testTag("dismiss-update")) { Text(t("Later", "Позже")) }
        }
    }
}

@Composable
internal fun BudgetUpdateSettings(state: BudgetUpdateState, onCheck: () -> Unit, onOpen: () -> Unit) {
    val t = LocalBudgetCopy.current
    BudgetPanel(Modifier.testTag("about-updates")) {
        SectionTitle(t("About", "О приложении"))
        MutedText("OpenBudget · ${BuildConfig.VERSION_NAME}")
        Button(onCheck, Modifier.testTag("check-updates"), enabled = state.status != UpdateCheckStatus.CHECKING) {
            Text(if (state.status == UpdateCheckStatus.FAILED) t("Try again", "Повторить") else t("Check for updates", "Проверить обновления"))
        }
        val status = when (state.status) {
            UpdateCheckStatus.CHECKING -> t("Checking for updates…", "Проверяем обновления…")
            UpdateCheckStatus.CURRENT -> t("OpenBudget is up to date", "Установлена актуальная версия")
            UpdateCheckStatus.FAILED -> t("Could not check for updates.", "Не удалось проверить обновления.")
            UpdateCheckStatus.IDLE -> null
        }
        if (status != null) MutedText(status, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        state.available?.let { version ->
            MutedText(t("OpenBudget $version is available", "Доступна версия OpenBudget $version"))
            TextButton(onOpen, Modifier.testTag("open-update-from-settings")) { Text(t("Open release", "Открыть релиз")) }
        }
    }
}
