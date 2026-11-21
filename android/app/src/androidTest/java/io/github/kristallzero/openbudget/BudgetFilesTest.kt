package io.github.kristallzero.openbudget

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream

@RunWith(AndroidJUnit4::class)
class BudgetFilesTest {
    @Test
    fun portableFormatsPreserveAmountsNotesAndCategoryPaths() {
        val root = BudgetCategory(1, "Food", "expense")
        val child = BudgetCategory(2, "Фрукты", "expense", parentId = root.id)
        val transaction = BudgetTransaction(3, child.id, "expense", "9007199254740993.01", "USD",
            "2026-11-19", note = "=formula-like\\text\r\nnext line",
            conversion = BudgetConversion("EUR", "123.00", "0.5", "2026-11-17", "provisional", "cached"),
        )
        for (format in listOf("csv", "tsv", "xlsx")) {
            val bytes = ByteArrayOutputStream()
            BudgetFiles.write(bytes, format, listOf(transaction), listOf(root, child), "test", "local")
            val row = BudgetFiles.read(bytes.toByteArray().inputStream(), "budget.$format").single()
            assertEquals(transaction.amount, row.amount)
            assertEquals(transaction.note, row.note)
            assertEquals(listOf(root.name, child.name), row.categoryPath)
            assertEquals(PortableIdentity("android:test", "local", "3"), row.identity)
            assertEquals(transaction.conversion, row.conversion)
        }
    }

    @Test
    fun mappedColumnsReportInvalidRowsWithoutImportingThem() {
        val bytes = """
            day,kind,group,value,code
            2026-11-19,expense,Food,3.25,USD
            invalid,expense,Food,99,USD
        """.trimIndent().encodeToByteArray()
        val sheet = BudgetFiles.inspect(bytes.inputStream(), "book.csv").single()
        val preview = BudgetFiles.preview(sheet, mapOf("occurred_on" to "day", "record_type" to "kind",
            "category_path" to "group", "amount" to "value", "currency" to "code"))
        assertEquals("3.25", preview.rows.single().amount)
        assertEquals(3, preview.issues.single().row)
        assertTrue(preview.issues.single().message.isNotBlank())
    }
}
