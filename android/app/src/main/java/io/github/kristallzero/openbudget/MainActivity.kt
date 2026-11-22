package io.github.kristallzero.openbudget

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var foreground by mutableStateOf(false)
    private lateinit var repository: BudgetRepository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        repository = BudgetRepository(BudgetStorage(applicationContext), BudgetHttp(allowLocalCleartext = BuildConfig.DEBUG))
        val updates = BudgetUpdates(getSharedPreferences("application-updates", MODE_PRIVATE))
        setContent { BudgetApp(repository, updates, foreground) }
    }

    override fun onResume() {
        super.onResume()
        foreground = true
    }

    override fun onPause() {
        foreground = false
        super.onPause()
    }
}

private enum class AppPage(val icon: BudgetIconKind) {
    OVERVIEW(BudgetIconKind.OVERVIEW),
    JOURNAL(BudgetIconKind.JOURNAL),
    SETTINGS(BudgetIconKind.SETTINGS),
    CATEGORIES(BudgetIconKind.CATEGORY),
    TRANSACTION(BudgetIconKind.JOURNAL),
    SIGN_IN(BudgetIconKind.SETTINGS),
    CURRENCY(BudgetIconKind.SETTINGS),
    CATEGORY_REPORT(BudgetIconKind.OVERVIEW),
    SERIES_REPORT(BudgetIconKind.OVERVIEW),
}

internal typealias BudgetAction = (suspend () -> Unit) -> Unit

@OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)
@Composable
private fun BudgetApp(repository: BudgetRepository, updates: BudgetUpdates, foreground: Boolean) {
    val state by repository.state.collectAsState()
    val updateState by updates.state.collectAsState()
    val uriHandler = LocalUriHandler.current
    val backDispatcher = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var busy by remember { mutableStateOf(false) }
    var page by rememberSaveable { mutableStateOf(AppPage.OVERVIEW) }
    var backPage by rememberSaveable { mutableStateOf(AppPage.JOURNAL) }
    var editingId by rememberSaveable { mutableStateOf<Long?>(null) }
    var newType by rememberSaveable { mutableStateOf("expense") }
    var readyError by remember { mutableStateOf<String?>(null) }
    var syncOpen by rememberSaveable { mutableStateOf(false) }
    var credentialsChanged by rememberSaveable { mutableStateOf(false) }
    var journalFilter by remember { mutableStateOf(JournalFilter()) }
    var journalReportBack by rememberSaveable { mutableStateOf<AppPage?>(null) }
    var reportFrom by rememberSaveable { mutableStateOf("") }
    var reportUntil by rememberSaveable { mutableStateOf("") }
    var seriesDefaultInterval by rememberSaveable { mutableStateOf(BudgetReportInterval.MONTH) }
    val reportScreens = rememberSaveableStateHolder()
    var ignoredMergeToken by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(repository) {
        try {
            repository.open()
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            readyError = failure.message ?: "The local budget could not be opened."
        }
    }
    LaunchedEffect(updates, foreground) {
        if (foreground) scope.launch { updates.check(manual = false) }
    }
    LaunchedEffect(foreground, state.ready, state.signedIn) {
        if (foreground && state.ready) {
            while (isActive) {
                try {
                    repository.sync()
                } catch (failure: Exception) {
                    if (failure is CancellationException) throw failure
                }
                delay(20_000)
            }
        }
    }

    BudgetTheme(state.account.preferences) {
        val t = LocalBudgetCopy.current
        val launch: BudgetAction = { action ->
            if (!busy) {
                busy = true
                scope.launch {
                    try {
                        action()
                    } catch (failure: Exception) {
                        if (failure is CancellationException) throw failure
                        snackbar.showSnackbar(failure.message ?: t("The action could not be completed.", "Не удалось выполнить действие."))
                    } finally {
                        busy = false
                    }
                }
            }
        }
        val openRelease: () -> Unit = {
            updateState.available?.let { version ->
                scope.launch {
                    try { uriHandler.openUri(androidReleaseUrl(version)) }
                    catch (_: IllegalArgumentException) {
                        snackbar.showSnackbar(t("Could not open the release.", "Не удалось открыть страницу релиза."))
                    }
                }
            }
        }
        val edit: (BudgetTransaction?, String) -> Unit = { transaction, type ->
            editingId = transaction?.id
            newType = type
            backPage = page
            page = AppPage.TRANSACTION
        }
        val openJournal: (JournalFilter) -> Unit = { filter ->
            journalReportBack = page.takeIf { it == AppPage.CATEGORY_REPORT || it == AppPage.SERIES_REPORT }
            journalFilter = filter
            page = AppPage.JOURNAL
        }
        val openReport: (AppPage, JournalFilter) -> Unit = { destination, period ->
            reportFrom = period.from
            reportUntil = period.until
            reportScreens.removeState(destination.name)
            page = destination
        }
        val navigateBack: () -> Unit = {
            page = when (page) {
                AppPage.CATEGORIES -> AppPage.JOURNAL
                AppPage.JOURNAL -> (journalReportBack ?: AppPage.OVERVIEW).also { journalReportBack = null }
                AppPage.TRANSACTION, AppPage.SIGN_IN, AppPage.CURRENCY -> backPage
                else -> AppPage.OVERVIEW
            }
        }
        val openSignIn: () -> Unit = {
            backPage = page
            page = AppPage.SIGN_IN
        }
        val openCurrency: () -> Unit = {
            backPage = page
            page = AppPage.CURRENCY
        }
        val files = rememberBudgetFiles(state, journalFilter, repository, launch)
        val tabs = listOf(AppPage.OVERVIEW, AppPage.JOURNAL, AppPage.SETTINGS)
        val hasBack = page !in tabs || page == AppPage.JOURNAL && journalReportBack != null
        fun title(destination: AppPage) = when (destination) {
            AppPage.OVERVIEW -> t("Overview", "Обзор")
            AppPage.JOURNAL -> t("Transactions", "Операции")
            AppPage.SETTINGS -> t("Settings", "Настройки")
            AppPage.CATEGORIES -> t("Categories", "Категории")
            AppPage.TRANSACTION -> if (editingId == null) t("New transaction", "Новая операция") else t("Edit transaction", "Изменить операцию")
            AppPage.SIGN_IN -> t("OpenBudget", "OpenBudget")
            AppPage.CURRENCY -> t("Main currency", "Основная валюта")
            AppPage.CATEGORY_REPORT -> t("Categories report", "Отчёт по категориям")
            AppPage.SERIES_REPORT -> t("Income and expenses", "Доходы и расходы")
        }

        BackHandler(page != AppPage.OVERVIEW) { navigateBack() }
        Scaffold(
            modifier = Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }.imePadding(),
            containerColor = MaterialTheme.colorScheme.background,
            topBar = {
                TopAppBar(
                    title = { Text(title(page), Modifier.semantics { heading() }) },
                    navigationIcon = {
                        if (hasBack) {
                            IconButton(
                                onClick = {
                                    if (page == AppPage.TRANSACTION && state.ready && backDispatcher != null) backDispatcher.onBackPressed()
                                    else navigateBack()
                                },
                                modifier = Modifier.testTag("navigate-back").semantics { contentDescription = t("Back", "Назад") },
                            ) {
                                BudgetIcon(BudgetIconKind.BACK)
                            }
                        }
                    },
                    actions = {
                        if (!hasBack && readyError == null && state.ready) {
                            if (state.signedIn) {
                                TextButton(onClick = { syncOpen = true }, modifier = Modifier.testTag("sync-status")) {
                                    Text(syncLabel(state.syncStatus, t), maxLines = 1)
                                }
                            } else {
                                Button(
                                    onClick = openSignIn,
                                    modifier = Modifier.padding(end = 12.dp).testTag("sign-in"),
                                ) { Text(t("Sign in", "Войти")) }
                            }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                )
            },
            bottomBar = {
                if (!hasBack && readyError == null && state.ready) {
                    NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                        for (item in tabs) {
                            NavigationBarItem(
                                selected = page == item, onClick = {
                                    if (item == AppPage.JOURNAL) openJournal(JournalFilter()) else page = item
                                },
                                icon = { BudgetIcon(item.icon) }, label = { Text(title(item), maxLines = 1) },
                                modifier = Modifier.testTag("tab-" + item.name.lowercase()),
                            )
                        }
                    }
                }
            },
            snackbarHost = { SnackbarHost(snackbar) },
        ) { insets ->
            Box(Modifier.fillMaxSize().padding(insets)) {
                when {
                    readyError != null -> Column(
                        Modifier.fillMaxWidth().padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        SectionTitle(t("Could not open the local budget", "Не удалось открыть локальный бюджет"))
                        MutedText(readyError.orEmpty())
                        Button(onClick = { launch { repository.open(); readyError = null } }) {
                            Text(t("Try again", "Повторить"))
                        }
                    }
                    !state.ready && page != AppPage.SIGN_IN -> Box(Modifier.fillMaxSize().testTag("budget-loading"), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(32.dp))
                    }
                    else -> when (page) {
                        AppPage.OVERVIEW -> reportScreens.SaveableStateProvider(page.name) {
                            OverviewScreen(
                                state, onNew = { edit(null, "expense") }, onJournal = openJournal,
                                onCurrency = openCurrency, onEdit = { edit(it, it.type) },
                                onCategoryReport = { openReport(AppPage.CATEGORY_REPORT, it) },
                                onPeriod = { period -> launch { repository.saveReportPeriod(period) } },
                                updateVersion = updateState.banner, onOpenRelease = openRelease,
                                onDismissUpdate = { updateState.banner?.let(updates::dismiss) },
                                onSeriesReport = { period, interval ->
                                    seriesDefaultInterval = interval
                                    openReport(AppPage.SERIES_REPORT, period)
                                },
                            )
                        }
                        AppPage.CATEGORY_REPORT -> reportScreens.SaveableStateProvider(page.name) {
                            CategoryReportScreen(state, JournalFilter(from = reportFrom, until = reportUntil), openJournal)
                        }
                        AppPage.SERIES_REPORT -> reportScreens.SaveableStateProvider(page.name) {
                            SeriesReportScreen(state, JournalFilter(from = reportFrom, until = reportUntil), seriesDefaultInterval, openJournal)
                        }
                        AppPage.JOURNAL -> JournalScreen(
                            state, journalFilter, onFilter = { journalFilter = it },
                            onNew = { edit(null, journalFilter.type ?: "expense") },
                            onEdit = { edit(it, it.type) }, onCategories = { page = AppPage.CATEGORIES },
                            onMove = { transaction, date, before -> launch { repository.moveTransaction(transaction.id, date, before) } },
                            onDelete = { transaction -> launch { repository.deleteTransaction(transaction.id) } },
                            onSort = { sort, direction -> launch {
                                repository.updatePreferences(state.account.preferences.copy(recordSort = sort, recordDirection = direction))
                            } },
                            onImport = files.openImport, onExport = files.export, busy = busy,
                        )
                        AppPage.CATEGORIES -> CategoriesScreen(state, repository, busy, launch)
                        AppPage.SETTINGS -> SettingsScreen(
                            state, busy, onSave = { preferences -> launch { repository.updatePreferences(preferences) } },
                            onCurrency = openCurrency, onSignIn = openSignIn, onSync = { syncOpen = true },
                            launch = launch, updateCredentials = repository::updateCredentials,
                            onCredentialsChanged = { credentialsChanged = true; openSignIn() },
                            updateState = updateState, onOpenRelease = openRelease,
                            onCheckUpdates = { scope.launch { updates.check(manual = true) } },
                        )
                        AppPage.TRANSACTION -> TransactionEditor(
                            state, state.transactions.find { it.id == editingId }, newType, busy,
                            onSave = { draft -> launch { repository.saveTransaction(draft, editingId); navigateBack() } },
                            onNewCategory = { name, type -> launch { repository.saveCategory(name, type) } },
                            onCancel = navigateBack,
                        )
                        AppPage.SIGN_IN -> SignInScreen(state, busy, credentialsChanged) { server, email, password, register ->
                            launch {
                                repository.signIn(server, email, password, register)
                                credentialsChanged = false
                                navigateBack()
                            }
                        }
                        AppPage.CURRENCY -> CurrencyScreen(state, repository, busy, launch, navigateBack)
                    }
                }
            }
        }
        if (syncOpen) {
            SyncDialog(state, busy, repository, launch, close = { syncOpen = false }, onSignIn = {
                syncOpen = false
                openSignIn()
            }, onReviewMerge = {
                syncOpen = false
                ignoredMergeToken = null
            })
        }
        state.mergeReview?.takeIf { it.token != ignoredMergeToken }?.let { review ->
            MergeDialog(
                review, state.account.preferences, busy,
                close = { ignoredMergeToken = review.token },
                onMerge = { keepSeparate, skipIds ->
                    launch { repository.mergeGuest(review, keepSeparate, skipIds) }
                },
            )
        }
    }
}

internal fun syncLabel(status: SyncStatus, t: BudgetCopy) = when (status) {
    SyncStatus.GUEST -> t("Local budget", "Локальный бюджет")
    SyncStatus.STARTING -> t("Preparing…", "Подготовка…")
    SyncStatus.OFFLINE -> t("Offline", "Офлайн")
    SyncStatus.SYNCING -> t("Syncing…", "Синхронизация…")
    SyncStatus.SYNCED -> t("Synced", "Синхронизировано")
    SyncStatus.CONFLICT -> t("Review changes", "Проверить изменения")
    SyncStatus.SIGN_IN_REQUIRED -> t("Sign in again", "Войти снова")
}
