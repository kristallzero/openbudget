import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button as AriaButton, Dialog, Modal, ModalOverlay, Tree, TreeItem, TreeItemContent, useDragAndDrop } from "react-aria-components";
import { Link } from "react-router-dom";
import { APIError, createCategory, deleteCategory, getCategoryDeletionPreview, getCategoryTree, moveCategory, updateAccount, updateCategory } from "../../api/client";
import type { Account, Category, CategoryDeletionPreview, CategoryMove, RecordType } from "../../api/client";
import { DiscardDialog, DraftGuard } from "../../components/DraftGuard";
import { Button, Field, PageHeading, SelectField } from "../../components/ui";
import { NavigationIcon } from "../../components/NavigationIcon";
import { flattenCategories, maxCategoryLevel } from "./helpers";
import { formatDateTime } from "../../theme/date";

export function categoryAnchor(position: "before" | "after", direction: "asc" | "desc", id: number): { before_id: number } | { after_id: number } {
  return (position === "before") === (direction === "asc") ? { before_id: id } : { after_id: id };
}

type View = { kind: "create" } | { kind: "edit" | "move" | "delete"; category: Category } | null;
type PreviewRequest = { id: number; type: RecordType };
export function CategoryManager({ recordType, account, onAccountChange, typeControls }: {
  categories: Category[];
  recordType: RecordType;
  account: Account;
  onAccountChange: (account: Account) => void;
  typeControls?: ReactNode;
}) {
  const ru = account.preferences.language === "ru";
  const t = (en: string, russian: string) => ru ? russian : en;
  const queryClient = useQueryClient();
  const activeType = useRef(recordType);
  activeType.current = recordType;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [view, setView] = useState<View>(null);
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [anchor, setAnchor] = useState("");
  const [position, setPosition] = useState<"before" | "after">("before");
  const [message, setMessage] = useState("");
  const [actionCategory, setActionCategory] = useState<Category>();
  const prefs = account.preferences;
  const [sortDraft, setSortDraft] = useState<Pick<Account["preferences"], "category_sort" | "category_sort_direction">>();
  const sortOptions = [
    ["manual", t("My order", "Мой порядок")],
    ["name", t("Name", "Название")],
    ["created_at", t("Date created", "Дата создания")],
    ["updated_at", t("Last modified", "Последнее изменение")],
  ] as const;
  const directionOptions = [["asc", t("Ascending", "По возрастанию")], ["desc", t("Descending", "По убыванию")]] as const;
  const tree = useQuery({ queryKey: ["categoryTree", recordType, prefs.category_sort, prefs.category_sort_direction], queryFn: () => getCategoryTree(recordType, prefs.category_sort, prefs.category_sort_direction) });
  const categories = tree.data?.items ?? [];
  const options = flattenCategories(categories);
  const [preview, setPreview] = useState<CategoryDeletionPreview>();
  const previewRequest = useRef<PreviewRequest>(undefined);
  useEffect(() => { setView((current) => current?.kind === "create" ? current : null); setActionCategory(undefined); setParent(""); setAnchor(""); previewRequest.current = undefined; setPreview(undefined); setMessage(""); }, [recordType]);
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["categoryTree"] }), queryClient.invalidateQueries({ queryKey: ["categories"] }), queryClient.invalidateQueries({ queryKey: ["records"] }), queryClient.invalidateQueries({ queryKey: ["breakdown"] }), queryClient.invalidateQueries({ queryKey: ["series"] }), queryClient.invalidateQueries({ queryKey: ["overview"] })]); };
  const mutation = useMutation({ mutationFn: async (action: () => Promise<unknown>) => action(), onSuccess: async () => { await refresh(); setView(null); setPreview(undefined); setMessage(t("Category updated.", "Категория обновлена.")); }, onError: (error) => { setMessage(error instanceof APIError && (error.status === 412 || error.status === 409) ? t("The category tree changed. Refresh and try again; your draft is preserved.", "Дерево категорий изменилось. Обновите данные и повторите попытку; черновик сохранён.") : error.message); } });
  const loadPreview = useMutation({
    mutationFn: ({ id }: PreviewRequest) => getCategoryDeletionPreview(id),
    onSuccess: (result, request) => { if (previewRequest.current === request && request.type === activeType.current) setPreview(result); },
    onError: (error, request) => { if (previewRequest.current === request) setMessage(error.message); },
  });
  const sortUpdate = useMutation({ mutationFn: (preferences: { category_sort?: typeof prefs.category_sort; category_sort_direction?: typeof prefs.category_sort_direction }) => updateAccount({ preferences }, account), onSuccess: onAccountChange, onError: (error) => setMessage(error.message) });
  const open = (next: Exclude<View, null>) => {
    setActionCategory(undefined);
    setMessage("");
    setPreview(undefined);
    setName(next.kind === "edit" ? next.category.name : "");
    setParent(next.kind === "move" && next.category.parent_id ? String(next.category.parent_id) : "");
    setAnchor("");
    setView(next);
    if (next.kind === "delete") {
      const request = { id: next.category.id, type: recordType };
      previewRequest.current = request;
      loadPreview.mutate(request);
    }
  };
  const closeDelete = () => {
    previewRequest.current = undefined;
    setPreview(undefined);
    setView(null);
    setMessage("");
  };
  const reloadDraft = async () => {
    try {
      const current = await getCategoryTree(recordType, prefs.category_sort, prefs.category_sort_direction);
      queryClient.setQueryData(["categoryTree", recordType, prefs.category_sort, prefs.category_sort_direction], current);
      if (view && view.kind !== "create") {
        const latest = flattenCategories(current.items).find(({ category }) => category.id === view.category.id)?.category;
        if (!latest) { setMessage(t("This category no longer exists.", "Эта категория больше не существует.")); return; }
        setView({ ...view, category: latest });
        if (view.kind === "delete") {
          const request = { id: latest.id, type: recordType };
          previewRequest.current = request;
          setPreview(undefined);
          loadPreview.mutate(request);
        }
      }
      setMessage("");
    } catch (error) { setMessage(error instanceof Error ? error.message : t("Could not refresh.", "Не удалось обновить данные.")); }
  };
  const move = (category: Category, body: CategoryMove) => mutation.mutate(() => moveCategory(category, body));
  const { dragAndDropHooks } = useDragAndDrop<Category>({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    isDisabled: prefs.category_sort !== "manual" || mutation.isPending,
    onMove: (event) => {
      const source = options.find(({ category }) => category.id === Number([...event.keys][0]))?.category;
      const target = options.find(({ category }) => category.id === Number(event.target.key))?.category;
      if (!source || !target || !tree.data || source.id === target.id) return;
      const body: CategoryMove = event.target.dropPosition === "on" ? { parent_id: target.id, order_revision: tree.data.order_revision } : { parent_id: target.parent_id, order_revision: tree.data.order_revision, ...categoryAnchor(event.target.dropPosition === "before" ? "before" : "after", prefs.category_sort_direction, target.id) };
      move(source, body);
    },
  });
  const renderItem = (category: Category): React.ReactElement => <TreeItem key={category.id} id={category.id} textValue={category.name}>
    <TreeItemContent>{({ hasChildItems, isExpanded }) => <div className="ob-category-row">
      {prefs.category_sort === "manual" && <AriaButton slot="drag" aria-label={t(`Move ${category.name}`, `Переместить ${category.name}`)} className="ob-category-drag"><span aria-hidden="true" /></AriaButton>}
      {hasChildItems ? <AriaButton slot="chevron" aria-label={isExpanded ? t("Collapse category", "Свернуть категорию") : t("Expand category", "Развернуть категорию")} className="ob-category-chevron"><NavigationIcon name="folder" /></AriaButton> : <NavigationIcon name="folder" />}
      <span className="ob-category-name">
        {category.name}
        {prefs.category_sort === "created_at" && <small className="ob-category-date">{formatDateTime(category.created_at, prefs)}</small>}
        {prefs.category_sort === "updated_at" && <small className="ob-category-date">{formatDateTime(category.updated_at, prefs)}</small>}
      </span>
      <Button className="ob-button-icon ob-category-more" aria-label={t(`Actions for ${category.name}`, `Действия для ${category.name}`)} onPress={() => setActionCategory(category)}><NavigationIcon name="more" /></Button>
    </div>}</TreeItemContent>{category.children.map(renderItem)}
  </TreeItem>;
  const language = account.preferences.language;
  const backLabel = t("Back to categories", "К категориям");
  const backButton = (onPress: () => void) => <Button className="ob-button-icon ob-mobile-back" aria-label={backLabel} onPress={onPress}><NavigationIcon name="back" /></Button>;
  if (sortDraft) {
    return <div className="ob-category-page ob-hide-mobile-navigation">
      <PageHeading title={t("Sort categories", "Сортировка категорий")} language={language} back={backButton(() => setSortDraft(undefined))} />
      <section className="ob-card ob-settings-card ob-category-editor">
        <h2>{t("Sort categories", "Сортировка категорий")}</h2>
        <fieldset aria-label={t("Sort", "Сортировка")} className="ob-choice-list">
          {sortOptions.map(([value, label]) => <label key={value} className="ob-radio ob-choice">
            <input type="radio" name="category-sort" checked={sortDraft.category_sort === value} onChange={() => setSortDraft({ ...sortDraft, category_sort: value })} />{label}
          </label>)}
        </fieldset>
        <fieldset aria-label={t("Direction", "Направление")} className="ob-choice-row">
          {directionOptions.map(([value, label]) => <label key={value} className="ob-radio ob-choice">
            <input type="radio" name="category-direction" checked={sortDraft.category_sort_direction === value} onChange={() => setSortDraft({ ...sortDraft, category_sort_direction: value })} />{label}
          </label>)}
        </fieldset>
        <div className="ob-info-panel"><strong>{t("Your manual order is preserved", "Ваш порядок сохранится")}</strong><small>{t("Dragging is disabled while sorting by name or date. Return to My order to rearrange categories.", "При сортировке по имени или дате перетаскивание отключено. Вернитесь к своему порядку, чтобы переставить категории.")}</small></div>
        {message && <p role="alert">{message}</p>}
        <div className="ob-dialog-actions">
          <Button className="ob-button-filled ob-button-fit" isDisabled={sortUpdate.isPending} onPress={() => sortUpdate.mutate(sortDraft, { onSuccess: () => setSortDraft(undefined) })}>{t("Apply", "Применить")}</Button>
          <Button isDisabled={sortUpdate.isPending} onPress={() => setSortDraft(undefined)}>{t("Cancel", "Отмена")}</Button>
        </div>
      </section>
    </div>;
  }
  if (view && view.kind !== "delete") {
    const editing = view.kind === "edit"; const moving = view.kind === "move";
    const selected = view.kind === "create" ? undefined : view.category;
    const descendants = selected ? new Set(flattenCategories([selected]).map(({ category }) => category.id)) : new Set<number>();
    const branchLevels = selected ? maxCategoryLevel([selected]) : 1;
    const allowedParents = options.filter(({ category, depth }) => !descendants.has(category.id) && depth + 1 + branchLevels <= 5);
    const siblings = options.filter(({ category }) => category.parent_id === (parent ? Number(parent) : null) && category.id !== selected?.id);
    const dirty = view.kind === "create" ? Boolean(name || parent) : view.kind === "edit" ? name !== view.category.name : view.kind === "move" ? parent !== String(view.category.parent_id ?? "") || Boolean(anchor) : false;
    const title = moving ? t("Move category branch", "Переместить ветку категории") : editing ? t("Edit category", "Изменить категорию") : t("New category", "Новая категория");
    const cancel = () => { if (dirty) setConfirmDiscard(true); else setView(null); };
    const parentLevel = options.find(({ category }) => category.id === Number(parent))?.depth ?? -1;
    return <div className="ob-category-page ob-hide-mobile-navigation">
      <PageHeading title={title} language={language} back={backButton(cancel)} />
      <section className="ob-card ob-settings-card ob-category-editor">
      {confirmDiscard && <DiscardDialog language={language} pending={mutation.isPending} onDiscard={() => { setConfirmDiscard(false); setView(null); }} onKeep={() => setConfirmDiscard(false)} />}
      <DraftGuard dirty={dirty} allowTypeSwitch={view.kind === "create"} pending={mutation.isPending} language={language} />
      <h2>{view.kind === "create" ? t("Create category", "Создать категорию") : title}</h2>
      <fieldset disabled={mutation.isPending} className="ob-record-fields">{(view.kind === "create" || editing) && <Field label={t("Name", "Название")} value={name} onChange={(event) => setName(event.target.value)} />}
      {view.kind === "create" && typeControls}
      {(view.kind === "create" || moving) && <SelectField label={t("Parent category", "Родительская категория")} value={parent} onChange={(event) => { setParent(event.target.value); setAnchor(""); }}><option value="">{t("Root", "Корень")}</option>{allowedParents.map(({ category, depth }) => <option key={category.id} value={category.id}>{"— ".repeat(depth)}{category.name}</option>)}</SelectField>}
      {view.kind === "create" && <small className="ob-settings-caption">{t(`Level ${parentLevel + 2} of 5. Category type stays fixed after creation.`, `Уровень ${parentLevel + 2} из 5. Тип категории после создания не меняется.`)}</small>}
      {moving && <><SelectField label={t("Position", "Позиция")} value={anchor} onChange={(event) => setAnchor(event.target.value)}><option value="">{t("At end", "В конце")}</option>{siblings.map(({ category }) => <option key={category.id} value={category.id}>{category.name}</option>)}</SelectField>{anchor && <SelectField label={t("Placement", "Размещение")} value={position} onChange={(event) => setPosition(event.target.value as "before" | "after")}><option value="before">{t("Before", "Перед")}</option><option value="after">{t("After", "После")}</option></SelectField>}</>}
      {message && <p role="alert">{message}</p>}
      <div className="ob-category-actions"><Button className="ob-button-filled" isDisabled={mutation.isPending || ((editing || view.kind === "create") && !name.trim())} onPress={() => {
        if (view.kind === "create") mutation.mutate(() => createCategory({ name: name.trim(), record_type: recordType, parent_id: parent ? Number(parent) : null }));
        else if (editing) mutation.mutate(() => updateCategory(view.category, name.trim()));
        else if (moving && tree.data) move(view.category, { parent_id: parent ? Number(parent) : null, order_revision: tree.data.order_revision, ...(anchor ? categoryAnchor(position, prefs.category_sort_direction, Number(anchor)) : prefs.category_sort === "manual" && prefs.category_sort_direction === "desc" && siblings.length ? { before_id: siblings[siblings.length - 1].category.id } : {}) });
      }}>{mutation.isPending ? t("Saving…", "Сохранение…") : moving ? t("Move category", "Переместить категорию") : editing ? t("Save changes", "Сохранить изменения") : t("Create category", "Создать категорию")}</Button><Button isDisabled={mutation.isPending} onPress={cancel}>{t("Cancel", "Отмена")}</Button>{message && <Button onPress={() => { void reloadDraft(); }}>{t("Refresh", "Обновить")}</Button>}</div>
      </fieldset></section></div>;
  }
  const create = () => open({ kind: "create" });
  const deleting = view?.kind === "delete" ? view.category : undefined;
  const branchSize = actionCategory ? flattenCategories(actionCategory.children).length : 0;
  return <div className="ob-category-page">
    <PageHeading title={t("Categories", "Категории")} language={language}
      back={<Link className="ob-button ob-button-icon ob-mobile-back" to="/records" aria-label={t("Back to transactions", "К операциям")}><NavigationIcon name="back" /></Link>}
      action={<Button className="ob-button-filled ob-category-desktop-add" onPress={create}>{t("New category", "Новая категория")}</Button>}
    />
    {typeControls}
    <div className="ob-category-toolbar">
      <div className="ob-segmented">
        <Button aria-pressed onPress={() => {
          setMessage("");
          setSortDraft({ category_sort: prefs.category_sort, category_sort_direction: prefs.category_sort_direction });
        }}>{sortOptions.find(([value]) => value === prefs.category_sort)?.[1]}</Button>
      </div>
      <Button className="ob-button-tonal" onPress={create}>{t("Add", "Добавить")}</Button>
    </div>
    {message && <p role="status">{message}<Button onPress={() => { void tree.refetch(); setMessage(""); }}>{t("Refresh", "Обновить")}</Button></p>}{tree.isPending && <p>{t("Loading categories…", "Загрузка категорий…")}</p>}{tree.error && <p role="alert">{tree.error.message}<Button onPress={() => void tree.refetch()}>{t("Retry", "Повторить")}</Button></p>}
    {!tree.isPending && !tree.error && <section className="ob-card ob-settings-card">
      <h2>{recordType === "expense" ? t("Expense categories", "Категории расходов") : t("Income categories", "Категории доходов")}</h2>
      <Tree aria-label={t("Categories", "Категории")} className="ob-category-tree" dragAndDropHooks={dragAndDropHooks} defaultExpandedKeys={options.map(({ category }) => category.id)} renderEmptyState={() => t("No categories yet.", "Категорий пока нет.")}>{categories.map(renderItem)}</Tree>
      {prefs.category_sort === "manual" && categories.length > 0 && <small className="ob-category-date">{t("Use the drag handle to move the entire category branch.", "Перетаскивайте за ручку, чтобы переместить всю ветку категории.")}</small>}
    </section>}
    {actionCategory && <ModalOverlay isOpen isDismissable onOpenChange={(open) => { if (!open) setActionCategory(undefined); }} className="ob-modal-backdrop ob-category-action-overlay">
      <Modal className="ob-modal ob-category-action-modal">
        <Dialog className="ob-card ob-settings-card ob-category-dialog" aria-label={t("Category actions", "Действия с категорией")}>
          <h2>{t(`Category: ${actionCategory.name}`, `Категория: ${actionCategory.name}`)}</h2>
          <p>{recordType === "expense" ? t("Expenses", "Расходы") : t("Income", "Доходы")} · {t(`Subcategories: ${branchSize}`, `Подкатегорий: ${branchSize}`)}</p>
          <Link className="ob-button ob-link-button ob-button-tonal ob-category-centered"
            to={`/records?type=${recordType}&category=${actionCategory.id}`}>{t("Transactions in this branch", "Операции в этой ветке")}</Link>
          <Button className="ob-category-centered" onPress={() => open({ kind: "edit", category: actionCategory })}>{t("Edit", "Изменить")}</Button>
          <Button className="ob-category-centered" onPress={() => open({ kind: "move", category: actionCategory })}>{t("Move branch", "Переместить ветку")}</Button>
          <Button className="ob-button-danger ob-category-centered" onPress={() => open({ kind: "delete", category: actionCategory })}>{t("Delete…", "Удалить…")}</Button>
          <Button className="ob-category-centered" onPress={() => setActionCategory(undefined)}>{t("Close", "Закрыть")}</Button>
        </Dialog>
      </Modal>
    </ModalOverlay>}
    {deleting && <ModalOverlay isOpen isDismissable={!mutation.isPending} isKeyboardDismissDisabled={mutation.isPending} onOpenChange={(open) => { if (!open) closeDelete(); }} className="ob-modal-backdrop">
      <Modal className="ob-category-delete-modal">
        <Dialog role="alertdialog" className="ob-card ob-settings-card ob-category-dialog"
          aria-label={t(`Delete category ${deleting.name}?`, `Удалить категорию «${deleting.name}»?`)}>
          <h2>{t(`Delete category ${deleting.name}?`, `Удалить категорию «${deleting.name}»?`)}</h2>
          {preview ? <p>{t(`Categories to delete: ${preview.category_count}. Transactions to delete: ${preview.record_count}. This cannot be undone.`, `Будет удалено категорий: ${preview.category_count}, операций: ${preview.record_count}. Это действие необратимо.`)}</p>
            : loadPreview.isPending && <p role="status">{t("Loading deletion preview…", "Загрузка сведений об удалении…")}</p>}
          {message && <p role="alert">{message}<Button onPress={() => { void reloadDraft(); }}>{t("Refresh", "Обновить")}</Button></p>}
          <div className="ob-dialog-actions ob-category-delete-actions">
            <Button className="ob-button-tonal" isDisabled={mutation.isPending} onPress={closeDelete}>{t("Cancel", "Отмена")}</Button>
            <Button className="ob-button-danger" isDisabled={mutation.isPending || !preview} onPress={() => {
              if (preview) mutation.mutate(() => deleteCategory(deleting.id, preview, deleting.etag));
            }}>{t("Delete branch and transactions", "Удалить ветку и операции")}</Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>}
  </div>;
}
