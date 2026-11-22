import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getDesktopBridge } from "../../api/desktop";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import { APIError, createCategory, createRecord, deleteRecord, exportRecords, getExchangeQuote, getRecord, getCategoryTree, getServerAddress, listRecords, moveRecord, updateAccount, updateRecord } from "../../api/client";
import type { Account, Category, RecordFilters, RecordItem, RecordType, RecordUpdate } from "../../api/client";
import { Button as AriaButton, Dialog, GridList, GridListItem, Modal, ModalOverlay, useDragAndDrop } from "react-aria-components";
import { DraftGuard } from "../../components/DraftGuard";
import { Button, Field, PageHeading, SelectField } from "../../components/ui";
import { DateCalendar, DateInput, displayDate, isoToLocalDateTime, localDateTimeToISO, parseDisplayedDate } from "../../components/DateInput";
import { ImportWorkflow } from "./ImportWorkflow";
import { flattenCategories, todayLocal } from "./helpers";
import { findJournalPage, readJournalPosition, storeJournalPosition } from "./journalPosition";
import { currencies, currencyLabel, currencySymbol, displayAmount, localizeDecimal, rateSourceLabel, normalizeAmount, normalizeAmountBound } from "./money";
import "./records.css";

type Draft = { category: string; amount: string; currency: string; date: string; description: string; manualRate: string; confirmCurrency: boolean };
function initialDraft(account: Account, record?: RecordItem): Draft { return { category: record ? String(record.category.id) : "", amount: localizeDecimal(record?.amount ?? "", account.preferences.language), currency: record?.currency ?? account.preferences.main_currency, date: displayDate(record?.occurred_on ?? todayLocal(account.preferences.timezone), account.preferences.date_format), description: record?.description ?? "", manualRate: "", confirmCurrency: false }; }
function validManualRate(value: string) { return /^\d+(?:\.\d{1,18})?$/.test(value) && /[1-9]/.test(value); }
type RecordManagerProps = { categories: Category[]; recordType: RecordType; account: Account; onAccountChange: (account: Account) => void; onRecordTypeChange: (type: RecordType) => void };
type Preferences = Account["preferences"];
type Translate = (en: string, ru: string) => string;
type Sort = Pick<Preferences, "record_sort" | "record_sort_direction">;
const journalFilterKeys = ["type", "from", "to", "description", "currency", "created_from", "created_to", "min", "max", "category", "subtree"] as const;
const russianWeekday = new Intl.DateTimeFormat("ru-RU", { weekday: "long", timeZone: "UTC" });
export function RecordManager(props: RecordManagerProps) {
  const [params] = useSearchParams(); const navigate = useNavigate();
  const storageKey = `openbudget.journal:${getServerAddress()}:${props.account.id}`;
  const [restore] = useState(() => params.toString() ? "" : localStorage.getItem(storageKey) ?? "");
  const [ready, setReady] = useState(!restore);
  useEffect(() => { if (ready) return; if (params.toString() === restore) { setReady(true); return; } void navigate({ search: `?${restore}` }, { replace: true }); }, [restore, navigate, params, ready]);
  useEffect(() => {
    if (!ready || params.has("compose")) return;
    const saved = new URLSearchParams();
    for (const key of journalFilterKeys) { const value = params.get(key); if (value) saved.set(key, value); }
    localStorage.setItem(storageKey, saved.toString());
  }, [params, ready, storageKey]);
  return ready ? <RecordManagerContent {...props} /> : null;
}
function RecordManagerContent({ categories, recordType, account, onAccountChange, onRecordTypeChange }: RecordManagerProps) {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigation = useNavigationType();
  const locationKey = useRef(location.key);
  const [showImport, setShowImport] = useState(false);
  const [exportView, setExportView] = useState<"form" | "ready">(); const [exportFormat, setExportFormat] = useState<"csv" | "tsv" | "xlsx">("csv"); const [exportScope, setExportScope] = useState<"filtered" | "all">("filtered");
  const [sortDraft, setSortDraft] = useState<Sort>();
  const [picker, setPicker] = useState<"category" | "currency" | "date">();
  const [rateDraft, setRateDraft] = useState<string>();
  const [rateError, setRateError] = useState("");
  const [composing, setComposing] = useState(() => params.get("compose") === "new"); const [showFilters, setShowFilters] = useState(false); const [confirmDiscard, setConfirmDiscard] = useState(false); const [attempted, setAttempted] = useState(false);
  useEffect(() => { if (params.get("compose") === "new") setComposing(true); }, [params]);
  const compositionReturn = useRef("");
  useEffect(() => { if (!params.has("compose")) return; const previous = new URLSearchParams(params); previous.delete("compose"); compositionReturn.current = previous.toString() || localStorage.getItem(`openbudget.journal:${getServerAddress()}:${account.id}`) || ""; }, [params.has("compose"), account.id]);
  const p = account.preferences; const ru = p.language === "ru"; const t = (en: string, russian: string) => ru ? russian : en;
  const scope = JSON.stringify([p.record_sort, p.record_sort_direction, ...journalFilterKeys.map((key) => params.get(key))]);
  const positionKey = `openbudget.journal-position:${getServerAddress()}:${account.id}`;
  const [saved, setPage] = useState(() => readJournalPosition(positionKey, scope));
  const position = saved.scope === scope ? saved : readJournalPosition(positionKey, scope);
  const { cursor, previous: history } = position;
  const positionRef = useRef(position);
  const restoreScroll = useRef(true);
  const recovery = useRef<AbortController>(undefined);
  const recoveryKey = useRef<string>(undefined);
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    positionRef.current = position;
  }, [position]);
  useEffect(() => {
    recoveryKey.current = undefined;
    setRecovering(false);
    return () => recovery.current?.abort();
  }, [positionKey, scope]);
  const setJournalPage = (next: typeof position) => {
    positionRef.current = next;
    setPage(next);
    storeJournalPosition(positionKey, next);
  };
  const activeRecordType = useRef(recordType); activeRecordType.current = recordType;
  const [draft, setDraft] = useState(() => initialDraft(account)); const [editing, setEditing] = useState<RecordItem>(); const [deleting, setDeleting] = useState<RecordItem>(); const [moving, setMoving] = useState<RecordItem>(); const [moveDate, setMoveDate] = useState(""); const [moveAnchor, setMoveAnchor] = useState(""); const [movePosition, setMovePosition] = useState<"before" | "after">("before"); const [createdCategory, setCreatedCategory] = useState<Category>(); const [newCategory, setNewCategory] = useState(false); const [newName, setNewName] = useState(""); const [newParent, setNewParent] = useState(""); const [manual, setManual] = useState(false); const [error, setError] = useState(""); const [journalError, setJournalError] = useState("");
  useEffect(() => { if (!composing && !editing && params.has("compose")) { const timer = window.setTimeout(() => { const next = new URLSearchParams(compositionReturn.current); setParams(next, { replace: true }); }, 0); return () => window.clearTimeout(timer); } }, [composing, editing, params, setParams]);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  useEffect(() => {
    if (!editing || editing.record_type !== recordType) setDraft((current) => ({ ...current, category: "" }));
    setNewParent("");
  }, [recordType]);
  const typeFilter = params.get("type") === "expense" || params.get("type") === "income" ? params.get("type") as RecordType : "all";
  const filters: RecordFilters = { record_type: typeFilter, sort: p.record_sort, direction: p.record_sort_direction, ...(cursor ? { cursor } : {}), ...(params.get("from") ? { date_from: params.get("from")! } : {}), ...(params.get("to") ? { date_to: params.get("to")! } : {}), ...(params.get("description") ? { description: params.get("description")! } : {}), ...(params.get("currency") ? { currency: params.get("currency")! } : {}), ...(params.get("created_from") ? { created_from: params.get("created_from")! } : {}), ...(params.get("created_to") ? { created_to: params.get("created_to")! } : {}), ...(params.get("min") ? { amount_min: params.get("min")! } : {}), ...(params.get("max") ? { amount_max: params.get("max")! } : {}), ...(params.get("category") ? { category_id: Number(params.get("category")), subtree: params.get("subtree") !== "false" } : {}) };
  const journal = useQuery({ queryKey: ["records", filters], queryFn: () => listRecords(filters), placeholderData: keepPreviousData });
  const records = journal.data?.items ?? [];
  const expenseCategories = useQuery({ queryKey: ["categories", "expense"], queryFn: () => getCategoryTree("expense").then((tree) => tree.items) });
  const incomeCategories = useQuery({ queryKey: ["categories", "income"], queryFn: () => getCategoryTree("income").then((tree) => tree.items) });
  const filterCategories = [...flattenCategories(expenseCategories.data ?? []), ...flattenCategories(incomeCategories.data ?? [])];
  const applyFilters = (values: Partial<Record<(typeof journalFilterKeys)[number], string>>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    restoreScroll.current = true;
    setParams(next, { replace: true });
  };
  const sortUpdate = useMutation({
    mutationFn: (preferences: Sort) => updateAccount({ preferences }, account),
    onSuccess: (next) => { onAccountChange(next); setSortDraft(undefined); },
    onError: (e) => setJournalError(e.message),
  });
  const exportMutation = useMutation({ mutationFn: () => {
    const { cursor: _cursor, limit: _limit, ...exportFilters } = filters;
    return exportRecords({ ...exportFilters, format: exportFormat, scope: exportScope });
  }, onSuccess: (blob) => { downloadExport(blob, exportFormat); setExportView("ready"); }, onError: (e) => setJournalError(e.message) });
  const moveMutation = useMutation({ mutationFn: ({ record, occurred_on, anchor, position }: { record: RecordItem; occurred_on: string; anchor?: number; position?: "before" | "after" }) => {
    if (!journal.data) throw new Error(t("Reload transactions before moving.", "Обновите список перед перемещением."));
    return moveRecord(record, { occurred_on, order_revision: journal.data.order_revision, ...(anchor ? (position === "before" ? { before_id: anchor } : { after_id: anchor }) : {}) });
  }, onSuccess: async ({ record }) => {
    if (moving && editing?.id === record.id) {
      setEditing(record);
      if (draft.date === displayDate(editing.occurred_on, p.date_format)) set("date", displayDate(record.occurred_on, p.date_format));
    }
    setMoving(undefined);
    setJournalError("");
    await refresh();
  }, onError: (e) => setJournalError(e instanceof APIError && (e.status === 409 || e.status === 412) ? t("Transactions changed. Refresh and retry; the last confirmed order is retained.", "Операции изменились. Обновите список и повторите попытку; сохранённый порядок не изменён.") : e.message) });
  const { dragAndDropHooks } = useDragAndDrop<RecordItem>({ getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })), isDisabled: p.record_sort !== "occurred_on" || moveMutation.isPending || journal.isPlaceholderData, onReorder: (event) => {
    const source = records.find((record) => record.id === Number([...event.keys][0])); const target = records.find((record) => record.id === Number(event.target.key));
    if (source && target && source.id !== target.id) moveMutation.mutate({ record: source, occurred_on: target.occurred_on, anchor: target.id, position: event.target.dropPosition === "before" ? "before" : "after" });
  } });
  const typeCategories = recordType === "expense" ? expenseCategories : incomeCategories;
  const options = flattenCategories(typeCategories.data ?? categories);
  if (createdCategory && createdCategory.record_type === recordType && !options.some(({ category }) => category.id === createdCategory.id)) options.push({ category: createdCategory, depth: 0 });
  const parentCategories = new Map(filterCategories.map(({ category }) => [category.id, category]));
  const selectedCategory = options.find(({ category }) => String(category.id) === draft.category)?.category;
  const iso = parseDisplayedDate(draft.date, p.date_format); const amount = normalizeAmount(draft.amount, draft.currency);
  const desktop = Boolean(getDesktopBridge());
  const needsQuote = !desktop && draft.currency !== p.main_currency && (!editing || draft.currency !== editing.currency);
  const quote = useQuery({ queryKey: ["rateQuote", draft.currency, iso, p.main_currency], queryFn: () => getExchangeQuote(draft.currency, iso!), enabled: Boolean(needsQuote && iso && !manual), retry: false });
  const rateUnavailable = Boolean(needsQuote && quote.error && !manual);
  const initialRate = draft.manualRate || localizeDecimal(editing && draft.currency === editing.currency ? editing.conversion.rate : quote.data?.observation.rate ?? "", p.language);
  const refresh = async () => { await Promise.all(["records", "categories", "categoryTree", "breakdown", "series", "overview"].map((key) => queryClient.invalidateQueries({ queryKey: [key] }))); };
  const save = useMutation({ mutationFn: async () => {
    if (!draft.category || !options.some(({ category }) => category.id === Number(draft.category)) || !amount || !iso) throw new Error(t("Check the category, amount, and date.", "Проверьте категорию, сумму и дату."));
    if (draft.description.length > 128) throw new Error(t("Description is too long.", "Описание слишком длинное."));
    if (editing && draft.currency !== editing.currency && !draft.confirmCurrency) throw new Error(t("Confirm the currency change.", "Подтвердите изменение валюты."));
    const normalizedRate = draft.manualRate.trim().replace(",", ".");
    if (manual && !validManualRate(normalizedRate)) throw new Error(t("Enter a positive exchange rate with up to 18 decimals.", "Введите положительный курс с точностью до 18 знаков."));
    if (needsQuote && !manual && !quote.data) throw new Error(t("Load a rate or enter one manually.", "Загрузите курс или введите его вручную."));
    const common = { category_id: Number(draft.category), amount, currency: draft.currency, occurred_on: iso, description: draft.description.trim() || null };
    const rate = manual ? { manual_rate: normalizedRate } : needsQuote && quote.data ? { quote_token: quote.data.token } : {};
    if (!editing) return createRecord({ ...common, ...rate });
    const body: RecordUpdate = { ...common, ...rate, ...(draft.currency !== editing.currency ? { currency_change_confirmed: true } : {}) };
    return updateRecord(editing, body);
  }, onSuccess: async () => { await refresh(); setEditing(undefined); setDraft({ ...initialDraft(account), category: draft.category }); setManual(false); setError(""); setAttempted(false); setComposing(false); }, onError: (e) => setError(e instanceof APIError && e.status === 412 ? t("This transaction changed elsewhere. Refresh the current version; your draft will be kept.", "Операция изменена на другом устройстве. Обновите версию; черновик сохранится.") : e.message) });
  const remove = useMutation({ mutationFn: deleteRecord, onSuccess: async () => { setDeleting(undefined); discardForm(); await refresh(); }, onError: (e) => setError(e.message) });
  const addCategory = useMutation({ mutationFn: () => createCategory({ name: newName.trim(), record_type: recordType, parent_id: newParent ? Number(newParent) : null }), onSuccess: async (category) => { await refresh(); if (category.record_type === activeRecordType.current) { setCreatedCategory(category); set("category", String(category.id)); } setNewCategory(false); setNewName(""); setNewParent(""); }, onError: (e) => setError(e.message) });
  const reloadMove = async () => { if (!moving) return; try { const [current] = await Promise.all([getRecord(moving.id), journal.refetch()]); setMoving(current); setJournalError(""); } catch (e) { setJournalError(e instanceof Error ? e.message : "Request failed."); } };
  const reloadDelete = async () => { if (!deleting) return; try { const current = await getRecord(deleting.id); setDeleting(current); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Request failed."); } };
  const reload = async () => { if (!editing) return; try { setEditing(await getRecord(editing.id)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Request failed."); } };
  const showForm = (composing || Boolean(editing)) && !moving;
  const showingJournal = !showForm && !moving && !showImport && !showFilters && !sortDraft && !exportView;
  const scrollToAnchor = useRef(false);
  useEffect(() => {
    if (!showingJournal || journal.isPending || journal.isPlaceholderData || journal.isError || recovering) return;
    const remember = () => {
      const visible = Array.from(document.querySelectorAll<HTMLElement>("[data-journal-record]"))
        .find((row) => row.getBoundingClientRect().bottom > 0);
      const anchor = visible ? Number(visible.dataset.journalRecord) : records[0]?.id;
      positionRef.current = { ...positionRef.current, anchor, scroll: window.scrollY };
      storeJournalPosition(positionKey, positionRef.current);
    };
    const frame = requestAnimationFrame(() => {
      if (restoreScroll.current) {
        restoreScroll.current = false;
        const current = positionRef.current;
        const anchor = scrollToAnchor.current && current.anchor
          ? document.querySelector<HTMLElement>(`[data-journal-record="${current.anchor}"]`)
          : null;
        scrollToAnchor.current = false;
        if (anchor) anchor.scrollIntoView?.({ block: "start" });
        else if (window.scrollY !== current.scroll) window.scrollTo(0, current.scroll);
      }
      remember();
      window.addEventListener("scroll", remember, { passive: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", remember);
    };
  }, [showingJournal, journal.isPending, journal.isPlaceholderData, journal.isError, journal.data, positionKey, scope, recovering]);
  const closeForm = () => { if (save.isPending) return; const original = initialDraft(account, editing); const dirty = JSON.stringify(draft) !== JSON.stringify(original) || newCategory; if (dirty) { setConfirmDiscard(true); return; } discardForm(); };
  const discardForm = () => { setEditing(undefined); setComposing(false); setNewCategory(false); setPicker(undefined); setRateDraft(undefined); setConfirmDiscard(false); setDraft(initialDraft(account)); setManual(false); setError(""); setAttempted(false); };
  useEffect(() => {
    if (locationKey.current === location.key) return;
    locationKey.current = location.key;
    if (navigation === "REPLACE") return;
    discardForm();
    setComposing(params.get("compose") === "new");
    setShowFilters(false);
    setSortDraft(undefined);
    setShowImport(false);
    setExportView(undefined);
    setDeleting(undefined);
    setMoving(undefined);
    setJournalError("");
  }, [location.key]);
  const dirty = (composing || Boolean(editing)) && (save.isPending || JSON.stringify(draft) !== JSON.stringify(initialDraft(account, editing)) || newCategory);
  const openComposition = () => {
    restoreScroll.current = true;
    setEditing(undefined);
    setDraft(initialDraft(account));
    setComposing(true);
    setManual(false);
    setError("");
    setAttempted(false);
  };
  const openEdit = (record: RecordItem) => {
    restoreScroll.current = true;
    positionRef.current = { ...positionRef.current, anchor: positionRef.current.anchor ?? record.id, scroll: window.scrollY };
    setComposing(false);
    setEditing(record);
    onRecordTypeChange(record.record_type);
    setDraft(initialDraft(account, record));
    setError("");
    setManual(false);
    setAttempted(false);
  };
  const closeCategoryEditor = () => {
    setNewCategory(false);
    setNewName("");
    setNewParent("");
    setError("");
  };
  const changeCurrency = (currency: string) => {
    if (currency === draft.currency) return;
    setDraft((current) => ({ ...current, currency, confirmCurrency: false, manualRate: "" }));
    setManual(false);
  };
  const closePicker = () => setPicker(undefined);
  const cancelMove = () => { setMoving(undefined); setJournalError(""); };
  const backToJournal = () => { setExportView(undefined); setSortDraft(undefined); setShowFilters(false); setJournalError(""); };
  const signedAmount = (record: RecordItem) => `${record.record_type === "income" ? "+" : "−"}${displayAmount(record.amount, record.currency, p.language)}`;
  const storedRate = (record: RecordItem) => record.conversion.status === "missing"
    ? t("The original amount is saved. The converted amount will appear when a rate is available.", "Исходная сумма сохранена. Пересчитанная сумма появится, когда будет доступен курс.")
    : `1${currencySymbol(record.currency, p.language)} = ${localizeDecimal(record.conversion.rate, p.language)}${currencySymbol(record.conversion.target_currency, p.language)} · ${displayDate(record.conversion.effective_date, p.date_format)} · ${record.conversion.status === "provisional" ? t("Provisional rate", "Предварительный курс") : rateSourceLabel(record.conversion.source, p.language)}`;
  const sortLabels = {
    occurred_on: t("Transaction date", "Дата операции"),
    created_at: t("Date created", "Дата создания"),
    updated_at: t("Last modified", "Дата изменения"),
  };
  const hasDates = Boolean(filters.date_from || filters.date_to);
  const dateRange = hasDates ? [filters.date_from, filters.date_to].filter(Boolean).map((date) => displayDate(date!, p.date_format)).join("–") : t("Any date", "Любая дата");
  const filterChips = [
    { keys: ["from", "to"], label: dateRange, visible: hasDates },
    { keys: ["currency"], label: currencySymbol(filters.currency ?? p.main_currency, p.language), visible: Boolean(filters.currency) },
    { keys: ["category", "subtree"], label: parentCategories.get(filters.category_id ?? 0)?.name ?? t("Category", "Категория"), visible: Boolean(filters.category_id) },
    { keys: ["min", "max"], label: t("Amount range", "Диапазон сумм"), visible: Boolean(filters.amount_min || filters.amount_max) },
    { keys: ["created_from", "created_to"], label: t("Creation date", "Дата создания"), visible: Boolean(filters.created_from || filters.created_to) },
  ].filter(({ visible }) => visible);
  const activeFilters = filterChips.length > 0 || Boolean(filters.description) || typeFilter !== "all";
  const clearFilters = () => applyFilters(Object.fromEntries(journalFilterKeys.map((key) => [key, ""])));
  const recoverPage = async () => {
    recovery.current?.abort();
    const controller = new AbortController();
    recovery.current = controller;
    const current = positionRef.current;
    setRecovering(true);
    try {
      const found = current.anchor ? await findJournalPage(filters, current.anchor, controller.signal) : undefined;
      if (controller.signal.aborted) return;
      if (found) queryClient.setQueryData(["records", found.query], found.page);
      restoreScroll.current = true;
      scrollToAnchor.current = Boolean(found);
      setJournalPage(found ? { ...current, cursor: found.cursor, previous: found.previous }
        : { scope, previous: [], scroll: 0 });
      if (!found) void queryClient.invalidateQueries({ queryKey: ["records"], refetchType: "none" });
    } catch {
      if (!controller.signal.aborted) setJournalPage({ scope, previous: [], scroll: 0 });
    } finally {
      if (!controller.signal.aborted) setRecovering(false);
    }
  };
  useEffect(() => {
    const error = journal.error;
    const attempt = `${scope}:${cursor}`;
    if (!cursor || recoveryKey.current === attempt || !(error instanceof APIError) ||
        !["VALIDATION_ERROR", "DESKTOP_CURSOR_CHANGED"].includes(error.code)) return;
    recoveryKey.current = attempt;
    void recoverPage();
  }, [journal.error, cursor, scope]);
  const retryJournal = () => { if (cursor) void recoverPage(); else void journal.refetch(); };
  const changePage = (next: string | undefined, previous: (string | null)[]) => {
    restoreScroll.current = true;
    setJournalPage({ scope, cursor: next, previous, scroll: 0 });
  };

  if (showImport) return <div className="ob-record-subpage ob-record-screen">
    <ImportWorkflow account={account} onClose={() => setShowImport(false)} />
  </div>;

  if (showFilters) return <div className="ob-record-subpage ob-record-screen">
    <RecordHeading title={t("Filters", "Фильтры")} language={p.language} onBack={backToJournal} />
    <JournalFilterPanel
      params={params}
      preferences={p}
      categories={filterCategories}
      t={t}
      onApply={(values) => { applyFilters(values); backToJournal(); }}
      onReset={() => { clearFilters(); backToJournal(); }}
      onClose={backToJournal}
    />
  </div>;

  if (sortDraft) return <div className="ob-record-subpage ob-record-screen">
    <RecordHeading title={t("Sort transactions", "Сортировка операций")} language={p.language} onBack={backToJournal} />
    <section className="ob-card ob-journal-panel ob-journal-panel-narrow">
      <h2>{t("Transaction order", "Порядок операций")}</h2>
      <div className="ob-record-sort-options" role="group" aria-label={t("Sort by", "Сортировать по")}>
        {(Object.keys(sortLabels) as (keyof typeof sortLabels)[]).map((sort) =>
          <RecordChip key={sort} selected={sortDraft.record_sort === sort} onPress={() => setSortDraft({ ...sortDraft, record_sort: sort })}>{sortLabels[sort]}</RecordChip>)}
      </div>
      <div className="ob-record-chips" role="group" aria-label={t("Sort direction", "Направление сортировки")}>
        <RecordChip selected={sortDraft.record_sort_direction === "desc"} onPress={() => setSortDraft({ ...sortDraft, record_sort_direction: "desc" })}>{t("Newest first", "Сначала новые")}</RecordChip>
        <RecordChip selected={sortDraft.record_sort_direction === "asc"} onPress={() => setSortDraft({ ...sortDraft, record_sort_direction: "asc" })}>{t("Oldest first", "Сначала старые")}</RecordChip>
      </div>
      <RecordNotice title={t("Your manual order is preserved", "Ручной порядок сохраняется")}>
        {t("Return to transaction-date order to reorder transactions within a day.", "Чтобы менять порядок операций внутри дня, вернитесь к сортировке по дате операции.")}
      </RecordNotice>
      {journalError && <p className="ob-journal-error" role="alert">{journalError}</p>}
      <div className="ob-record-actions">
        <Button className="ob-button-filled" isDisabled={sortUpdate.isPending} onPress={() => { setJournalError(""); sortUpdate.mutate(sortDraft); }}>{t("Apply", "Применить")}</Button>
        <Button isDisabled={sortUpdate.isPending} onPress={backToJournal}>{t("Cancel", "Отмена")}</Button>
      </div>
    </section>
  </div>;

  if (exportView) return <div className="ob-record-subpage ob-record-screen">
    <RecordHeading title={exportView === "ready" ? t("Export ready", "Экспорт готов") : t("Export", "Экспорт")} language={p.language} onBack={exportMutation.isPending ? undefined : backToJournal} />
    <section className="ob-card ob-journal-panel">
      {exportView === "ready" ? <>
        <h2>{t("Your file is ready", "Файл готов")}</h2>
        <p>openbudget.{exportFormat}</p>
        <p>{t("Includes every matching transaction and its stored exchange rate.", "Включены все подходящие операции и их сохранённые курсы.")}</p>
        <Button className="ob-button-filled ob-export-download" isDisabled={!exportMutation.data} onPress={() => { if (exportMutation.data) downloadExport(exportMutation.data, exportFormat); }}>{t("Download file", "Скачать файл")}</Button>
        <Button isDisabled={exportMutation.isPending} onPress={backToJournal}>{t("Back to transactions", "К операциям")}</Button>
      </> : <>
        <h2>{t("Export transactions", "Экспорт операций")}</h2>
        <div className="ob-record-chips" role="group" aria-label={t("Format", "Формат")}>
          {(["csv", "tsv", "xlsx"] as const).map((format) => <RecordChip key={format} selected={exportFormat === format} onPress={() => setExportFormat(format)}>{format === "xlsx" ? "Excel" : format.toUpperCase()}</RecordChip>)}
        </div>
        <SelectField label={t("Transactions to export", "Операции для экспорта")} value={exportScope} onChange={(e) => setExportScope(e.target.value as typeof exportScope)}>
          <option value="filtered">{t("Matching current filters", "По текущим фильтрам")}</option>
          <option value="all">{t("All transactions", "Все операции")}</option>
        </SelectField>
        <Field label={t("Date range", "Диапазон дат")} value={exportScope === "all" ? t("Any date", "Любая дата") : dateRange} readOnly />
        <Field label={t("Row order", "Порядок строк")} value={t("Current sort order", "Текущая сортировка")} readOnly />
        <RecordNotice title={t("The entire matching set is exported", "Экспортируются все подходящие операции")}>
          {t("Includes unloaded pages, original amounts, and stored exchange rates.", "Включены незагруженные страницы, исходные суммы и сохранённые курсы.")}
        </RecordNotice>
        <div className="ob-record-actions">
          <Button className="ob-button-filled" isDisabled={exportMutation.isPending} onPress={() => { setJournalError(""); exportMutation.mutate(); }}>{exportMutation.isPending ? t("Preparing…", "Подготовка…") : t("Download file", "Скачать файл")}</Button>
          <Button isDisabled={exportMutation.isPending} onPress={backToJournal}>{t("Cancel", "Отмена")}</Button>
        </div>
      </>}
      {journalError && <p className="ob-journal-error" role="alert">{t("Export failed. Your transactions are unchanged. Try again.", "Экспорт не удался. Операции сохранены. Повторите попытку.")} {journalError}</p>}
    </section>
  </div>;

  if (moving) return <div className="ob-record-subpage ob-record-screen">
    <DraftGuard dirty={dirty || moveMutation.isPending} pending={moveMutation.isPending} language={p.language} />
    <RecordHeading title={t("Move transaction", "Переместить операцию")} language={p.language} onBack={moveMutation.isPending ? undefined : cancelMove} />
    <section className="ob-card ob-journal-panel ob-journal-panel-narrow">
      <h2>{t("Move transaction", "Переместить операцию")}</h2>
      <Field label={t("Transaction", "Операция")} value={`${moving.category.name} · ${displayAmount(moving.amount, moving.currency, p.language)}`} readOnly />
      <DateInput label={t("New date", "Новая дата")} format={p.date_format} language={p.language} value={moveDate} onChange={(value) => { setMoveDate(value); setMoveAnchor(""); }} />
      <SelectField label={t("Within-day position", "Позиция в пределах дня")} value={moveAnchor} onChange={(e) => setMoveAnchor(e.target.value)}>
        <option value="">{t("At end", "В конце")}</option>
        {records.filter((record) => record.id !== moving.id && record.occurred_on === parseDisplayedDate(moveDate, p.date_format)).map((record) =>
          <option key={record.id} value={record.id}>{record.category.name} · {displayAmount(record.amount, record.currency, p.language)}</option>)}
      </SelectField>
      {moveAnchor && <SelectField label={t("Placement", "Размещение")} value={movePosition} onChange={(e) => setMovePosition(e.target.value as "before" | "after")}>
        <option value="before">{t("Before", "Перед")}</option><option value="after">{t("After", "После")}</option>
      </SelectField>}
      <RecordNotice title={t("Your stored exchange rate is retained", "Сохранённый курс не изменится")}>
        {storedRate(moving)}. {t("The transaction date and position will change.", "Дата и позиция операции изменятся.")}
      </RecordNotice>
      {journalError && <div role="alert" className="ob-journal-error">{journalError}<Button onPress={() => void reloadMove()}>{t("Refresh", "Обновить")}</Button></div>}
      <Button className="ob-button-filled" isDisabled={moveMutation.isPending || !parseDisplayedDate(moveDate, p.date_format)} onPress={() => moveMutation.mutate({
        record: moving,
        occurred_on: parseDisplayedDate(moveDate, p.date_format)!,
        ...(moveAnchor ? { anchor: Number(moveAnchor), position: movePosition } : {}),
      })}>{t("Move", "Переместить")}</Button>
      <Button isDisabled={moveMutation.isPending} onPress={cancelMove}>{t("Cancel", "Отмена")}</Button>
    </section>
  </div>;

  if (picker === "category" || picker === "currency") {
    const chooseCategory = picker === "category";
    const currencyNames = new Intl.DisplayNames(p.language, { type: "currency" });
    const currencyOptions = new Set([p.main_currency, "USD", "EUR", "GBP", ...currencies]);
    const title = chooseCategory ? t("Choose category", "Выберите категорию") : t("Choose currency", "Выберите валюту");
    return <div className="ob-record-subpage ob-record-screen">
      <DraftGuard dirty={dirty} pending={false} language={p.language} />
      <RecordHeading title={title} language={p.language} onBack={closePicker} />
      <RecordPicker
        heading={chooseCategory ? recordType === "expense" ? t("Expense category", "Категория расхода") : t("Income category", "Категория дохода") : t("Transaction currency", "Валюта операции")}
        searchLabel={chooseCategory ? t("Search categories", "Поиск категорий") : t("Search currencies", "Поиск валют")}
        options={chooseCategory ? options.map(({ category }) => ({
          id: String(category.id),
          label: categoryPath(category, parentCategories),
        })) : [...currencyOptions].map((code) => ({ id: code, label: `${currencySymbol(code, p.language)} · ${currencyNames.of(code) ?? code}` }))}
        selected={chooseCategory ? draft.category : draft.currency}
        compact={!chooseCategory}
        language={p.language}
        t={t}
        onSelect={(value) => { if (chooseCategory) set("category", value); else changeCurrency(value); closePicker(); }}
        onClose={closePicker}
        onCreate={chooseCategory ? () => { closePicker(); setError(""); setNewCategory(true); } : undefined}
      />
    </div>;
  }

  if (picker === "date") return <div className="ob-record-screen">
    <DraftGuard dirty={dirty} pending={false} language={p.language} />
    <RecordHeading title={t("Select a date", "Выберите дату")} language={p.language} onBack={closePicker} />
    <TransactionDatePicker value={draft.date} preferences={p} t={t} onSelect={(value) => { set("date", value); closePicker(); }} onCancel={closePicker} />
  </div>;

  if (rateDraft !== undefined) return <div className="ob-record-subpage ob-record-screen">
    <DraftGuard dirty={dirty || rateDraft !== initialRate} pending={false} language={p.language} />
    <RecordHeading title={rateUnavailable ? t("Rate unavailable", "Курс недоступен") : t("Transaction exchange rate", "Курс операции")} language={p.language} onBack={() => setRateDraft(undefined)} />
    <section className={`ob-card ob-journal-panel ${rateUnavailable ? "ob-journal-state ob-record-rate-unavailable" : "ob-record-rate"}`}>
      <h2>{rateUnavailable ? t("Exchange rate unavailable", "Курс обмена недоступен") : t("This transaction’s rate", "Курс этой операции")}</h2>
      {rateUnavailable && <div className="ob-record-error-notice" role="alert">
        <strong>{t("No rate available for the selected date", "На выбранную дату курс недоступен")}</strong>
        <p>{t("Enter a rate manually or retry loading.", "Введите курс вручную или повторите загрузку.")}</p>
      </div>}
      {!rateUnavailable && editing && draft.currency === editing.currency && <p className="ob-record-rate-equivalent">
        {displayAmount(editing.amount, editing.currency, p.language)} → {displayAmount(editing.conversion.converted_amount, editing.conversion.target_currency, p.language)}
      </p>}
      <Field label={t(`1${currencySymbol(draft.currency, p.language)} in ${currencySymbol(p.main_currency, p.language)}`, `1${currencySymbol(draft.currency, p.language)} в ${currencySymbol(p.main_currency, p.language)}`)}
        value={rateDraft} inputMode="decimal" error={rateError} onChange={(event) => { setRateDraft(event.target.value); setRateError(""); }} />
      {!rateUnavailable && editing && draft.currency === editing.currency && <p className="ob-record-timestamps">{rateSourceLabel(editing.conversion.source, p.language)} · {displayDate(editing.conversion.effective_date, p.date_format)}</p>}
      {!rateUnavailable && <RecordNotice title={t("Applies to this transaction only", "Только для этой операции")}>
        {t("Other transactions and shared rates stay unchanged. Moving the date retains this rate.", "Курс действует для этой операции при переносе даты.")}
      </RecordNotice>}
      {rateUnavailable && <Button className="ob-record-secondary" isDisabled={quote.isFetching} onPress={() => {
        void quote.refetch().then(({ data }) => {
          if (data) setRateDraft((current) => current === rateDraft ? undefined : current);
        });
      }}>{quote.isFetching ? t("Loading exchange rate…", "Загрузка курса…") : t("Retry loading", "Повторить загрузку")}</Button>}
      <Button className="ob-button-filled" onPress={() => {
        const rate = rateDraft.trim().replace(",", ".");
        if (!validManualRate(rate)) {
          setRateError(t("Enter a positive exchange rate with up to 18 decimals.", "Введите положительный курс с точностью до 18 знаков."));
          return;
        }
        set("manualRate", rateDraft);
        setManual(true);
        setRateDraft(undefined);
      }}>{rateUnavailable ? t("Save manual rate", "Сохранить ручной курс") : t("Save exchange rate", "Сохранить курс")}</Button>
      <Button onPress={() => setRateDraft(undefined)}>{t("Cancel", "Отмена")}</Button>
    </section>
  </div>;

  if (showForm) return <div className="ob-record-subpage ob-record-screen">
    <DraftGuard dirty={dirty} pending={save.isPending || remove.isPending || addCategory.isPending} language={p.language} />
    <RecordHeading title={newCategory ? t("New category", "Новая категория") : editing ? t("Edit transaction", "Изменить операцию") : t("New transaction", "Новая операция")}
      language={p.language} onBack={save.isPending || addCategory.isPending ? undefined : newCategory ? closeCategoryEditor : closeForm} />
    <div className="ob-record-chips" role="group" aria-label={t("Transaction type", "Тип операции")}>
      <RecordChip disabled={save.isPending || addCategory.isPending} selected={recordType === "expense"} onPress={() => onRecordTypeChange("expense")}>{t("Expense", "Расход")}</RecordChip>
      <RecordChip disabled={save.isPending || addCategory.isPending} selected={recordType === "income"} onPress={() => onRecordTypeChange("income")}>{t("Income", "Доход")}</RecordChip>
    </div>
    <section className="ob-card ob-journal-panel ob-record-compose">
      <h2>{newCategory ? t("Category details", "Сведения о категории") : t("Transaction details", "Детали операции")}</h2>
      <fieldset className="ob-record-fields" disabled={save.isPending || addCategory.isPending}>
        {newCategory ? <>
          <Field label={t("Category name", "Название категории")} value={newName} onChange={(e) => setNewName(e.target.value)} />
          <SelectField label={t("Parent category", "Родительская категория")} value={newParent} onChange={(e) => setNewParent(e.target.value)}>
            <option value="">{t("Root", "Корень")}</option>
            {options.map(({ category, depth }) => <option key={category.id} value={category.id}>{"— ".repeat(depth)}{category.name}</option>)}
          </SelectField>
          <div className="ob-record-actions">
            <Button className="ob-button-filled" isDisabled={!newName.trim() || addCategory.isPending} onPress={() => addCategory.mutate()}>{t("Create category", "Создать категорию")}</Button>
            <Button isDisabled={addCategory.isPending} onPress={closeCategoryEditor}>{t("Cancel", "Отмена")}</Button>
          </div>
        </> : <>
          <div className="ob-record-amount-fields">
            <Field label={t("Amount", "Сумма")} inputMode="decimal" error={attempted && !amount ? t("Enter a positive amount in the currency’s precision.", "Введите положительную сумму с допустимой точностью валюты.") : undefined} value={draft.amount} onChange={(e) => set("amount", e.target.value)} />
            <RecordPickerTrigger label={t("Currency", "Валюта")} value={currencySymbol(draft.currency, p.language)} onPress={() => setPicker("currency")} />
          </div>
          <RecordPickerTrigger label={t("Category", "Категория")} value={selectedCategory
            ? categoryPath(selectedCategory, parentCategories)
            : t("Choose a category", "Выберите категорию")} invalid={attempted && !draft.category} onPress={() => setPicker("category")} />
          {attempted && !draft.category && <p role="alert" className="ob-journal-error">{t("Choose a category.", "Выберите категорию.")}</p>}
          {typeCategories.error && <div role="alert" className="ob-journal-error">{typeCategories.error.message}<Button onPress={() => void typeCategories.refetch()}>{t("Retry", "Повторить")}</Button></div>}
          <Button onPress={() => { setError(""); setNewCategory(true); }}>{t("Create category", "Создать категорию")}</Button>
          <RecordPickerTrigger label={t("Transaction date", "Дата операции")} value={draft.date} invalid={attempted && !iso} onPress={() => setPicker("date")} />
          {attempted && !iso && <p role="alert" className="ob-journal-error">{t("Enter a valid date.", "Введите корректную дату.")}</p>}
          <Field label={t("Description", "Описание")} help={t("Up to 128 characters", "До 128 символов")} value={draft.description} onChange={(e) => set("description", e.target.value)} />
          {editing && editing.currency !== editing.conversion.target_currency && <RecordNotice title={editing.conversion.status === "missing" ? t("No exchange rate", "Без курса") : `${t("Main-currency amount", "Сумма в основной валюте")}: ${displayAmount(editing.conversion.converted_amount, editing.conversion.target_currency, p.language)}`}>{storedRate(editing)}</RecordNotice>}
          {editing && draft.currency !== editing.currency && <label className="ob-radio"><input type="checkbox" checked={draft.confirmCurrency} onChange={(e) => set("confirmCurrency", e.target.checked)} />{t("I confirm the currency change", "Подтверждаю изменение валюты")}</label>}
          {needsQuote && !manual && <div role="status">
            {quote.isFetching ? t("Loading exchange rate…", "Загрузка курса…") : quote.data ? `1${currencySymbol(draft.currency, p.language)} = ${localizeDecimal(quote.data.observation.rate, p.language)}${currencySymbol(p.main_currency, p.language)} · ${displayDate(quote.data.observation.effective_date, p.date_format)} · ${rateSourceLabel(quote.data.observation.source, p.language)}` : quote.error ? t("Rate unavailable. Retry or enter a manual rate.", "Курс недоступен. Повторите попытку или введите курс вручную.") : null}
            {quote.error && <Button onPress={() => void quote.refetch()}>{t("Retry", "Повторить")}</Button>}
          </div>}
          {draft.currency !== p.main_currency && <>
            <Button onPress={() => {
              if (!editing && !rateUnavailable) setManual(!manual);
              else {
                setRateDraft(initialRate);
                setRateError("");
              }
            }}>{editing ? t("Edit this transaction’s rate", "Изменить курс этой операции") : manual ? t("Use automatic rate", "Использовать автоматический курс") : t("Enter a manual rate", "Ввести курс вручную")}</Button>
            {manual && (editing ? <div className="ob-record-manual-rate">
              <span>{t("Manual rate", "Ручной курс")}: {draft.manualRate}</span>
              <Button onPress={() => { setManual(false); set("manualRate", ""); }}>{t("Clear manual rate", "Сбросить ручной курс")}</Button>
            </div> : <Field label={t("Rate for this transaction", "Курс для этой операции")} help={`1${currencySymbol(draft.currency, p.language)} = …${currencySymbol(p.main_currency, p.language)}`} inputMode="decimal" value={draft.manualRate} onChange={(e) => set("manualRate", e.target.value)} />)}
          </>}
          <div className="ob-record-actions">
            <Button className="ob-button-filled" isDisabled={save.isPending || (needsQuote && !manual && (quote.isFetching || !quote.data))} onPress={() => { setAttempted(true); setError(""); save.mutate(); }}>{save.isPending ? t("Saving…", "Сохранение…") : editing ? t("Save", "Сохранить") : t("Add", "Добавить")}</Button>
            <Button isDisabled={save.isPending} onPress={closeForm}>{t("Cancel", "Отмена")}</Button>
          </div>
          {editing && <>
            <p className="ob-record-timestamps">
              {t("Created", "Создано")} {isoToLocalDateTime(editing.created_at, p.date_format, p.timezone).date} · {t("Last modified", "Изменено")} {isoToLocalDateTime(editing.updated_at, p.date_format, p.timezone).date}
            </p>
            <div className="ob-record-actions">
              <Button onPress={() => { setMoving(editing); setMoveDate(displayDate(editing.occurred_on, p.date_format)); setMoveAnchor(""); setJournalError(""); }}>{t("Move", "Переместить")}</Button>
              <Button onPress={() => { setDeleting(editing); setError(""); }}>{t("Delete…", "Удалить…")}</Button>
            </div>
          </>}
        </>}
      </fieldset>
      {error && !deleting && <div className="ob-journal-error" role="alert">{error}{editing && <Button onPress={() => void reload()}>{t("Refresh", "Обновить")}</Button>}</div>}
    </section>
    {confirmDiscard && <ModalOverlay isOpen isDismissable={false} className="ob-modal-backdrop ob-record-backdrop">
      <Modal className="ob-record-dialog-frame"><Dialog className="ob-card ob-journal-panel ob-record-dialog" role="alertdialog" aria-label={t("Discard unsaved changes?", "Отменить несохранённые изменения?")}>
        <h2>{t("Discard unsaved changes?", "Отменить несохранённые изменения?")}</h2>
        <p>{t("Your transaction draft will be lost.", "Черновик операции будет потерян.")}</p>
        <div className="ob-record-actions">
          <Button className="ob-record-secondary" onPress={() => setConfirmDiscard(false)}>{t("Keep editing", "Продолжить редактирование")}</Button>
          <Button className="ob-record-danger" onPress={discardForm}>{t("Discard", "Отменить изменения")}</Button>
        </div>
      </Dialog></Modal>
    </ModalOverlay>}
    {deleting && <ModalOverlay isOpen isDismissable={!remove.isPending} className="ob-modal-backdrop ob-record-backdrop" onOpenChange={(open) => { if (!open) { setDeleting(undefined); setError(""); } }}>
      <Modal className="ob-record-dialog-frame"><Dialog className="ob-card ob-journal-panel ob-record-dialog" role="alertdialog" aria-label={t("Delete transaction?", "Удалить операцию?")}>
        <h2>{t("Delete transaction?", "Удалить операцию?")}</h2>
        <p>{deleting.category.name} · {signedAmount(deleting)} · {displayDate(deleting.occurred_on, p.date_format)}. {t("Period totals will be updated.", "Итоги периода обновятся.")}</p>
        {error && <div className="ob-journal-error" role="alert">{error}<Button onPress={() => void reloadDelete()}>{t("Refresh", "Обновить")}</Button></div>}
        <div className="ob-record-actions">
          <Button className="ob-record-secondary" isDisabled={remove.isPending} onPress={() => { setDeleting(undefined); setError(""); }}>{t("Cancel", "Отмена")}</Button>
          <Button className="ob-record-danger" isDisabled={remove.isPending} onPress={() => remove.mutate(deleting)}>{t("Delete transaction", "Удалить операцию")}</Button>
        </div>
      </Dialog></Modal>
    </ModalOverlay>}
  </div>;

  const empty = journal.isSuccess && records.length === 0;
  const dateSortLabel = `${p.record_sort === "occurred_on" ? t("Date", "Дата") : sortLabels[p.record_sort]} ${p.record_sort_direction === "desc" ? "↓" : "↑"}`;
  const heading = journal.isPending ? t("Loading transactions", "Загрузка операций") : journal.error ? t("Connection error", "Ошибка соединения") : empty ? activeFilters ? t("No results", "Ничего не найдено") : t("No transactions yet", "Операций пока нет") : t("Transactions", "Операции");
  return <section className="ob-record-screen ob-journal">
    <RecordHeading title={heading} language={p.language} action={!journal.isPending && !journal.error ? <Button className="ob-button-filled ob-journal-add" onPress={openComposition}>{t("Add transaction", "Добавить операцию")}</Button> : undefined} />
    {params.get("return")?.startsWith("/dashboard?") && <Link className="ob-button ob-link-button" to={params.get("return")!}>{t("Back to overview", "К обзору")}</Link>}
    {journal.isPending && <section className="ob-card ob-journal-panel ob-journal-state" role="status">
      <h2>{t("Loading transactions", "Загрузка операций")}</h2>
      <div className="ob-record-skeleton" aria-hidden="true"><span /><span /><span /><span /></div>
    </section>}
    {journal.error && !recovering && <section className="ob-card ob-journal-panel ob-journal-state">
      <h2>{t("Could not load data", "Не удалось загрузить данные")}</h2>
      <div className="ob-record-error-notice" role="alert">{journal.error.message}</div>
      <Button className="ob-button-filled" onPress={retryJournal}>{t("Retry", "Повторить")}</Button>
    </section>}
    {empty && <section className="ob-card ob-journal-panel ob-journal-state">
      <h2>{activeFilters ? t("No results", "Ничего не найдено") : t("No transactions yet", "Операций пока нет")}</h2>
      {!activeFilters && <span className="ob-journal-icon ob-journal-icon-receipt" aria-hidden="true" />}
      <p>{activeFilters ? t("Try a different period or remove some filters.", "Выберите другой период или сбросьте фильтры.") : t("Create a category and add your first transaction.", "Создайте категорию и добавьте первую операцию.")}</p>
      {activeFilters ? <Button className="ob-button-filled" onPress={clearFilters}>{t("Reset filters", "Сбросить фильтры")}</Button>
        : <Link className="ob-button ob-button-filled ob-link-button" to="/categories">{t("Create category", "Создать категорию")}</Link>}
    </section>}
    <div className="ob-record-tools">
      <div className="ob-record-chips" role="group" aria-label={t("Transaction type", "Тип операции")}>
        {(["all", "expense", "income"] as const).map((type) => <RecordChip key={type} selected={typeFilter === type} onPress={() => applyFilters({ type: type === "all" ? "" : type })}>{type === "all" ? t("All", "Все") : type === "expense" ? t("Expenses", "Расходы") : t("Income", "Доходы")}</RecordChip>)}
      </div>
      <div className="ob-record-chips ob-record-toolbar">
        <RecordChip selected={filterChips.length > 0} label={t("Filters", "Фильтры")} onPress={() => setShowFilters(true)}>{t("Filters", "Фильтры")}{filterChips.length > 0 ? ` · ${filterChips.length}` : ""}</RecordChip>
        <RecordChip onPress={() => { setJournalError(""); setSortDraft({ record_sort: p.record_sort, record_sort_direction: p.record_sort_direction }); }}>{dateSortLabel}</RecordChip>
        <Link className="ob-record-chip ob-link-button" to="/categories">{t("Categories", "Категории")}</Link>
      </div>
      <div className="ob-record-search">
        <Field label={t("Search descriptions", "Поиск по описанию")} value={params.get("description") ?? ""} onChange={(e) => applyFilters({ description: e.target.value })} />
      </div>
      <div className="ob-record-actions ob-record-transfer">
        <Button className="ob-record-secondary" onPress={() => setShowImport(true)}>{t("Import", "Импорт")}</Button>
        <Button onPress={() => { setJournalError(""); setExportView("form"); }}>{t("Export", "Экспорт")}</Button>
      </div>
      {filterChips.length > 0 && <div className="ob-record-chips" aria-label={t("Applied filters", "Применённые фильтры")}>
        {filterChips.map(({ keys, label }) => <RecordChip selected key={keys[0]} label={`${t("Remove filter", "Убрать фильтр")}: ${label}`} onPress={() => applyFilters(Object.fromEntries(keys.map((key) => [key, ""])))}>{label}</RecordChip>)}
      </div>}
    </div>
    {journalError && <div role="alert" className="ob-journal-error">{journalError}<Button onPress={() => void journal.refetch()}>{t("Refresh", "Обновить")}</Button></div>}
    {records.length > 0 && <GridList className="ob-journal-grid" aria-label={t("Transaction list", "Список операций")} dragAndDropHooks={dragAndDropHooks}>
      {records.map((record, index) => {
        const date = displayDate(record.occurred_on, p.date_format);
        const typeLabel = record.record_type === "income" ? t("Income", "Доход") : t("Expense", "Расход");
        const amountLabel = displayAmount(record.amount, record.currency, p.language);
        const { date: createdDate, time: createdTime } = isoToLocalDateTime(record.created_at, p.date_format, p.timezone);
        const description = record.description ?? "";
        const foreignAmount = record.currency !== record.conversion.target_currency
          ? record.conversion.status === "missing" ? t("No exchange rate", "Без курса")
            : `≈ ${displayAmount(record.conversion.converted_amount, record.conversion.target_currency, p.language)}${record.conversion.status === "provisional" ? t(" · provisional", " · предварительно") : ""}` : "";
        return <GridListItem id={record.id} textValue={`${typeLabel}, ${record.category.name}, ${amountLabel}, ${date}${description ? `, ${description}` : ""}`} key={record.id}>
          {p.record_sort === "occurred_on" && (index === 0 || records[index - 1].occurred_on !== record.occurred_on) && <h2 className="ob-journal-date">
            <time dateTime={record.occurred_on}>{date}</time>
            {ru && <span className="ob-journal-weekday"> · {russianWeekday.format(new Date(`${record.occurred_on}T00:00:00Z`))}</span>}
          </h2>}
          <div className="ob-journal-row" data-journal-record={record.id}>
            {p.record_sort === "occurred_on" && <AriaButton slot="drag" className="ob-journal-drag" isDisabled={journal.isPlaceholderData || moveMutation.isPending} aria-label={t(`Move ${record.category.name}`, `Переместить ${record.category.name}`)}><span aria-hidden="true" /></AriaButton>}
            <AriaButton className="ob-journal-row-action" aria-label={`${t("Edit", "Изменить")} · ${record.category.name} · ${signedAmount(record)}`} onPress={() => openEdit(record)}>
              <span className={`ob-journal-type ${record.record_type}`} aria-hidden="true"><span className={`ob-journal-icon ob-journal-icon-${record.record_type === "income" ? "income" : "receipt"}`} /></span>
              <span className="ob-journal-details">
                <strong>{record.category.name}</strong>
                <small>{categoryPath(record.category, parentCategories)}</small>
                {(foreignAmount || description) && <small className="ob-record-desktop">{foreignAmount || description}</small>}
              </span>
              <span className="ob-journal-amount">
                <strong className={record.record_type}>{signedAmount(record)}</strong>
                {createdDate && <small className="ob-record-desktop">{createdDate} · {createdTime}</small>}
                {(foreignAmount || description) && <small className="ob-record-mobile">{foreignAmount || description}</small>}
              </span>
            </AriaButton>
          </div>
        </GridListItem>;
      })}
    </GridList>}
    {(history.length > 0 || journal.data?.next_cursor) && <div className="ob-record-actions">
      <Button isDisabled={!history.length || recovering} onPress={() => changePage(history.at(-1) ?? undefined, history.slice(0, -1))}>{t("Previous", "Назад")}</Button>
      <Button isDisabled={!journal.data?.next_cursor || recovering || journal.isPlaceholderData} onPress={() => {
        if (journal.data?.next_cursor) changePage(journal.data.next_cursor, [...history, cursor ?? null]);
      }}>{t("Next", "Далее")}</Button>
    </div>}
  </section>;
}

function RecordHeading({ title, language, onBack, action }: { title: string; language: Preferences["language"]; onBack?: () => void; action?: ReactNode }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const hasBack = Boolean(onBack);
  useEffect(() => {
    if (!hasBack) return;
    const heading = wrapper.current?.querySelector("h1");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }, [title, hasBack]);
  return <div ref={wrapper} className="ob-record-heading-wrap">
    <PageHeading title={title} language={language} action={action}
      back={onBack && <Button className="ob-mobile-back ob-button-icon" aria-label={language === "ru" ? "Назад" : "Back"} onPress={onBack}><span className="ob-record-back-icon" aria-hidden="true" /></Button>} />
  </div>;
}

function RecordChip({ children, selected, disabled, label, onPress }: { children: ReactNode; selected?: boolean; disabled?: boolean; label?: string; onPress: () => void }) {
  return <Button
    className={`ob-record-chip${selected ? " ob-record-chip-selected" : ""}`}
    aria-label={label}
    aria-pressed={label ? undefined : selected}
    isDisabled={disabled}
    onPress={onPress}
  >
    {selected && <span className="ob-record-chip-check" aria-hidden="true" />}
    {children}
  </Button>;
}

function RecordPickerTrigger({ label, value, invalid, onPress }: { label: string; value: string; invalid?: boolean; onPress: () => void }) {
  return <div className="ob-record-picker-trigger" data-invalid={invalid || undefined}>
    <span aria-hidden="true">{label}</span>
    <Button aria-label={`${label}: ${value}`} aria-invalid={invalid || undefined} onPress={onPress}>{value}</Button>
  </div>;
}

function RecordPicker({ heading, searchLabel, options, selected, compact, language, t, onSelect, onClose, onCreate }: {
  heading: string;
  searchLabel: string;
  options: { id: string; label: string }[];
  selected: string;
  compact: boolean;
  language: Preferences["language"];
  t: Translate;
  onSelect: (value: string) => void;
  onClose: () => void;
  onCreate?: () => void;
}) {
  const [search, setSearch] = useState("");
  const normalized = search.trim().toLocaleLowerCase(language);
  const matches = options.filter(({ id, label }) => `${label} ${id}`.toLocaleLowerCase(language).includes(normalized));
  return <section className="ob-card ob-journal-panel ob-record-picker" onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
    <h2>{heading}</h2>
    <Field label={searchLabel} value={search} onChange={(event) => setSearch(event.target.value)} />
    <ul className={`ob-record-picker-options${compact ? " ob-record-picker-options-compact" : ""}`}>
      {matches.map(({ id, label }) => <li key={id}>
        <Button aria-current={id === selected ? "true" : undefined} onPress={() => onSelect(id)}>{label}</Button>
      </li>)}
    </ul>
    {matches.length === 0 && <p role="status">{t("No results", "Ничего не найдено")}</p>}
    {onCreate && <Button onPress={onCreate}>{t("Create category", "Создать категорию")}</Button>}
    <Button onPress={onClose}>{t("Cancel", "Отмена")}</Button>
  </section>;
}

function TransactionDatePicker({ value, preferences, t, onSelect, onCancel }: {
  value: string;
  preferences: Preferences;
  t: Translate;
  onSelect: (value: string) => void;
  onCancel: () => void;
}) {
  const [date, setDate] = useState(value);
  const [manualInput, setManualInput] = useState(false);
  const valid = Boolean(parseDisplayedDate(date, preferences.date_format));
  const label = t("Transaction date", "Дата операции");
  return <div className="ob-record-date-picker">
    <div className="ob-record-calendar">
      <div className="ob-record-calendar-summary">
        <div><span>{label}</span><strong>{date || preferences.date_format}</strong></div>
        <Button className="ob-button-icon" aria-expanded={manualInput} aria-label={t("Enter date manually", "Ввести дату вручную")} onPress={() => setManualInput(!manualInput)}>✎</Button>
      </div>
      {manualInput ? <div className="ob-record-date-manual">
        <Field label={label} value={date} onChange={(event) => setDate(event.target.value)} placeholder={preferences.date_format}
          error={date.length >= 10 && !valid ? t("Enter a valid date.", "Введите корректную дату.") : undefined} />
      </div> : <DateCalendar value={date} format={preferences.date_format} label={label} language={preferences.language} firstDayOfWeek="mon" onChange={setDate} />}
    </div>
    <div className="ob-record-actions">
      <Button className="ob-button-filled" isDisabled={!valid} onPress={() => onSelect(date)}>{t("Apply", "Применить")}</Button>
      <Button className="ob-record-desktop" onPress={onCancel}>{t("Cancel", "Отмена")}</Button>
    </div>
  </div>;
}

function downloadExport(blob: Blob, format: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `openbudget.${format}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function RecordNotice({ title, children }: { title: string; children: ReactNode }) {
  return <div className="ob-record-notice"><strong>{title}</strong><p>{children}</p></div>;
}

function categoryPath(category: RecordItem["category"], categories: Map<number, Category>): string {
  const path = [category.name];
  const seen = new Set([category.id]);
  let parent = categories.get(category.id)?.parent_id;
  while (parent && !seen.has(parent)) {
    const next = categories.get(parent);
    if (!next) break;
    path.unshift(next.name);
    seen.add(parent);
    parent = next.parent_id;
  }
  return path.join(" → ");
}

type FilterControl = (typeof journalFilterKeys)[number];
type JournalFilterPanelProps = {
  params: URLSearchParams;
  preferences: Preferences;
  categories: ReturnType<typeof flattenCategories>;
  t: Translate;
  onApply: (values: Record<FilterControl, string>) => void;
  onReset: () => void;
  onClose: () => void;
};

function JournalFilterPanel({ params, preferences: p, categories, t, onApply, onReset, onClose }: JournalFilterPanelProps) {
  const [draft, setDraft] = useState(() => {
    const createdFrom = isoToLocalDateTime(params.get("created_from"), p.date_format, p.timezone);
    const createdTo = isoToLocalDateTime(params.get("created_to"), p.date_format, p.timezone);
    return {
      from: displayDate(params.get("from") ?? "", p.date_format),
      to: displayDate(params.get("to") ?? "", p.date_format),
      createdFromDate: createdFrom.date,
      createdFromTime: createdFrom.time || "00:00",
      createdToDate: createdTo.date,
      createdToTime: createdTo.time || "23:59",
      category: params.get("category") ?? "",
      subtree: params.get("subtree") !== "false",
      currency: params.get("currency") ?? "",
      description: params.get("description") ?? "",
      type: params.get("type") ?? "",
      min: params.get("min") ?? "",
      max: params.get("max") ?? "",
    };
  });
  const [advanced, setAdvanced] = useState(Boolean(draft.createdFromDate || draft.createdToDate));
  const [error, setError] = useState("");
  const set = <K extends keyof typeof draft,>(key: K, value: (typeof draft)[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const apply = () => {
    const from = draft.from ? parseDisplayedDate(draft.from, p.date_format) : "";
    const to = draft.to ? parseDisplayedDate(draft.to, p.date_format) : "";
    if (from === undefined || to === undefined || (from && to && from > to)) {
      setError(t("Enter a valid date range.", "Введите корректный диапазон дат."));
      return;
    }
    const min = draft.min ? normalizeAmountBound(draft.min) : "";
    const max = draft.max ? normalizeAmountBound(draft.max) : "";
    if (min === undefined || max === undefined || (min && max && BigInt(min.replace(".", "")) > BigInt(max.replace(".", "")))) {
      setError(t("Enter a valid amount range.", "Введите корректный диапазон сумм."));
      return;
    }
    const createdFrom = draft.createdFromDate ? localDateTimeToISO(draft.createdFromDate, draft.createdFromTime, p.date_format, p.timezone) : "";
    const createdTo = draft.createdToDate ? localDateTimeToISO(draft.createdToDate, draft.createdToTime, p.date_format, p.timezone) : "";
    if (createdFrom === undefined || createdTo === undefined || (createdFrom && createdTo && createdFrom > createdTo)) {
      setError(t("Enter a valid creation time range.", "Введите корректный диапазон времени создания."));
      return;
    }
    onApply({
      from,
      to,
      min,
      max,
      type: draft.type,
      currency: draft.currency,
      category: draft.category,
      subtree: draft.category && !draft.subtree ? "false" : "",
      description: draft.description,
      created_from: createdFrom,
      created_to: createdTo,
    });
  };
  return <section role="dialog" aria-label={t("Filters", "Фильтры")} className="ob-card ob-journal-panel"
    onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
    <h2>{t("Find transactions", "Найти операции")}</h2>
    <DateInput label={t("Transaction date · from", "Дата операции · с")} format={p.date_format} language={p.language} value={draft.from} onChange={(value) => set("from", value)} />
    <DateInput label={t("Transaction date · to", "Дата операции · по")} format={p.date_format} language={p.language} value={draft.to} onChange={(value) => set("to", value)} />
    <SelectField label={t("Category", "Категория")} value={draft.category} onChange={(event) => set("category", event.target.value)}>
      <option value="">{t("All categories", "Все категории")}</option>
      {categories.map(({ category, depth }) => <option key={category.id} value={category.id}>{"— ".repeat(depth)}{category.name}</option>)}
    </SelectField>
    <div className="ob-record-chips" role="group" aria-label={t("Category scope", "Состав категории")}>
      <RecordChip selected={!draft.subtree} onPress={() => set("subtree", false)}>{t("Category only", "Только категория")}</RecordChip>
      <RecordChip selected={draft.subtree} onPress={() => set("subtree", true)}>{t("Entire branch", "Вся ветка")}</RecordChip>
    </div>
    <div className="ob-record-field-pair" role="group" aria-label={t("Amount range", "Диапазон сумм")}>
      <Field label={t(`Minimum (${currencySymbol(p.main_currency, p.language)})`, `Минимум (${currencySymbol(p.main_currency, p.language)})`)} inputMode="decimal" value={draft.min} onChange={(event) => set("min", event.target.value)} />
      <Field label={t(`Maximum (${currencySymbol(p.main_currency, p.language)})`, `Максимум (${currencySymbol(p.main_currency, p.language)})`)} inputMode="decimal" value={draft.max} onChange={(event) => set("max", event.target.value)} />
    </div>
    <SelectField label={t("Original currency", "Исходная валюта")} value={draft.currency} onChange={(event) => set("currency", event.target.value)}>
      <option value="">{t("All currencies", "Все валюты")}</option>
      {currencies.map((code) => <option key={code} value={code}>{currencyLabel(code, p.language)}</option>)}
    </SelectField>
    <Field label={t("Description contains", "Описание содержит")} value={draft.description} onChange={(event) => set("description", event.target.value)} />
    <div className="ob-record-creation-date">
      <span>{t("Creation date · optional", "Дата создания · необязательно")}</span>
      <Button className="ob-record-expand" aria-expanded={advanced} onPress={() => setAdvanced(!advanced)}>{advanced ? t("Hide creation-time fields", "Скрыть время создания") : t("Any date", "Любая дата")}</Button>
    </div>
    {advanced && <div className="ob-record-advanced">
      <div className="ob-record-time-pair">
        <DateInput label={t("Created from", "Создано с")} format={p.date_format} language={p.language} value={draft.createdFromDate} onChange={(value) => set("createdFromDate", value)} />
        <Field label={t("From time", "Время с")} value={draft.createdFromTime} onChange={(event) => set("createdFromTime", event.target.value)} />
      </div>
      <div className="ob-record-time-pair">
        <DateInput label={t("Created to", "Создано по")} format={p.date_format} language={p.language} value={draft.createdToDate} onChange={(value) => set("createdToDate", value)} />
        <Field label={t("To time", "Время по")} value={draft.createdToTime} onChange={(event) => set("createdToTime", event.target.value)} />
      </div>
    </div>}
    {params.has("type") && <SelectField label={t("Type", "Тип")} value={draft.type} onChange={(event) => set("type", event.target.value)}>
      <option value="">{t("All", "Все")}</option><option value="expense">{t("Expenses", "Расходы")}</option><option value="income">{t("Income", "Доходы")}</option>
    </SelectField>}
    {error && <p className="ob-journal-error" role="alert">{error}</p>}
    <div className="ob-record-actions">
      <Button className="ob-button-filled" onPress={apply}>{t("Apply", "Применить")}</Button>
      <Button onPress={onReset}>{t("Reset", "Сбросить")}</Button>
      <Button className="ob-record-desktop" onPress={onClose}>{t("Cancel", "Отмена")}</Button>
    </div>
  </section>;
}
