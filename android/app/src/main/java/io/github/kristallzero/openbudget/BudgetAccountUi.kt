package io.github.kristallzero.openbudget

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import java.util.Locale

@Composable
internal fun SignInScreen(
    state: BudgetState,
    busy: Boolean,
    credentialsChanged: Boolean = false,
    onSubmit: (String, String, String, Boolean) -> Unit,
) {
    val t = LocalBudgetCopy.current
    var server by rememberSaveable(state.server) { mutableStateOf(state.server) }
    var email by rememberSaveable(state.account.email) { mutableStateOf(state.account.email) }
    var password by remember { mutableStateOf("") }
    var register by rememberSaveable { mutableStateOf(false) }
    var editingServer by rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().testTag("sign-in-screen").verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        BudgetPanel {
            SectionTitle(if (register) t("Create an account", "Создать аккаунт") else t("Sign in to sync", "Войдите для синхронизации"))
            if (credentialsChanged) {
                MutedText(t("Account details changed. Sign in again to continue syncing.",
                    "Данные аккаунта изменены. Войдите снова, чтобы продолжить синхронизацию."))
            }
            BudgetField(email, { email = it }, t("Email", "Электронная почта"), "account-email",
                options = KeyboardOptions(keyboardType = KeyboardType.Email))
            BudgetField(password, { password = it }, t("Password", "Пароль"), "account-password",
                options = KeyboardOptions(keyboardType = KeyboardType.Password), transformation = PasswordVisualTransformation())
            TextButton(onClick = { editingServer = true }, enabled = !busy, modifier = Modifier.testTag("custom-server")) {
                Text(t("Custom server", "Другой сервер"))
            }
            if (server != DEFAULT_SERVER) MutedText(server, Modifier.testTag("selected-server"))
            Button(
                onClick = { onSubmit(server, email.trim(), password, register) },
                enabled = !busy && email.isNotBlank() && password.isNotBlank(),
                modifier = Modifier.fillMaxWidth().testTag("submit-sign-in"),
            ) {
                Text(if (busy) t("Connecting…", "Подключение…")
                    else if (register) t("Create account", "Создать аккаунт") else t("Sign in", "Войти"))
            }
            TextButton(onClick = { register = !register }, enabled = !busy) {
                Text(if (register) t("Use existing account", "Использовать существующий аккаунт") else t("Create an account", "Создать аккаунт"))
            }
        }
    }
    if (editingServer) {
        CustomServerDialog(server, onDismiss = { editingServer = false }) { selection ->
            if (selection != server) {
                server = selection
                email = ""
                password = ""
            }
            editingServer = false
        }
    }
}

@Composable
private fun CustomServerDialog(server: String, onDismiss: () -> Unit, onApply: (String) -> Unit) {
    val t = LocalBudgetCopy.current
    var draft by rememberSaveable { mutableStateOf(server) }
    var invalid by rememberSaveable { mutableStateOf(false) }
    val invalidAddress = if (BuildConfig.DEBUG) {
        t("Enter an HTTPS address, or use HTTP for localhost.", "Укажите HTTPS-адрес. HTTP доступен для localhost.")
    } else {
        t("Enter an HTTPS server address.", "Укажите HTTPS-адрес сервера.")
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(t("Custom server", "Свой сервер")) },
        text = {
            Column {
                BudgetField(draft, { draft = it; invalid = false }, t("Server address", "Адрес сервера"), "server-url",
                    options = KeyboardOptions(keyboardType = KeyboardType.Uri), isError = invalid,
                    supportingText = invalidAddress.takeIf { invalid })
                TextButton(onClick = { onApply(DEFAULT_SERVER) }, modifier = Modifier.testTag("default-server")) {
                    Text(t("Use default server", "Использовать сервер по умолчанию"))
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val normalized = runCatching { normalizeServer(draft) }.getOrNull()
                if (normalized == null || !BuildConfig.DEBUG && !normalized.startsWith("https://")) invalid = true
                else onApply(normalized)
            }, modifier = Modifier.testTag("apply-server")) { Text(t("Use this server", "Использовать сервер")) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("cancel-custom-server")) { Text(t("Cancel", "Отмена")) }
        },
    )
}

@Composable
internal fun SyncDialog(
    state: BudgetState,
    busy: Boolean,
    repository: BudgetRepository,
    launch: BudgetAction,
    close: () -> Unit,
    onSignIn: () -> Unit,
    onReviewMerge: () -> Unit = {},
) {
    val t = LocalBudgetCopy.current
    var confirmingSignOut by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("sync-dialog"),
        title = { Text(t("Synchronization", "Синхронизация")) },
        text = {
            LazyColumn(Modifier.heightIn(max = 425.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                item {
                    Text(syncLabel(state.syncStatus, t), Modifier.testTag("sync-state-text"),
                        style = MaterialTheme.typography.titleMedium)
                    MutedText(t("Changes waiting to sync: ${state.pending}", "Изменений ожидают синхронизации: ${state.pending}"))
                    state.lastSync?.let { MutedText(t("Last sync: $it", "Последняя синхронизация: $it")) }
                    if (state.syncStatus == SyncStatus.OFFLINE) {
                        MutedText(t("Local edits are saved and will sync after reconnecting.", "Правки сохраняются на устройстве и синхронизируются после подключения."))
                    }
                    if (state.mergeReview != null) TextButton(onReviewMerge) { Text(t("Review local budget", "Проверить локальный бюджет")) }
                }
                items(state.conflicts, key = { it.id }) { conflict ->
                    ConflictCard(conflict, busy) { keepLocal -> launch { repository.resolveConflict(conflict.id, keepLocal) } }
                }
                item {
                    if (state.syncStatus == SyncStatus.SIGN_IN_REQUIRED) {
                        TextButton(onSignIn, Modifier.testTag("sync-sign-in")) { Text(t("Sign in again", "Войти снова")) }
                    }
                    if (state.signedIn) TextButton(onClick = { confirmingSignOut = true }, enabled = !busy,
                        modifier = Modifier.testTag("sync-sign-out")) {
                        Text(t("Sign out", "Выйти"))
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { launch { repository.sync() } }, enabled = !busy && state.signedIn && state.syncStatus != SyncStatus.SYNCING,
                modifier = Modifier.testTag("sync-now")) { Text(t("Sync now", "Синхронизировать")) }
        },
        dismissButton = { TextButton(close) { Text(t("Close", "Закрыть")) } },
    )
    if (confirmingSignOut) AlertDialog(
        onDismissRequest = { confirmingSignOut = false },
        title = { Text(t("Sign out?", "Выйти из аккаунта?")) },
        text = { Text(t("Your guest budget will open. Edits for this account stay on this device.", "Откроется гостевой бюджет. Правки этого аккаунта останутся на устройстве.")) },
        confirmButton = {
            TextButton(onClick = { launch { repository.signOut(); close() } }, enabled = !busy) { Text(t("Sign out", "Выйти")) }
        },
        dismissButton = { TextButton({ confirmingSignOut = false }) { Text(t("Cancel", "Отмена")) } },
    )
}

@Composable
private fun ConflictCard(conflict: BudgetConflict, busy: Boolean, onResolve: (Boolean) -> Unit) {
    val t = LocalBudgetCopy.current
    var choice by remember { mutableStateOf<Boolean?>(null) }
    BudgetPanel(color = MaterialTheme.colorScheme.background) {
        SectionTitle(t("Conflicting change", "Конфликт изменений"))
        Text(conflict.operation, style = MaterialTheme.typography.titleSmall)
        MutedText(t("Local version", "Локальная версия"))
        Text(conflict.local)
        MutedText(t("Server version", "Версия сервера"))
        Text(conflict.server ?: t("No current item", "Запись отсутствует"))
        TextButton(onClick = { choice = false }, enabled = !busy) { Text(t("Keep server version", "Оставить версию сервера")) }
        if (conflict.canKeepLocal) TextButton(onClick = { choice = true }, enabled = !busy) { Text(t("Use local changes", "Применить свои изменения")) }
    }
    choice?.let { keepLocal ->
        AlertDialog(
            onDismissRequest = { choice = null },
            title = { Text(if (keepLocal) t("Use local changes?", "Применить свои изменения?") else t("Keep server version?", "Оставить версию сервера?")) },
            text = {
                Text(if (keepLocal) t("The local change will be submitted again.", "Локальное изменение будет отправлено повторно.")
                    else t("This removes the local change and edits that depend on it from the sync queue.", "Локальное изменение и зависящие от него правки будут удалены из очереди синхронизации."))
            },
            confirmButton = { TextButton({ onResolve(keepLocal); choice = null }, enabled = !busy) { Text(t("Confirm", "Подтвердить")) } },
            dismissButton = { TextButton({ choice = null }) { Text(t("Cancel", "Отмена")) } },
        )
    }
}

@Composable
internal fun MergeDialog(
    review: MergeReview,
    preferences: BudgetPreferences,
    busy: Boolean,
    close: () -> Unit,
    onMerge: (Boolean, Set<Long>) -> Unit,
) {
    val t = LocalBudgetCopy.current
    val skips = remember(review.token) { mutableStateMapOf<Long, Boolean>() }
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("merge-review"),
        title = { Text(t("Review local budget", "Проверьте локальный бюджет")) },
        text = {
            LazyColumn(Modifier.heightIn(max = 410.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                item { Text(t("Local transactions: ${review.count}.", "Локальных операций: ${review.count}.")) }
                if (review.duplicates.isNotEmpty()) item {
                    MutedText(t("Possible duplicates. Both transactions are kept by default.", "Возможные дубли. По умолчанию сохраняются обе операции."))
                }
                items(review.duplicates, key = { it.local.id }) { candidate ->
                    BudgetPanel(color = MaterialTheme.colorScheme.background) {
                        val local = candidate.local
                        Text(t("Local", "На устройстве") + " · " + t.money(local.amount, local.currency) +
                            " · " + t.date(local.date, preferences.dateFormat) + local.note.takeIf { it.isNotBlank() }.orEmpty().let { if (it.isEmpty()) "" else " · $it" })
                        candidate.matches.forEach { record ->
                            Text(t("Server", "На сервере") + " · " + t.money(record.amount, record.currency) +
                                " · " + t.date(record.date, preferences.dateFormat) + record.note.takeIf { it.isNotBlank() }.orEmpty().let { if (it.isEmpty()) "" else " · $it" })
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = skips[local.id] == true, onCheckedChange = { skips[local.id] = it },
                                modifier = Modifier.testTag("merge-duplicate-" + local.id))
                            Text(t("Treat as one transaction", "Считать одной операцией"))
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onMerge(false, skips.filterValues { it }.keys.toSet()) }, enabled = !busy, modifier = Modifier.testTag("merge-confirm")) {
                Text(t("Merge budgets", "Объединить бюджеты"))
            }
        },
        dismissButton = {
            TextButton(onClick = { onMerge(true, emptySet()) }, enabled = !busy, modifier = Modifier.testTag("merge-separate")) {
                Text(t("Keep separate", "Оставить отдельно"))
            }
        },
    )
}

@Composable
internal fun SettingsScreen(
    state: BudgetState,
    busy: Boolean,
    onSave: (BudgetPreferences) -> Unit,
    onCurrency: () -> Unit,
    onSignIn: () -> Unit,
    onSync: () -> Unit,
    launch: BudgetAction,
    updateCredentials: suspend (String?, String?, String?) -> Boolean,
    onCredentialsChanged: () -> Unit,
    updateState: BudgetUpdateState,
    onOpenRelease: () -> Unit,
    onCheckUpdates: () -> Unit,
) {
    val t = LocalBudgetCopy.current
    val current = state.account.preferences
    var language by rememberSaveable(current.language) { mutableStateOf(current.language) }
    var theme by rememberSaveable(current.theme) { mutableStateOf(current.theme) }
    var dateFormat by rememberSaveable(current.dateFormat) { mutableStateOf(current.dateFormat) }
    var timezone by rememberSaveable(current.timezone) { mutableStateOf(current.timezone) }
    var timezoneOpen by rememberSaveable { mutableStateOf(false) }
    var credentialsOpen by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().testTag("settings-screen").verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        BudgetPanel {
            SectionTitle(t("Appearance and language", "Оформление и язык"))
            BudgetChoice(t("Language", "Язык"), "setting-language", language, listOf("en" to "English", "ru" to "Русский")) { language = it }
            BudgetChoice(t("Theme", "Тема"), "setting-theme", theme, listOf(
                "system" to t("System", "Системная"), "light" to t("Light", "Светлая"), "dark" to t("Dark", "Тёмная"),
            )) { theme = it }
            BudgetChoice(t("Date format", "Формат даты"), "setting-date-format", dateFormat,
                listOf("DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD").map { it to it }) { dateFormat = it }
            FullOutline(t("Time zone · $timezone", "Часовой пояс · $timezone"), "setting-timezone") { timezoneOpen = true }
            Button(
                onClick = { onSave(current.copy(language = language, theme = theme, dateFormat = dateFormat, timezone = timezone)) },
                enabled = !busy && (language != current.language || theme != current.theme || dateFormat != current.dateFormat || timezone != current.timezone),
                modifier = Modifier.fillMaxWidth().testTag("save-settings"),
            ) { Text(t("Save settings", "Сохранить настройки")) }
        }
        BudgetPanel {
            SectionTitle(t("Main currency", "Основная валюта"))
            MutedText(current.currency)
            FullOutline(t("Change main currency", "Изменить основную валюту"), "change-main-currency", onCurrency)
        }
        BudgetPanel {
            SectionTitle(t("Account and synchronization", "Аккаунт и синхронизация"))
            if (state.signedIn) {
                MutedText(state.account.email)
                MutedText(state.server)
                FullOutline(t("Account details", "Данные аккаунта"), "edit-account-details") { credentialsOpen = true }
                FullOutline(t("Synchronization", "Синхронизация"), "settings-sync", onSync)
            } else {
                MutedText(t("Local budget", "Локальный бюджет"))
                Button(onSignIn, Modifier.fillMaxWidth().testTag("settings-sign-in")) { Text(t("Sign in", "Войти")) }
            }
        }
        BudgetUpdateSettings(updateState, onCheckUpdates, onOpenRelease)
    }
    if (timezoneOpen) {
        var query by rememberSaveable { mutableStateOf("") }
        val zones = remember(query) { java.time.ZoneId.getAvailableZoneIds().filter { it.contains(query.trim(), ignoreCase = true) }.sorted() }
        AlertDialog(
            onDismissRequest = { timezoneOpen = false },
            title = { Text(t("Time zone", "Часовой пояс")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BudgetField(query, { query = it }, t("Search", "Поиск"), "timezone-search")
                    LazyColumn(Modifier.heightIn(max = 320.dp)) {
                        items(zones, key = { it }) { zone ->
                            Text(zone, Modifier.fillMaxWidth().clickable { timezone = zone; timezoneOpen = false }.padding(vertical = 14.dp))
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton({ timezoneOpen = false }) { Text(t("Cancel", "Отмена")) } },
        )
    }
    if (credentialsOpen) {
        var email by remember { mutableStateOf(state.account.email) }
        var currentPassword by remember { mutableStateOf("") }
        var newPassword by remember { mutableStateOf("") }
        val normalizedEmail = email.trim().lowercase(Locale.ROOT)
        val changedAddress = normalizedEmail != state.account.email
        val passwordChange = newPassword.isNotBlank()
        val validPasswordChange = !passwordChange ||
            newPassword.codePointCount(0, newPassword.length) in 8..128 &&
            newPassword.any { it in 'a'..'z' || it in 'A'..'Z' } && newPassword.any { it in '0'..'9' }
        val online = state.syncStatus in setOf(SyncStatus.SYNCED, SyncStatus.CONFLICT)
        AlertDialog(
            onDismissRequest = { if (!busy) credentialsOpen = false },
            title = { Text(t("Account details", "Данные аккаунта")) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (!online) MutedText(t("Connect to the server to update account details.", "Подключитесь к серверу, чтобы изменить данные аккаунта."))
                    BudgetField(email, { email = it }, t("Email", "Электронная почта"), "change-account-email",
                        options = KeyboardOptions(keyboardType = KeyboardType.Email))
                    BudgetField(currentPassword, { currentPassword = it }, t("Current password", "Текущий пароль"), "current-account-password",
                        options = KeyboardOptions(keyboardType = KeyboardType.Password), transformation = PasswordVisualTransformation(),
                        supportingText = t("Required to change your email or password.", "Требуется для смены почты или пароля."))
                    BudgetField(newPassword, { newPassword = it }, t("New password", "Новый пароль"), "new-account-password",
                        options = KeyboardOptions(keyboardType = KeyboardType.Password), transformation = PasswordVisualTransformation(),
                        supportingText = t("Leave empty to keep the current password.", "Оставьте пустым, чтобы сохранить текущий пароль."))
                }
            },
            confirmButton = {
                TextButton(onClick = { launch {
                    val revoked = updateCredentials(normalizedEmail.takeIf { changedAddress }, currentPassword, newPassword.takeIf { passwordChange })
                    credentialsOpen = false
                    if (revoked) onCredentialsChanged()
                } }, enabled = !busy && online && normalizedEmail.isNotBlank() && (changedAddress || passwordChange) &&
                    currentPassword.isNotBlank() && validPasswordChange,
                    modifier = Modifier.testTag("save-account-details")) { Text(t("Save account details", "Сохранить данные")) }
            },
            dismissButton = { TextButton(onClick = { credentialsOpen = false }, enabled = !busy) { Text(t("Cancel", "Отмена")) } },
        )
    }
}

@Composable
internal fun CurrencyScreen(
    state: BudgetState,
    repository: BudgetRepository,
    busy: Boolean,
    launch: BudgetAction,
    close: () -> Unit,
) {
    val t = LocalBudgetCopy.current
    val main = state.account.preferences.currency
    var target by rememberSaveable(main) { mutableStateOf(main) }
    var review by remember { mutableStateOf<CurrencyReview?>(null) }
    val manualRates = remember { mutableStateMapOf<Long, String>() }
    var allowMissing by remember { mutableStateOf(false) }
    val categoryNames = remember(state.categories) { state.categories.associate { it.id to it.name } }
    val reviewed = review
    val missing = reviewed?.rows.orEmpty().count { it.conversion?.convertedAmount == null || it.conversion.status == "missing" }
    val reviewedRates = remember { mutableStateMapOf<Long, String>() }
    val rateDirty = manualRates.filterValues { it.isNotBlank() } != reviewedRates
    fun readPreview() {
        launch {
            val rates = manualRates.filterValues { it.isNotBlank() }.mapValues { it.value.trim().replace(',', '.') }
            review = repository.previewCurrency(target, rates)
            reviewedRates.clear()
            reviewedRates.putAll(manualRates.filterValues { it.isNotBlank() })
            allowMissing = false
        }
    }
    LazyColumn(
        Modifier.fillMaxSize().testTag("currency-screen"),
        contentPadding = PaddingValues(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            BudgetPanel {
                MutedText(t("Current reporting currency · $main", "Текущая валюта отчётов · $main"))
                BudgetCurrencyChoice(target, t("New main currency", "Новая основная валюта"), "target-main-currency", {
                    target = it
                    review = null
                    manualRates.clear()
                    reviewedRates.clear()
                    allowMissing = false
                })
                Button(onClick = { readPreview() }, enabled = !busy && target != main, modifier = Modifier.fillMaxWidth().testTag("preview-main-currency")) {
                    Text(if (review == null) t("Preview conversion", "Предпросмотр пересчёта") else t("Refresh preview", "Обновить предпросмотр"))
                }
            }
        }
        if (reviewed != null) {
            item {
                BudgetPanel {
                    SectionTitle(t("Review reporting currency", "Проверьте валюту отчётов"))
                    Text(t("Original amounts are preserved.", "Исходные суммы сохраняются."))
                    if (missing != 0) Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(allowMissing, { allowMissing = it }, modifier = Modifier.testTag("allow-missing-rates"))
                        Text(t("Apply with missing rates ($missing)", "Применить без недостающих курсов ($missing)"))
                    }
                    if (rateDirty) MutedText(t("Refresh to review the edited rates.", "Обновите предпросмотр для проверки указанных курсов."))
                    Button(onClick = { launch { repository.applyCurrency(reviewed, allowMissing); close() } },
                        enabled = !busy && !rateDirty && (missing == 0 || allowMissing),
                        modifier = Modifier.fillMaxWidth().testTag("apply-main-currency")) {
                        Text(t("Apply main currency change", "Изменить основную валюту"))
                    }
                }
            }
            items(reviewed.rows, key = { it.transaction.id }) { row ->
                val record = row.transaction
                BudgetPanel {
                    Text(record.note.ifBlank { categoryNames[record.categoryId].orEmpty() } + " · " + t.money(record.amount, record.currency))
                    val conversion = row.conversion
                    val converted = conversion?.convertedAmount
                    MutedText(if (converted == null || conversion.status == "missing") t("No exchange rate", "Нет курса")
                        else (if (conversion.status == "provisional") "≈ " else "") + t.money(converted, conversion.target))
                    if (record.currency != target) {
                        BudgetField(manualRates[record.id].orEmpty(), { manualRates[record.id] = it },
                            t("Manual rate to $target", "Ручной курс к $target"), "main-currency-rate-" + record.id,
                            options = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    }
                }
            }
        }
    }
}
