package io.github.kristallzero.openbudget

import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.LocalDate
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class BudgetRepositoryTest {
    @Test
    fun guestBudgetReopensWithoutNetworkAndPreservesOriginalAndManualAmounts() = isolatedTest { context ->
        val original = repository(context)
        original.open()
        assertEquals(SyncStatus.GUEST, original.state.value.syncStatus)
        val installation = original.state.value.installationId
        original.saveCategory("Groceries", "expense")
        val categoryId = original.state.value.categories.single().id
        original.saveTransaction(TransactionDraft(categoryId, "10.03", "EUR", "2026-11-19", "Bread", "1.5"))
        original.saveTransaction(TransactionDraft(categoryId, "100", "JPY", "2026-11-19", "Foreign amount"))
        original.updatePreferences(original.state.value.account.preferences.copy(theme = "dark", language = "ru"))

        val reopened = repository(context)
        reopened.open()

        val state = reopened.state.value
        assertEquals(installation, state.installationId)
        assertEquals(SyncStatus.GUEST, state.syncStatus)
        assertEquals(0, state.pending)
        assertEquals("dark", state.account.preferences.theme)
        assertEquals("ru", state.account.preferences.language)
        val bread = state.transactions.single { it.note == "Bread" }
        assertEquals("10.03", bread.amount)
        assertEquals("15.04", bread.conversion!!.convertedAmount)
        assertEquals("manual", bread.conversion.source)
        assertNotNull(bread.portableIdentity)
        val foreign = state.transactions.single { it.note == "Foreign amount" }
        assertEquals("100", foreign.amount)
        assertEquals("missing", foreign.conversion!!.status)
    }

    @Test
    fun dateEditPreservesManualQuoteAndReportPeriodSurvivesRestart() = isolatedTest { context ->
        val repository = repository(context)
        repository.open()
        repository.saveCategory("Groceries", "expense")
        val draft = TransactionDraft(repository.state.value.categories.single().id, "10.00", "EUR", "2026-11-19",
            manualRate = "1.5")
        repository.saveTransaction(draft)
        val id = repository.state.value.transactions.single().id

        repository.saveTransaction(draft.copy(date = "2027-01-01", amount = "20.00", manualRate = null), id)
        val period = BudgetReportSelection(ReportPeriod.YEAR, LocalDate.of(2027, 1, 1),
            LocalDate.of(2026, 11, 1), LocalDate.of(2026, 11, 19))
        repository.saveReportPeriod(period)

        val reopened = repository(context)
        reopened.open()
        val state = reopened.state.value
        val conversion = requireNotNull(state.transactions.single().conversion)
        assertEquals("2027-01-01", state.transactions.single().date)
        assertEquals("2026-11-19", conversion.rateDate)
        assertEquals("30.00", conversion.convertedAmount)
        assertEquals("manual", conversion.source)
        assertEquals(period, state.reportPeriod)
        reopened.saveTransaction(draft.copy(date = "2027-01-01", amount = "20", manualRate = null), id)
        assertEquals(state.transactions.single(), reopened.state.value.transactions.single())
    }

    @Test
    fun dateEditOmitsDeferredRateAndRetainsProviderProvenance() {
        val previous = conversionFor("10.00", "EUR", "USD", "2026-11-19",
            jsonObject().apply { cacheRate("EUR", "USD", "2026-11-19", "1.5") }, null)
            .put("provenance", jsonObject("provider" to "test"))
        val current = conversionFor("10.00", "EUR", "USD", "2027-01-01", jsonObject(), null, previous)
        val body = jsonObject()
        body.writeConversion(jsonObject("currency" to "EUR", "occurred_on" to "2027-01-01", "conversion" to current),
            jsonObject("currency" to "EUR", "occurred_on" to "2026-11-19", "conversion" to previous), null)
        assertEquals("2026-11-19", current.getString("effective_date"))
        assertEquals("test", current.getJSONObject("provenance").getString("provider"))
        assertEquals(0, body.length())
    }

    @Test
    fun deletionPreviewBecomesStaleAndCurrencyReviewRequiresMissingRateApproval() = isolatedTest { context ->
        val repository = repository(context)
        repository.open()
        repository.saveCategory("Parent", "expense")
        val parent = repository.state.value.categories.single().id
        repository.saveCategory("Child", "expense", parent)
        val child = repository.state.value.categories.single { it.parentId == parent }.id
        val staleDeletion = repository.previewDeleteCategory(parent)
        repository.saveTransaction(TransactionDraft(child, "4.50", "USD", "2026-11-19"))
        val rejected = runCatching { repository.deleteCategory(staleDeletion) }
        assertTrue(rejected.isFailure)
        assertEquals(2, repository.state.value.categories.size)
        val review = repository.previewCurrency("EUR")
        assertEquals("missing", review.rows.single().conversion!!.status)
        assertTrue(runCatching { repository.applyCurrency(review, allowMissing = false) }.isFailure)
        repository.applyCurrency(review, allowMissing = true)
        assertEquals("EUR", repository.state.value.account.preferences.currency)
        assertEquals("4.50", repository.state.value.transactions.single().amount)
        val confirmed = repository.previewDeleteCategory(parent)
        assertEquals(2, confirmed.categoryCount)
        assertEquals(1, confirmed.transactionCount)
        repository.deleteCategory(confirmed)
        assertTrue(repository.state.value.categories.isEmpty())
        assertTrue(repository.state.value.transactions.isEmpty())
    }

    @Test
    fun importPersistsSourceIdentityAndRollsBackTheWholeInvalidBatch() = isolatedTest { context ->
        val repository = repository(context)
        repository.open()
        val source = PortableIdentity("account-export", "one", "transaction")
        val row = PortableRow("2026-11-19", "income", listOf("Work", "Consulting"),
            "500.25", "USD", "Invoice", identity = source)
        val invalid = row.copy(date = "not-a-date", identity = source.copy(id = "other"))
        assertTrue(runCatching { repository.importRows(listOf(row, invalid)) }.isFailure)
        assertEquals(0, repository.state.value.transactions.size)
        assertEquals(0, repository.state.value.categories.size)
        repository.importRows(listOf(row))
        repository.importRows(listOf(row))
        assertEquals(1, repository.state.value.transactions.size)
        assertEquals(source, repository.state.value.transactions.single().portableIdentity)
        assertEquals(2, repository.state.value.categories.size)
    }

    private fun repository(context: Context) = BudgetRepository(BudgetStorage(context), BudgetHttp())

    private fun isolatedTest(action: suspend (Context) -> Unit) = runBlocking {
        val base = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = base.cacheDir.resolve("repository-test-" + UUID.randomUUID())
        check(directory.mkdir())
        val isolated = object : ContextWrapper(base) {
            override fun getNoBackupFilesDir(): File = directory
        }
        try {
            action(isolated)
        } finally {
            directory.deleteRecursively()
        }
    }
}
