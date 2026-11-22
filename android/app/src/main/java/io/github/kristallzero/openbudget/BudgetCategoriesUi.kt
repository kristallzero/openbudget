package io.github.kristallzero.openbudget

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

private data class CategoryEditor(val category: BudgetCategory?, val parentId: Long? = null)

@Composable
internal fun CategoriesScreen(
    state: BudgetState,
    repository: BudgetRepository,
    busy: Boolean,
    launch: BudgetAction,
) {
    val t = LocalBudgetCopy.current
    val preferences = state.account.preferences
    var type by rememberSaveable { mutableStateOf("expense") }
    val options = remember(state.categories, type, preferences) { budgetCategories(state.categories, type, preferences) }
    var editing by remember { mutableStateOf<CategoryEditor?>(null) }
    var moving by remember { mutableStateOf<BudgetCategory?>(null) }
    var deleting by remember { mutableStateOf<Pair<BudgetCategory, CategoryDeletion>?>(null) }
    var sortOpen by rememberSaveable { mutableStateOf(false) }
    val drag = remember { BudgetDragState() }
    val manualOrder = preferences.categorySort == "manual" && !busy

    LazyColumn(
        Modifier.fillMaxSize().testTag("categories-screen"),
        verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(20.dp),
    ) {
        item {
            Button(onClick = { editing = CategoryEditor(null) }, modifier = Modifier.fillMaxWidth().testTag("new-category")) {
                Text(t("New category", "Новая категория"))
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (item in listOf("expense", "income")) {
                    FilterChip(selected = type == item, onClick = { type = item }, label = { Text(t.type(item)) })
                }
                TextButton(onClick = { sortOpen = true }, modifier = Modifier.testTag("category-sort")) { Text(t("Sort", "Порядок")) }
            }
        }
        if (options.isEmpty()) item { BudgetPanel { MutedText(t("No categories", "Нет категорий")) } }
        items(options, key = { it.category.id }) { option ->
            val category = option.category
            var menu by remember { mutableStateOf(false) }
            val drop = if (manualOrder) budgetDropTarget(drag, category.id, canNest = true) { sourceId, position ->
                val source = state.categories.find { it.id == sourceId && it.type == type }
                if (source == null) false
                else {
                    val nested = position == BudgetDropPosition.INSIDE
                    val parent = if (nested) category.id else category.parentId
                    val siblings = state.categories.filter { it.id != sourceId && it.parentId == parent && it.type == type }
                        .sortedWith(compareBy<BudgetCategory> { it.position }.thenBy { it.id })
                    val after = (position == BudgetDropPosition.AFTER) != (preferences.categoryDirection == "desc")
                    val before = if (nested) null else beforeAnchor(siblings, category.id, after) { it.id }
                    launch { repository.moveCategory(source.id, parent, before) }
                    true
                }
            } else Modifier
            BudgetPanel(Modifier.padding(start = (option.depth.coerceAtMost(5) * 12).dp).then(drop)
                .testTag("category-" + category.id)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    BudgetIcon(BudgetIconKind.CATEGORY, MaterialTheme.colorScheme.primary)
                    Column(Modifier.weight(1f)) {
                        Text(category.name, style = MaterialTheme.typography.titleMedium)
                        when (preferences.categorySort) {
                            "updated_at" -> if (category.updatedAt.isNotBlank()) MutedText(t.date(category.updatedAt, preferences.dateFormat))
                            "created_at" -> if (category.createdAt.isNotBlank()) MutedText(t.date(category.createdAt, preferences.dateFormat))
                        }
                    }
                    if (manualOrder) {
                        BudgetDragHandle(drag, BudgetDragKind.CATEGORY, category.id, t("Move category", "Переместить категорию")) {
                            moving = category
                        }
                    }
                    Box {
                        IconButton(onClick = { menu = true }, modifier = Modifier.testTag("category-actions-" + category.id).semantics {
                            contentDescription = t("Category actions", "Действия с категорией")
                        }) { BudgetIcon(BudgetIconKind.MORE) }
                        DropdownMenu(menu, { menu = false }) {
                            DropdownMenuItem(text = { Text(t("Rename", "Переименовать")) }, onClick = {
                                menu = false
                                editing = CategoryEditor(category, category.parentId)
                            })
                            DropdownMenuItem(text = { Text(t("Add subcategory", "Добавить подкатегорию")) }, onClick = {
                                menu = false
                                editing = CategoryEditor(null, category.id)
                            })
                            DropdownMenuItem(text = { Text(t("Move", "Переместить")) }, onClick = { menu = false; moving = category })
                            DropdownMenuItem(text = { Text(t("Delete category", "Удалить категорию")) }, onClick = {
                                menu = false
                                launch { deleting = category to repository.previewDeleteCategory(category.id) }
                            })
                        }
                    }
                }
            }
        }
    }
    editing?.let { editor ->
        EditCategory(editor, options, busy, { editing = null }) { name, parent ->
            launch { repository.saveCategory(name, type, parent, editor.category?.id); editing = null }
        }
    }
    moving?.let { category ->
        MoveCategory(category, options, busy, { moving = null }) { parent, before ->
            launch { repository.moveCategory(category.id, parent, before); moving = null }
        }
    }
    deleting?.let { (category, preview) ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(t("Delete ${category.name}?", "Удалить ${category.name}?")) },
            text = { Text(t("This removes ${preview.categoryCount} categories and ${preview.transactionCount} transactions.",
                "Будут удалены категории (${preview.categoryCount}) и операции (${preview.transactionCount}).")) },
            confirmButton = {
                TextButton(onClick = { launch { repository.deleteCategory(preview); deleting = null } }, enabled = !busy,
                    modifier = Modifier.testTag("confirm-delete-category")) { Text(t("Delete category", "Удалить категорию")) }
            },
            dismissButton = { TextButton({ deleting = null }) { Text(t("Cancel", "Отмена")) } },
        )
    }
    if (sortOpen) SortCategories(preferences, { sortOpen = false }) { sort, direction ->
        launch { repository.updatePreferences(preferences.copy(categorySort = sort, categoryDirection = direction)); sortOpen = false }
    }
}

@Composable
private fun EditCategory(editor: CategoryEditor, options: List<CategoryOption>, busy: Boolean, close: () -> Unit, save: (String, Long?) -> Unit) {
    val t = LocalBudgetCopy.current
    var name by rememberSaveable { mutableStateOf(editor.category?.name.orEmpty()) }
    var parent by rememberSaveable { mutableStateOf(editor.parentId) }
    val parents = listOf(null to t("Top level", "Верхний уровень")) + options.filter { it.depth < 4 }.map { it.category.id to it.name }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(if (editor.category == null) t("New category", "Новая категория") else t("Rename category", "Переименовать категорию")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BudgetField(name, { if (it.codePointCount(0, it.length) <= 128) name = it }, t("Category name", "Название"), "category-name")
                if (editor.category == null) BudgetChoice(t("Parent", "Родительская категория"), "category-parent", parent, parents) { parent = it }
            }
        },
        confirmButton = {
            TextButton(onClick = { save(name.trim(), parent) }, enabled = !busy && name.isNotBlank(), modifier = Modifier.testTag("save-category")) {
                Text(if (editor.category == null) t("Create category", "Создать категорию") else t("Save category", "Сохранить категорию"))
            }
        },
        dismissButton = { TextButton(close) { Text(t("Cancel", "Отмена")) } },
    )
}

@Composable
private fun MoveCategory(category: BudgetCategory, options: List<CategoryOption>, busy: Boolean, close: () -> Unit, move: (Long?, Long?) -> Unit) {
    val t = LocalBudgetCopy.current
    var parent by rememberSaveable { mutableStateOf(category.parentId) }
    var before: Long? by rememberSaveable { mutableStateOf(null) }
    val map = options.associateBy { it.category.id }
    fun descends(id: Long): Boolean {
        var current: Long? = id
        val seen = mutableSetOf<Long>()
        while (current != null && seen.add(current)) {
            if (current == category.id) return true
            current = map[current]?.category?.parentId
        }
        return false
    }
    val parents = listOf(null to t("Top level", "Верхний уровень")) +
        options.filter { it.depth < 4 && !descends(it.category.id) }.map { it.category.id to it.name }
    val siblings = listOf(null to t("Last in group", "В конец группы")) + options
        .filter { it.category.id != category.id && it.category.parentId == parent }
        .map { it.category.id to (t("Before", "Перед") + " " + it.category.name) }
    AlertDialog(
        onDismissRequest = close, title = { Text(t("Move category", "Переместить категорию")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BudgetChoice(t("Parent", "Родительская категория"), "move-category-parent", parent, parents) { parent = it; before = null }
                BudgetChoice(t("Position", "Позиция"), "move-category-position", before, siblings) { before = it }
            }
        },
        confirmButton = {
            TextButton(onClick = { move(parent, before) }, enabled = !busy, modifier = Modifier.testTag("confirm-move-category")) {
                Text(t("Move", "Переместить"))
            }
        },
        dismissButton = { TextButton(close) { Text(t("Cancel", "Отмена")) } },
    )
}

@Composable
private fun SortCategories(preferences: BudgetPreferences, close: () -> Unit, save: (String, String) -> Unit) {
    val t = LocalBudgetCopy.current
    var sort by rememberSaveable { mutableStateOf(preferences.categorySort) }
    var direction by rememberSaveable { mutableStateOf(preferences.categoryDirection) }
    AlertDialog(
        onDismissRequest = close, title = { Text(t("Category order", "Порядок категорий")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BudgetChoice(t("Sort by", "Сортировка"), "category-sort-key", sort, listOf(
                    "manual" to t("Manual order", "Ручной порядок"),
                    "name" to t("Name", "Название"),
                    "created_at" to t("Creation date", "Дата создания"),
                    "updated_at" to t("Last edit", "Последнее изменение"),
                )) { sort = it }
                BudgetChoice(t("Direction", "Направление"), "category-sort-direction", direction, listOf(
                    "asc" to t("Ascending", "По возрастанию"), "desc" to t("Descending", "По убыванию"),
                )) { direction = it }
            }
        },
        confirmButton = { TextButton({ save(sort, direction) }) { Text(t("Save order", "Сохранить порядок")) } },
        dismissButton = { TextButton(close) { Text(t("Cancel", "Отмена")) } },
    )
}
