package io.github.kristallzero.openbudget

data class BudgetPreferences(
    val currency: String = "USD",
    val theme: String = "system",
    val language: String = "en",
    val dateFormat: String = "DD.MM.YYYY",
    val timezone: String = java.time.ZoneId.systemDefault().id,
    val recordSort: String = "occurred_on",
    val recordDirection: String = "desc",
    val categorySort: String = "manual",
    val categoryDirection: String = "asc",
)

data class BudgetAccount(
    val id: Long = -1,
    val email: String = "",
    val preferences: BudgetPreferences = BudgetPreferences(),
    val etag: String = "",
)

data class BudgetCategory(
    val id: Long,
    val name: String,
    val type: String,
    val parentId: Long? = null,
    val position: Long = 0,
    val etag: String = "",
    val createdAt: String = "",
    val updatedAt: String = "",
)

data class BudgetConversion(
    val target: String,
    val convertedAmount: String?,
    val rate: String? = null,
    val rateDate: String? = null,
    val status: String = "",
    val source: String = "",
)

data class BudgetTransaction(
    val id: Long,
    val categoryId: Long,
    val type: String,
    val amount: String,
    val currency: String,
    val date: String,
    val note: String = "",
    val position: Long = 0,
    val etag: String = "",
    val conversion: BudgetConversion? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
    val portableIdentity: PortableIdentity? = null,
)

data class TransactionDraft(
    val categoryId: Long,
    val amount: String,
    val currency: String,
    val date: String,
    val note: String = "",
    val manualRate: String? = null,
)

enum class SyncStatus { GUEST, STARTING, OFFLINE, SYNCING, SYNCED, CONFLICT, SIGN_IN_REQUIRED }

data class BudgetConflict(
    val id: String,
    val operation: String,
    val local: String,
    val server: String?,
    val canKeepLocal: Boolean = false,
)

data class DuplicateCandidate(val local: BudgetTransaction, val matches: List<BudgetTransaction>)
data class MergeReview(val token: String, val count: Int, val duplicates: List<DuplicateCandidate>)
data class CategoryDeletion(val id: Long, val categoryCount: Int, val transactionCount: Int, val token: String)

data class CurrencyReviewRow(val transaction: BudgetTransaction, val conversion: BudgetConversion?)
data class CurrencyReview(val token: String, val target: String, val rows: List<CurrencyReviewRow>)

data class BudgetState(
    val account: BudgetAccount = BudgetAccount(),
    val server: String = DEFAULT_SERVER,
    val transactions: List<BudgetTransaction> = emptyList(),
    val categories: List<BudgetCategory> = emptyList(),
    val syncStatus: SyncStatus = SyncStatus.STARTING,
    val pending: Int = 0,
    val lastSync: String? = null,
    val conflicts: List<BudgetConflict> = emptyList(),
    val mergeReview: MergeReview? = null,
    val ready: Boolean = false,
    val installationId: String = "",
    internal val reportPeriod: BudgetReportSelection? = null,
    internal val reportWorkspace: String = "",
) {
    val signedIn get() = account.id > 0
}

data class PortableRow(
    val date: String,
    val type: String,
    val categoryPath: List<String>,
    val amount: String,
    val currency: String,
    val note: String = "",
    val manualRate: String? = null,
    val identity: PortableIdentity? = null,
    val conversion: BudgetConversion? = null,
)

data class PortableIdentity(val source: String, val account: String, val id: String)
data class RateObservation(val rate: String, val date: String)
