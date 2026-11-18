import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createImport, configureImport, finishImport, getCategoryTree, getImport, getImportByKey, getServerAddress, importUploadKey, ImportUploadError } from "../../api/client";
import type { Account, ImportConfig, ImportJob, RecordType } from "../../api/client";
import { DiscardDialog, DraftGuard } from "../../components/DraftGuard";
import { Button, Field, PageHeading, SelectField } from "../../components/ui";
import { NavigationIcon } from "../../components/NavigationIcon";
import { currencies, currencyLabel, displayAmount } from "./money";
import { displayDate } from "../../components/DateInput";
import { flattenCategories } from "./helpers";

function readablePath(value: string): string { try { const parts: unknown = JSON.parse(value); if (Array.isArray(parts) && parts.every((part) => typeof part === "string")) return parts.join(" › "); } catch { /* Preserve the source text. */ } return value; }
const fields = ["occurred_on", "record_type", "category_path", "amount", "currency", "description", "source", "source_account", "source_id", "conversion"] as const;
const fieldLabels = {
  record_type: ["Type", "Тип"], category_path: ["Category path", "Путь категории"], amount: ["Amount", "Сумма"],
  currency: ["Currency", "Валюта"], occurred_on: ["Date", "Дата"], description: ["Description", "Описание"],
  source: ["Source", "Источник"], source_account: ["Source account", "Аккаунт источника"],
  source_id: ["Source ID", "ID источника"], conversion: ["Conversion metadata", "Данные пересчёта"],
} as const;
type Step = "columns" | "mappings" | "duplicates" | "review" | "confirm";
const required = new Set(["record_type", "category_path", "amount", "currency", "occurred_on"]);
const blankConfig = (): ImportConfig => ({ columns: {}, currencies: {}, categories: [], decisions: {}, manual_rates: {} });
export function ImportWorkflow({ account, onClose }: { account: Account; onClose: () => void }) {
  const p = account.preferences; const t = (en: string, ru: string) => p.language === "ru" ? ru : en; const queryClient = useQueryClient(); const storage = `openbudget.import:${getServerAddress()}:${account.id}`;
  const [confirmExit, setConfirmExit] = useState(false);
  const [id, setID] = useState(() => localStorage.getItem(`${storage}:job`) ?? ""); const [uploadKey, setUploadKey] = useState(() => localStorage.getItem(`${storage}:upload`) ?? ""); const [file, setFile] = useState<File>(); const [format, setFormat] = useState<"csv" | "tsv" | "xlsx">("csv"); const [sheet, setSheet] = useState(""); const [sheets, setSheets] = useState<string[]>([]); const [config, setConfig] = useState<ImportConfig>(blankConfig); const loadedJob = useRef(""); const reviewedRows = useRef<ImportJob["rows"]>([]); const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>();
  const query = useQuery({ queryKey: ["import", id], queryFn: () => getImport(id), enabled: Boolean(id), retry: false });
  const expenses = useQuery({ queryKey: ["categories", "expense"], queryFn: () => getCategoryTree("expense").then((tree) => tree.items) }); const income = useQuery({ queryKey: ["categories", "income"], queryFn: () => getCategoryTree("income").then((tree) => tree.items) });
  useEffect(() => { if (query.data && loadedJob.current !== query.data.id) { setConfig(query.data.configuration ?? blankConfig()); if (query.data.status === "draft" && query.data.rows.length) reviewedRows.current = query.data.rows; loadedJob.current = query.data.id; } }, [query.data]);
  const setJob = (job: ImportJob) => { if (job.status === "draft" && job.rows.length) reviewedRows.current = job.rows; loadedJob.current = job.id; setID(job.id); localStorage.setItem(`${storage}:job`, job.id); queryClient.setQueryData(["import", job.id], job); setConfig(job.configuration ?? blankConfig()); setError(""); };
  const upload = useMutation({ mutationFn: async () => { if (!file) throw new Error(t("Choose a file.", "Выберите файл.")); const key = await importUploadKey(account, file, format, sheet || undefined); setUploadKey(key); localStorage.setItem(`${storage}:upload`, key); return createImport(account, file, format, key, sheet || undefined); }, onSuccess: setJob, onError: (e) => { if (e instanceof ImportUploadError && e.sheets.length) setSheets(e.sheets); setError(e.message); } });
  const recover = useMutation({ mutationFn: () => getImportByKey(account, uploadKey), onSuccess: setJob, onError: (e) => setError(e.message) });
  const configure = useMutation({
    mutationFn: (job: ImportJob) => configureImport(account, job, config),
    onSuccess: (job) => { setJob(job); setStep(undefined); },
    onError: (e) => setError(e.message),
  });
  const finish = useMutation({
    mutationFn: ({ job, action }: { job: ImportJob; action: "commit" | "cancel" }) =>
      finishImport(account, job, action, action === "commit" && job.invalid_count > 0),
    onSuccess: async (job) => {
      setJob(job);
      if (job.status === "committed") await Promise.all(["records", "categories", "categoryTree", "overview", "breakdown", "series"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
    onError: (e) => setError(e.message),
  });
  const job = query.data; const busy = upload.isPending || recover.isPending || configure.isPending || finish.isPending;
  const previewConfig = job?.configuration; const pendingConfig = JSON.stringify(config) !== JSON.stringify(previewConfig ?? blankConfig());
  const getValue = (row: { values: string[] }, field: string) => { const index = job?.table.columns.indexOf(config.columns[field]) ?? -1; return index >= 0 ? row.values[index] ?? "" : ""; };
  const sourceCurrencies = useMemo(() => [...new Set((job?.table.rows ?? []).map((row) => getValue(row, "currency")).filter(Boolean))], [job, config.columns]);
  const sourceCategories = useMemo(() => { const unique = new Map<string, { type: RecordType; path: string }>(); for (const row of job?.table.rows ?? []) { const type = getValue(row, "record_type"); const path = getValue(row, "category_path"); if ((type === "income" || type === "expense") && path) unique.set(`${type}:${path}`, { type, path }); } return [...unique.values()]; }, [job, config.columns]);
  const setCategory = (type: RecordType, path: string, value: string) => { const other = config.categories.filter((item) => item.record_type !== type || item.source_path !== path); if (value === "create") { let parsed: string[] = [""]; try { const value: unknown = JSON.parse(path); if (Array.isArray(value) && value.every((part) => typeof part === "string")) parsed = value; } catch { /* Ask for explicit hierarchy levels; separators are never inferred. */ } other.push({ record_type: type, source_path: path, target_id: null, create_path: parsed }); } else if (value) other.push({ record_type: type, source_path: path, target_id: Number(value), create_path: [] }); setConfig({ ...config, categories: other }); };
  const downloadReport = () => {
    if (!job) return;
    const cell = (value: string) => { const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value; return `"${safe.replaceAll('"', '""')}"`; };
    const lines = [["row", "status", "message"], ...(job.rows.length ? job.rows : reviewedRows.current).map((row) => [String(row.number), row.status, row.message ?? ""])].map((line) => line.map(cell).join(","));
    const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" })); const link = document.createElement("a"); link.href = url; link.download = "openbudget-import-validation.csv"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const startOver = () => {
    localStorage.removeItem(`${storage}:job`);
    localStorage.removeItem(`${storage}:upload`);
    setID("");
    setUploadKey("");
    setFile(undefined);
    setSheet("");
    setSheets([]);
    setStep(undefined);
    setConfig(blankConfig());
    setError("");
    loadedJob.current = "";
    reviewedRows.current = [];
  };
  const dirty = Boolean((!id && file) || (job?.status === "draft" && pendingConfig));
  const close = () => {
    if (busy) return;
    if (dirty) setConfirmExit(true);
    else onClose();
  };
  const candidates = job?.rows.filter((row) => row.status === "candidate") ?? [];
  const invalid = job?.rows.filter((row) => row.status === "invalid") ?? [];
  const chosenSkips = candidates.filter((row) => previewConfig?.decisions[String(row.number)] === "skip").length;
  const unresolved = candidates.some((row) => !previewConfig?.decisions[String(row.number)]);
  const duplicatesSkipped = (job?.known_count ?? 0) + chosenSkips;
  const validRows = (job?.valid_count ?? 0) + (job?.known_count ?? 0);
  const ready = Math.max(0, (job?.valid_count ?? 0) - chosenSkips);
  const canCommit = Boolean(job?.configuration) && !busy && !pendingConfig && !job?.stale && !unresolved;
  const currentStep = step ?? (job?.configuration ? "review" : "columns");
  const committing = finish.isPending && finish.variables?.action === "commit";
  const reviewTitle = candidates.length && !unresolved
    ? chosenSkips === candidates.length ? t("Import review · skip duplicate", "Проверка импорта · пропустить дубликат")
      : !chosenSkips ? t("Import review · add as new", "Проверка импорта · добавить как новую")
      : t("Import review", "Проверка импорта")
    : t("Import review", "Проверка импорта");
  const transactionNoun = ready === 1 ? "transaction" : "transactions";
  const title = !id ? t("Import · choose a file", "Импорт · выберите файл")
    : committing ? t("Importing transactions", "Импорт операций")
    : job?.status === "committed" ? t("Import complete", "Импорт завершён")
    : job?.status === "cancelled" ? t("Import cancelled", "Импорт отменён")
    : !job ? t("Import transactions", "Импорт операций")
    : {
        columns: t("Import · columns", "Импорт · столбцы"),
        mappings: t("Confirm category and currency mappings", "Подтвердите сопоставление категорий и валют"),
        duplicates: t("Review possible duplicates", "Проверьте возможные дубликаты"),
        review: reviewTitle,
        confirm: t("Confirm partial import", "Подтвердите частичный импорт"),
      }[currentStep];
  const cardTitle = !id ? t("1. Choose a file", "1. Выберите файл")
    : job?.status === "draft" && !committing && currentStep === "columns" ? t("1. File and columns", "1. Файл и столбцы") : title;
  const goBack = () => {
    if (job?.status === "draft" && currentStep === "mappings") setStep("columns");
    else if (job?.status === "draft" && (currentStep === "duplicates" || currentStep === "confirm")) setStep("review");
    else close();
  };
  function columnField(field: (typeof fields)[number]) {
    const [en, ru] = fieldLabels[field];
    const label = t(en, ru);
    return <SelectField key={field} label={required.has(field) ? `${label} *` : label}
      value={config.columns[field] ?? ""}
      onChange={(event) => setConfig({ ...config, columns: { ...config.columns, [field]: event.target.value } })}>
      <option value="">{t("Not mapped", "Не сопоставлено")}</option>
      {job?.table.columns.map((column) => <option key={column}>{column}</option>)}
    </SelectField>;
  }
  function fileSelected(next?: File) {
    setFile(next);
    setSheets([]);
    setSheet("");
    setError("");
    const extension = next?.name.toLowerCase().split(".").pop();
    if (extension === "csv" || extension === "tsv" || extension === "xlsx") setFormat(extension);
  }
  function describeRow(row: ImportJob["rows"][number]) {
    const amount = row.amount && row.currency && currencies.includes(row.currency) && /^\d+(?:\.\d+)?$/.test(row.amount)
      ? displayAmount(row.amount, row.currency, p.language) : row.amount;
    return [row.occurred_on && displayDate(row.occurred_on, p.date_format), row.category_path && readablePath(row.category_path), amount].filter(Boolean).join(" · ");
  }
  function updatePath(type: RecordType, path: string, createPath: string[]) {
    setConfig({ ...config, categories: config.categories.map((entry) =>
      entry.record_type === type && entry.source_path === path ? { ...entry, create_path: createPath } : entry) });
  }
  return <div className="ob-import-flow">
    {confirmExit && <DiscardDialog language={p.language} pending={busy} onDiscard={() => { setConfirmExit(false); onClose(); }} onKeep={() => setConfirmExit(false)} />}
    <DraftGuard dirty={dirty} pending={busy} language={p.language} />
    <PageHeading title={title} mobileTitle={!id ? t("Choose file", "Выберите файл") : undefined}
      language={p.language} back={<Button className="ob-button-icon ob-mobile-back" aria-label={t("Go back", "Назад")} isDisabled={busy} onPress={goBack}><NavigationIcon name="back" /></Button>} />
    <section className={`ob-card ob-settings-card ob-import${!id || (currentStep === "columns" && job?.status === "draft" && !committing) ? "" : " ob-import-narrow"}`}>
      <h2>{cardTitle}</h2>
      <fieldset className="ob-record-fields" disabled={busy}>
        <input hidden ref={fileInput} type="file" aria-label={t("File", "Файл")} accept=".csv,.tsv,.xlsx" onChange={(event) => {
          const replacement = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!replacement) return;
          if (job?.status === "draft") {
            finish.mutate({ job, action: "cancel" }, { onSuccess: () => { startOver(); fileSelected(replacement); } });
          } else {
            fileSelected(replacement);
          }
        }} />
        {!id && <>
          <p>{t("Import transactions from CSV, TSV, or Excel (.xlsx).", "Импортируйте операции из CSV, TSV или Excel (.xlsx).")}</p>
          <p>{t("Select a file, then match its columns and review the data before importing.", "Выберите файл, сопоставьте столбцы и проверьте данные перед импортом.")}</p>
          <Button className={file ? "ob-button-tonal" : "ob-button-filled"} onPress={() => fileInput.current?.click()}>{t("Choose file", "Выбрать файл")}</Button>
          {file && <>
            <p className="ob-import-filename">{file.name}</p>
            <SelectField label={t("Format", "Формат")} value={format} onChange={(event) => setFormat(event.target.value as typeof format)}>
              <option value="csv">CSV</option><option value="tsv">TSV</option><option value="xlsx">Excel (.xlsx)</option>
            </SelectField>
            {sheets.length > 0 && <SelectField label={t("Worksheet", "Лист")} value={sheet} onChange={(event) => setSheet(event.target.value)}>
              <option value="">{t("Choose a worksheet", "Выберите лист")}</option>
              {sheets.map((name) => <option key={name}>{name}</option>)}
            </SelectField>}
            <Button className="ob-button-filled" isDisabled={busy || (sheets.length > 0 && !sheet)} onPress={() => upload.mutate()}>{upload.isPending ? t("Uploading…", "Загрузка…") : t("Continue", "Продолжить")}</Button>
          </>}
          {uploadKey && <Button isDisabled={busy} onPress={() => recover.mutate()}>{t("Check upload status", "Проверить состояние загрузки")}</Button>}
          <Button isDisabled={busy} onPress={close}>{t("Cancel", "Отмена")}</Button>
        </>}
        {query.isPending && id && <p role="status">{t("Loading import…", "Загрузка импорта…")}</p>}
        {query.error && <p role="alert">{query.error.message}<Button onPress={() => void query.refetch()}>{t("Retry", "Повторить")}</Button></p>}
        {committing && <p role="status">{t("Importing transactions…", "Импорт операций…")}</p>}
        {job?.status === "draft" && !committing && currentStep === "columns" && <>
          <div className="ob-info-panel">
            <strong>{file ? `${t("File", "Файл")}: ${file.name}` : job.source_format.toUpperCase()}</strong>
            <small>{job.source_format.toUpperCase()} · {t(`${job.table.rows.length} rows`, `Строк: ${job.table.rows.length}`)}</small>
          </div>
          <span className="ob-import-column-label">{t("Source column → OpenBudget field", "Столбец файла → поле OpenBudget")}</span>
          {fields.slice(0, 6).map(columnField)}
          <details>
            <summary>{t("Optional columns and source preview", "Дополнительные столбцы и просмотр файла")}</summary>
            <div className="ob-import-extra">
              {fields.slice(6).map(columnField)}
              <div className="ob-import-table">
                <table>
                  <thead><tr>{job.table.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
                  <tbody>{job.table.rows.slice(0, 20).map((row) => <tr key={row.number}>{row.values.map((value, index) => <td key={index}>{value}</td>)}</tr>)}</tbody>
                </table>
              </div>
            </div>
          </details>
          <Button className="ob-button-filled ob-button-fit" isDisabled={[...required].some((field) => !config.columns[field])} onPress={() => setStep("mappings")}>{t("Validate data", "Проверить данные")}</Button>
          <Button onPress={() => finish.mutate({ job, action: "cancel" })}>{t("Cancel import", "Отменить импорт")}</Button>
        </>}
        {job?.status === "draft" && !committing && currentStep === "mappings" && <>
          <p>{t("Matching uses the complete category path and transaction type. Choose a mapping for each value.", "Сопоставление учитывает полный путь категории и тип операции. Выберите соответствие для каждого значения.")}</p>
          {sourceCategories.map(({ type, path }) => {
            const selected = config.categories.find((item) => item.record_type === type && item.source_path === path);
            const categories = flattenCategories(type === "income" ? income.data ?? [] : expenses.data ?? []);
            return <div key={`${type}:${path}`} className="ob-import-extra">
              <SelectField label={`${type === "income" ? t("Income", "Доход") : t("Expense", "Расход")} · ${readablePath(path)}`}
                value={selected?.target_id ? String(selected.target_id) : selected ? "create" : ""}
                onChange={(event) => setCategory(type, path, event.target.value)}>
                <option value="">{t("Choose category", "Выберите категорию")}</option>
                {categories.map(({ category, depth }) => <option key={category.id} value={category.id}>{"— ".repeat(depth)}{category.name}</option>)}
                <option value="create">{t("Create the full path", "Создать весь путь")}</option>
              </SelectField>
              {selected && selected.target_id === null && <div className="ob-import-path">
                {selected.create_path.map((part, index) => <div key={index} className="ob-import-path-level">
                  <Field label={`${t("Level", "Уровень")} ${index + 1}`} value={part}
                    onChange={(event) => updatePath(type, path, selected.create_path.map((name, i) => i === index ? event.target.value : name))} />
                  <Button isDisabled={selected.create_path.length <= 1} onPress={() => updatePath(type, path, selected.create_path.filter((_, i) => i !== index))}>{t("Remove level", "Убрать уровень")}</Button>
                </div>)}
                <Button isDisabled={selected.create_path.length >= 5} onPress={() => updatePath(type, path, [...selected.create_path, ""])}>{t("Add level", "Добавить уровень")}</Button>
              </div>}
            </div>;
          })}
          {sourceCurrencies.map((source) => <SelectField key={source} label={source} value={config.currencies[source] ?? ""}
            onChange={(event) => setConfig({ ...config, currencies: { ...config.currencies, [source]: event.target.value } })}>
            <option value="">{t("Choose currency", "Выберите валюту")}</option>
            {currencies.map((code) => <option key={code} value={code}>{currencyLabel(code, p.language)}</option>)}
          </SelectField>)}
          <p>{t("These mappings are applied only when you confirm them.", "Соответствия применяются только после подтверждения.")}</p>
          <Button className="ob-button-filled" onPress={() => configure.mutate(job)}>{t("Confirm these mappings", "Подтвердить соответствия")}</Button>
          <Button className="ob-import-center" onPress={() => setStep("columns")}>{t("Back to columns", "К столбцам")}</Button>
        </>}
        {job?.status === "draft" && !committing && currentStep === "duplicates" && <>
          <p>{t(`${job.table.rows.length} file rows · ${job.known_count} already imported · ${candidates.length} possible matches`, `Строк в файле: ${job.table.rows.length} · уже импортировано: ${job.known_count} · возможных совпадений: ${candidates.length}`)}</p>
          {job.known_count > 0 && <p>{t("Rows with a known source ID are skipped.", "Строки с известным ID источника пропускаются.")}</p>}
          {candidates.map((row) => <section className="ob-import-row" key={row.number}>
            <h3>{t(`From file · row ${row.number}`, `Из файла · строка ${row.number}`)}</h3>
            <p>{describeRow(row)}</p>
            {row.description && <p>{row.description}</p>}
            <p>{t("These values match a saved transaction or an earlier row in the file. Decide whether this is a separate transaction.", "Значения совпадают с сохранённой операцией или предыдущей строкой файла. Укажите, отдельная ли это операция.")}</p>
            <div className="ob-segmented" role="group" aria-label={t(`Decision for row ${row.number}`, `Решение для строки ${row.number}`)}>
              {([["skip", t("Skip this row", "Пропустить строку")], ["add", t("Add as a new transaction", "Добавить как новую операцию")]] as const).map(([value, label]) =>
                <Button key={value} aria-pressed={config.decisions[String(row.number)] === value}
                  onPress={() => setConfig({ ...config, decisions: { ...config.decisions, [String(row.number)]: value } })}>{label}</Button>)}
            </div>
          </section>)}
          <Button className="ob-button-filled" isDisabled={candidates.some((row) => !config.decisions[String(row.number)])} onPress={() => configure.mutate(job)}>{t("Confirm duplicate choices", "Подтвердить решения о дубликатах")}</Button>
          <Button className="ob-import-center" onPress={() => setStep("review")}>{t("Back to review", "К проверке")}</Button>
        </>}
        {job?.status === "draft" && !committing && currentStep === "review" && <>
          <p>{t(`${job.table.rows.length} rows checked · ${validRows} valid · ${job.invalid_count} invalid`, `Проверено строк: ${job.table.rows.length} · допустимых: ${validRows} · ошибочных: ${job.invalid_count}`)}</p>
          {!unresolved && <p className="ob-import-positive">{t(`${ready} new ${transactionNoun} ready to import`, `Новых операций готово к импорту: ${ready}`)}</p>}
          {duplicatesSkipped > 0 && <p>{t(`${duplicatesSkipped} duplicate rows will be skipped`, `Строк-дубликатов будет пропущено: ${duplicatesSkipped}`)}</p>}
          {job.stale && <p role="alert">{t("History or settings changed. Update the preview before importing.", "История или настройки изменились. Обновите предварительный просмотр.")}</p>}
          {job.invalid_count > 0 && <>
            <p className="ob-error">{t("Invalid rows still require correction. Partial import is optional and requires confirmation.", "Строки с ошибками требуют исправления. Частичный импорт требует подтверждения.")}</p>
            <div className="ob-import-errors">
              <strong>{t(`Errors in ${job.invalid_count} rows`, `Строк с ошибками: ${job.invalid_count}`)}</strong>
              {invalid.slice(0, 5).map((row) => <small key={row.number}>{t("Row", "Строка")} {row.number} · {row.message}</small>)}
            </div>
            {invalid.filter((row) => row.message === "Resolve the exchange rate for this row.").map((row) =>
              <Field key={row.number} label={t(`Manual exchange rate · row ${row.number}`, `Курс вручную · строка ${row.number}`)}
                value={config.manual_rates[String(row.number)] ?? ""} onChange={(event) => setConfig({ ...config, manual_rates: { ...config.manual_rates, [String(row.number)]: event.target.value.replace(",", ".") } })} />)}
          </>}
          <Button onPress={downloadReport}>{t("Download validation report", "Скачать отчёт о проверке")}</Button>
          {(pendingConfig || job.stale) && <Button onPress={() => configure.mutate(job)}>{t("Update preview", "Обновить предварительный просмотр")}</Button>}
          {candidates.length > 0 && <Button className="ob-button-tonal" onPress={() => setStep("duplicates")}>{t("Review duplicate choices", "Проверить решения о дубликатах")}</Button>}
          {job.invalid_count > 0 ? <>
            <Button className="ob-button-filled" onPress={() => fileInput.current?.click()}>{t("Choose a corrected file", "Выбрать исправленный файл")}</Button>
            <Button className="ob-import-center" isDisabled={!canCommit} onPress={() => setStep("confirm")}>{t("Import only correct rows…", "Импортировать только корректные строки…")}</Button>
          </> : <Button className="ob-button-filled" isDisabled={!canCommit} onPress={() => finish.mutate({ job, action: "commit" })}>{t("Import transactions", "Импортировать операции")}</Button>}
          <Button className="ob-import-center" onPress={() => setStep("mappings")}>{t("Back to mappings", "К сопоставлению")}</Button>
        </>}
        {job?.status === "draft" && !committing && currentStep === "confirm" && <>
          <h3>{t(`Import ${ready} ${transactionNoun}?`, `Импортировать операции (${ready})?`)}</h3>
          <p>{t(`Skip ${duplicatesSkipped + job.invalid_count} rows: ${duplicatesSkipped} duplicates and ${job.invalid_count} invalid rows.`, `Будет пропущено строк: ${duplicatesSkipped + job.invalid_count}, из них дубликатов: ${duplicatesSkipped}, с ошибками: ${job.invalid_count}.`)}</p>
          <p>{t("You can download the validation report and correct skipped rows later.", "Можно скачать отчёт о проверке и исправить пропущенные строки позже.")}</p>
          <Button className="ob-button-filled" isDisabled={!canCommit} onPress={() => finish.mutate({ job, action: "commit" })}>{t(`Import ${ready} ${transactionNoun}`, `Импортировать операции (${ready})`)}</Button>
          <Button className="ob-import-center" onPress={() => setStep("review")}>{t("Return to correction", "Вернуться к исправлению")}</Button>
          <Button className="ob-import-center" onPress={close}>{t("Cancel", "Отмена")}</Button>
        </>}
        {job && job.status !== "draft" && <>
          {job.result && <>
            <p className="ob-import-positive" role="status">{t(`${job.result.added} ${job.result.added === 1 ? "transaction" : "transactions"} added`, `Добавлено операций: ${job.result.added}`)}</p>
            <p>{t(`${job.result.skipped} duplicate rows skipped · ${job.result.rejected} invalid rows skipped`, `Пропущено дубликатов: ${job.result.skipped} · строк с ошибками: ${job.result.rejected}`)}</p>
          </>}
          <Button className="ob-button-filled" onPress={close}>{t("View transactions", "Посмотреть операции")}</Button>
          <Button className="ob-import-center" onPress={downloadReport}>{t("Download validation report", "Скачать отчёт о проверке")}</Button>
          <Button className="ob-import-center" onPress={startOver}>{t("Start another import", "Начать новый импорт")}</Button>
        </>}
        {error && <p role="alert" className="ob-error">{p.language === "ru" ? "Не удалось выполнить действие. Проверьте данные и повторите попытку." : error}
          {id && <Button onPress={() => void query.refetch()}>{t("Check status", "Проверить состояние")}</Button>}
        </p>}
      </fieldset>
    </section>
  </div>;
}
