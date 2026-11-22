import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { getCategoryTree, getOverview, getServerAddress, listRecords } from "../../api/client";
import type { Account, OverviewQuery, OverviewReport, RecordFilters } from "../../api/client";
import { DateInput, displayDate, parseDisplayedDate } from "../../components/DateInput";
import { Button, Field } from "../../components/ui";
import { formatDateTime } from "../../theme/date";
import { flattenCategories } from "./helpers";
import { currencies, currencyLabel, currencySymbol, displayAmount } from "./money";
import "./overview.css";

type Mode = NonNullable<OverviewQuery["period"]>;
type Interval = NonNullable<OverviewQuery["interval"]>;
type Language = Account["preferences"]["language"];
type CategoryType = "income" | "expense";
type CategoryItem = OverviewReport["expense_categories"]["items"][number];

const intervals = [
  ["day", "Day", "День"],
  ["week", "Week", "Неделя"],
  ["fortnight", "Fortnight", "Две недели"],
  ["month", "Month", "Месяц"],
  ["quarter", "Quarter", "Квартал"],
  ["year", "Year", "Год"],
] as const;
const periodModes = [
  ["month", "Month", "Месяц"],
  ["year", "Year", "Год"],
  ["custom", "Custom", "Свой период"],
  ["all", "All time", "За всё время"],
] as const;
const periodKeys = ["period", "year", "month", "from", "to"];
const recentFilters = { record_type: "all", sort: "occurred_on", direction: "desc", limit: 3 } satisfies RecordFilters;
const chartColors = [1, 2, 3, 4, 5].map((i) => `var(--ob-overview-chart-${i})`);

function currentMonth(timezone: string) {
  const date = new Date();
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "numeric" }).formatToParts(date);
    return { year: Number(parts.find((part) => part.type === "year")?.value), month: Number(parts.find((part) => part.type === "month")?.value) };
  } catch {
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
  }
}

function queryFromParams(params: URLSearchParams, account: Account): OverviewQuery {
  const now = currentMonth(account.preferences.timezone);
  const mode = params.get("period");
  const period: Mode = mode === "year" || mode === "custom" || mode === "all" ? mode : "month";
  const year = Number(params.get("year")) || now.year;
  const month = Number(params.get("month")) || now.month;
  const defaultInterval = period === "month" ? params.get("detail") === "series" ? "week" : "day" : "month";
  const interval = intervals.find(([value]) => value === params.get("interval"))?.[0] ?? defaultInterval;
  return {
    period, interval,
    level: Math.max(1, Math.min(5, Number(params.get("level")) || 1)),
    ...(period === "month" ? { year, month } : period === "year" ? { year } : period === "custom" && params.get("from") && params.get("to") ? { date_from: params.get("from")!, date_to: params.get("to")! } : {}),
    ...(params.get("category") ? { category_id: Number(params.get("category")), subtree: params.get("scope") !== "direct" } : {}),
    ...(params.get("original") ? { currency: params.get("original")! } : {}),
  };
}

function reportLink(report: OverviewReport, type: CategoryType | "all", category?: number, subtree = true, start?: string, end?: string, original?: string, back?: string): string {
  const params = new URLSearchParams();
  if (original) params.set("currency", original);
  if (back) params.set("return", back);
  if (type !== "all") params.set("type", type);
  if (category) {
    params.set("category", String(category));
    if (!subtree) params.set("subtree", "false");
  }
  const from = start && report.date_from ? (start > report.date_from ? start : report.date_from) : start ?? report.date_from;
  const to = end && report.date_to ? (end < report.date_to ? end : report.date_to) : end ?? report.date_to;
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  return `/records?${params}`;
}

function chartAmount(value: string, currency: string, language: Language) {
  return displayAmount(value.replace(/\.0+$/, ""), currency, language);
}

function PeriodPicker({ account, query, onApply, onCancel }: {
  account: Account;
  query: OverviewQuery;
  onApply: (period: OverviewQuery) => void;
  onCancel: () => void;
}) {
  const { language, date_format, timezone } = account.preferences;
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const [mode, setMode] = useState<Mode>(query.period ?? "month");
  const [year, setYear] = useState(() => String(query.year ?? currentMonth(timezone).year));
  const [month, setMonth] = useState(() => String(query.month ?? currentMonth(timezone).month));
  const [from, setFrom] = useState(() => displayDate(query.date_from ?? "", date_format));
  const [to, setTo] = useState(() => displayDate(query.date_to ?? "", date_format));
  const [error, setError] = useState("");
  const monthFormat = new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-US", { month: "long", timeZone: "UTC" });
  const help = {
    month: t("All transactions in the selected calendar month.", "Все операции за выбранный календарный месяц."),
    year: t("All transactions in the selected calendar year.", "Все операции за выбранный календарный год."),
    custom: t("Both boundary dates are included.", "Обе граничные даты включены."),
    all: t("All saved transactions, without date limits. No start or end date is required.", "Все сохранённые операции без ограничения по датам. Начальная и конечная даты не нужны."),
  };
  function apply() {
    const yearNumber = Number(year);
    if ((mode === "month" || mode === "year") && (!Number.isInteger(yearNumber) || yearNumber < 1 || yearNumber > 9999)) {
      setError(t("Enter a valid reporting period.", "Введите корректный период."));
      return;
    }
    if (mode === "custom") {
      const start = parseDisplayedDate(from, date_format), end = parseDisplayedDate(to, date_format);
      if (!start || !end || start > end) {
        setError(t("Enter a valid reporting period.", "Введите корректный период."));
        return;
      }
      onApply({ period: mode, date_from: start, date_to: end });
      return;
    }
    onApply({ period: mode, ...(mode !== "all" ? { year: yearNumber } : {}), ...(mode === "month" ? { month: Number(month) } : {}) });
  }
  return <form className="ob-card ob-overview-card ob-overview-period-card" onSubmit={(event) => { event.preventDefault(); apply(); }}>
    <h2>{t("Report period", "Период отчёта")}</h2>
    <div className="ob-overview-chip-row ob-overview-period-options" role="group" aria-label={t("Period", "Период")}>
      {periodModes.map(([value, en, ru]) => <Button type="button" key={value} className="ob-overview-chip"
        aria-pressed={mode === value} onPress={() => { setMode(value); setError(""); }}>
        {mode === value && <span className="ob-overview-check" aria-hidden="true" />}{t(en, ru)}
      </Button>)}
    </div>
    {mode === "month" && <div className="ob-field-outline">
      <label htmlFor="ob-report-month">{t("Month", "Месяц")}</label>
      <select id="ob-report-month" value={month} onChange={(event) => setMonth(event.target.value)}>
        {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{monthFormat.format(new Date(Date.UTC(2026, index, 1)))}</option>)}
      </select>
    </div>}
    {(mode === "month" || mode === "year") && <Field label={t("Year", "Год")} value={year} inputMode="numeric" onChange={(event) => setYear(event.target.value)} />}
    {mode === "custom" && <>
      <DateInput label={t("Start date", "Дата начала")} format={date_format} language={language} value={from} onChange={setFrom} />
      <DateInput label={t("End date", "Дата окончания")} format={date_format} language={language} value={to} onChange={setTo} />
    </>}
    <p className="ob-overview-caption">{help[mode]}</p>
    {error && <p role="alert" className="ob-overview-error">{error}</p>}
    <div className="ob-overview-chip-row">
      <Button type="submit" className="ob-button-filled">{t("Apply period", "Применить период")}</Button>
      <Button type="button" className="ob-overview-cancel" onPress={onCancel}>{t("Cancel", "Отмена")}</Button>
    </div>
  </form>;
}

function CategoryDistribution({ report, type, language, category, transactionLink, onFollow, onSelect }: {
  report: OverviewReport;
  type: CategoryType;
  language: Language;
  category?: number;
  transactionLink: (item: CategoryItem) => string;
  onFollow: () => void;
  onSelect?: (item: CategoryItem) => void;
}) {
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const { items, total } = type === "income" ? report.income_categories : report.expense_categories;
  const percent = new Intl.NumberFormat(language === "ru" ? "ru-RU" : "en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  let position = 0;
  const gradient = items.flatMap((item, index) => {
    const from = position;
    const gap = items.length > 1 ? Math.min(item.percentage / 3, 0.24) : 0;
    position += item.percentage;
    return [`var(--ob-container) ${from}% ${from + gap}%`, `${chartColors[index % chartColors.length]} ${from + gap}% ${position - gap}%`, `var(--ob-container) ${position - gap}% ${position}%`];
  }).join(", ");
  return <section className="ob-card ob-overview-card">
    <h2>{type === "income" ? t("Income by category", "Доходы по категориям") : t("Expenses by category", "Расходы по категориям")}</h2>
    {items.length ? <div className="ob-overview-distribution">
      <div className="ob-overview-donut" role="img" aria-label={t("Category breakdown", "Разбивка по категориям")}
        style={{ background: `conic-gradient(${gradient})` }}>
        <div className="ob-overview-donut-label"><strong>{chartAmount(total, report.currency, language)}</strong><span>{t("this period", "за период")}</span></div>
      </div>
      <ul className="ob-overview-legend">
        {items.map((item, index) => {
          const label = item.kind === "unassigned" ? t(`${item.category.name} (direct)`, `${item.category.name} (без подкатегории)`) : item.category.name;
          const row = <>
            <i aria-hidden="true" style={{ background: chartColors[index % chartColors.length] }} />
            <span>{label}</span>
            <span>{chartAmount(item.amount, report.currency, language)}</span>
            <span className="ob-overview-percentage">{percent.format(item.percentage)}%</span>
          </>;
          return <li key={`${item.category.id}-${item.kind ?? "all"}`}>
            {onSelect && item.kind !== "unassigned" ? <Button className="ob-overview-legend-row" aria-pressed={category === item.category.id} onPress={() => onSelect(item)}>{row}</Button>
              : <Link className="ob-overview-legend-row" onClick={onFollow} to={transactionLink(item)}>{row}</Link>}
          </li>;
        })}
      </ul>
    </div> : <p className="ob-overview-caption">{t("No transactions in these categories.", "В этих категориях нет операций.")}</p>}
  </section>;
}

function ActivityChart({ report, language, dateFormat }: {
  report: OverviewReport;
  language: Language;
  dateFormat: Account["preferences"]["date_format"];
}) {
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const scale = report.buckets.reduce((max, bucket) => Math.max(max, ...[bucket.income, bucket.expense].map((amount) => amount.split(".")[1]?.length ?? 0)), 0);
  function units(amount: string) {
    const [whole, fraction = ""] = amount.split(".");
    return BigInt(whole + fraction.padEnd(scale, "0"));
  }
  function amount(value: bigint) {
    const digits = value.toString().padStart(scale + 1, "0");
    return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  }
  const values = report.buckets.map((bucket) => [units(bucket.income), units(bucket.expense)] as const);
  const max = values.reduce((highest, [income, expense]) => [highest, income, expense].reduce((left, right) => left > right ? left : right), 0n);
  const targetStep = (max + 3n) / 4n;
  const magnitude = 10n ** BigInt(targetStep.toString().length - 1);
  const step = ([1n, 2n, 3n, 4n, 5n, 10n].find((factor) => factor * magnitude >= targetStep) ?? 10n) * magnitude;
  const peak = step * 4n;
  const series = [["income", t("Income", "Доходы")], ["expense", t("Expenses", "Расходы")]] as const;

  return <section className="ob-card ob-overview-card">
    <h2>{t("Income and expenses", "Доходы и расходы")}</h2>
    {max > 0n ? <>
      <div className="ob-overview-series-legend">{series.map(([key, label]) => <span key={key} className={`ob-overview-${key}-badge`}>{label}</span>)}</div>
      <div className="ob-overview-bars">
        <div className="ob-overview-axis" aria-hidden="true">
          {[4n, 3n, 2n, 1n, 0n].map((i) => <span key={String(i)}>{chartAmount(amount(i * step), report.currency, language)}</span>)}
        </div>
        <div className="ob-overview-plot-scroll">
          <div className="ob-overview-plot">
            {report.buckets.map((bucket, index) => {
              const date = displayDate(bucket.start, dateFormat);
              const description = series.map(([key, label]) => `${label}: ${displayAmount(bucket[key], report.currency, language)}`).join(", ");
              return <div className="ob-overview-bucket" key={bucket.start} role="img" aria-label={`${date}, ${description}`}>
                <div className="ob-overview-columns" aria-hidden="true">
                  {series.map(([key, label], seriesIndex) => <div key={key} className={`ob-overview-${key}-bar`}
                    title={`${label}: ${displayAmount(bucket[key], report.currency, language)}`}
                    style={{ height: `${Number(values[index][seriesIndex] * 10000n / peak) / 100}%` }} />)}
                </div>
                <small aria-hidden="true">{date}</small>
              </div>;
            })}
          </div>
        </div>
      </div>
      <p className="ob-overview-caption">{t("Labels show interval start dates.", "Подписи показывают начало интервала.")}</p>
    </> : <p className="ob-overview-caption">{t("No transactions in this period.", "За этот период операций нет.")}</p>}
  </section>;
}

function RecentTransactions({ account }: { account: Account }) {
  const navigate = useNavigate();
  const { language } = account.preferences;
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const recent = useQuery({ queryKey: ["records", recentFilters], queryFn: () => listRecords(recentFilters) });
  const expenses = useQuery({ queryKey: ["categories", "expense"], queryFn: () => getCategoryTree("expense").then((tree) => tree.items),
    enabled: recent.data?.items.some((record) => record.record_type === "expense") ?? false });
  const incomes = useQuery({ queryKey: ["categories", "income"], queryFn: () => getCategoryTree("income").then((tree) => tree.items),
    enabled: recent.data?.items.some((record) => record.record_type === "income") ?? false });
  const categories = new Map(flattenCategories([...(expenses.data ?? []), ...(incomes.data ?? [])]).map(({ category }) => [category.id, category]));
  function recentPath(categoryID: number) {
    const parts = [];
    let node = categories.get(categoryID);
    while (node && parts.length < 5) {
      parts.unshift(node.name);
      node = node.parent_id === null ? undefined : categories.get(node.parent_id);
    }
    return parts.length > 1 ? parts.join(" → ") : undefined;
  }
  return <section className="ob-card ob-overview-card">
    <h2>{t("Recent transactions", "Последние операции")}</h2>
    {recent.isPending && <p className="ob-overview-caption" role="status">{t("Loading transactions…", "Загрузка операций…")}</p>}
    {recent.isError && <div role="alert">
      <p className="ob-overview-caption">{t("Could not load recent transactions.", "Не удалось загрузить последние операции.")}</p>
      <Button onPress={() => void recent.refetch()}>{t("Retry", "Повторить")}</Button>
    </div>}
    {recent.data && (recent.data.items.length ? <ul className="ob-overview-recent-list">
      {recent.data.items.map((record) => {
        const path = recentPath(record.category.id);
        return <li key={record.id} className="ob-overview-recent-row">
          <span aria-hidden="true" className={`ob-overview-recent-icon ${record.record_type}`} />
          <div>
            <strong>{record.category.name}</strong>
            {path && <p className="ob-overview-caption">{path}</p>}
            {record.description && <p className="ob-overview-caption">{record.description}</p>}
          </div>
          <div className="ob-overview-recent-value">
            <strong className={record.record_type}>{record.record_type === "income" ? "+" : "−"}{displayAmount(record.amount, record.currency, language)}</strong>
            <time className="ob-overview-caption" dateTime={record.created_at}>{formatDateTime(record.created_at, account.preferences).replace(/ (?=\d{2}:\d{2}$)/, " · ")}</time>
          </div>
        </li>;
      })}
    </ul> : <p className="ob-overview-caption">{t("No recent transactions.", "Последних операций пока нет.")}</p>)}
    <Button onPress={() => navigate("/records")}>{t("All transactions", "Все операции")}</Button>
  </section>;
}

export function Overview({ account, notice }: { account: Account; notice?: ReactNode }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { language, date_format, main_currency } = account.preferences;
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const query = queryFromParams(params, account);
  const detail = params.get("detail");
  const picker = params.get("picker");
  const type = params.get("kind") === "income" ? "income" : "expense";
  const breakdown = (report: OverviewReport) => type === "income" ? report.income_categories : report.expense_categories;
  const storageKey = `openbudget.overview-period:${getServerAddress()}:${account.id}`;
  const scrollKey = `openbudget.overview-scroll:${getServerAddress()}:${account.id}`;
  const storedPeriod = localStorage.getItem(storageKey);
  const saveScroll = () => sessionStorage.setItem(scrollKey, String(window.scrollY));

  useEffect(() => {
    if (!params.has("period") && storedPeriod) {
      const saved = new URLSearchParams(storedPeriod), next = new URLSearchParams(params);
      for (const key of periodKeys) {
        const value = saved.get(key);
        if (value) next.set(key, value);
      }
      setParams(next, { replace: true });
    } else if (params.has("period")) {
      const saved = new URLSearchParams();
      for (const key of periodKeys) {
        const value = params.get(key);
        if (value) saved.set(key, value);
      }
      localStorage.setItem(storageKey, saved.toString());
    }
  }, [params, setParams, storageKey, storedPeriod]);

  const report = useQuery({ queryKey: ["overview", query], queryFn: () => getOverview(query), enabled: !(storedPeriod && !params.has("period")) });
  const data = report.data;
  useEffect(() => {
    if (!data || picker) return;
    const saved = sessionStorage.getItem(scrollKey);
    if (saved === null) return;
    const frame = requestAnimationFrame(() => {
      window.scrollTo(0, Number(saved) || 0);
      sessionStorage.removeItem(scrollKey);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, picker, scrollKey]);

  function updateParams(values: Record<string, string | undefined>, replace = false) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace });
  }
  function applyPeriod(period: OverviewQuery) {
    updateParams({ picker: undefined, period: period.period, year: period.year?.toString(), month: period.month?.toString(), from: period.date_from, to: period.date_to }, true);
  }
  const closePicker = () => updateParams({ picker: undefined }, true);
  const clearCategory = () => updateParams({ category: undefined, categoryName: undefined, scope: undefined });
  const leaveReport = () => updateParams({ detail: undefined, category: undefined, categoryName: undefined, scope: undefined, level: undefined, original: undefined });
  const openCategory = (item: CategoryItem) => updateParams({ category: String(item.category.id), categoryName: item.category.name, scope: undefined, level: "1" });
  const selectType = (kind: CategoryType) => updateParams({ kind, category: undefined, categoryName: undefined, scope: undefined });
  const addTransaction = () => navigate("/records?compose=new");
  const back = `/dashboard?${params.toString()}`;
  const currency = data?.currency ?? main_currency;
  const fmt = (value: string) => displayAmount(value, currency, language);

  const monthDate = new Date(0);
  monthDate.setUTCFullYear(query.year ?? 1970, (query.month ?? 1) - 1, 1);
  const caption = query.period === "all" ? t("All time", "За всё время")
    : query.period === "year" ? String(query.year)
    : query.period === "custom" ? `${displayDate(query.date_from ?? "", date_format)} – ${displayDate(query.date_to ?? "", date_format)}`
    : new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(monthDate).replace(/\s*г\.$/, "");

  const periodPicker = picker === "period";
  const intervalPicker = picker === "interval";
  const intervalLabel = intervals.find(([value]) => value === query.interval) ?? intervals[3];
  const title = periodPicker ? t("Select a period", "Выберите период")
    : intervalPicker ? t("Chart interval", "Интервал графика")
    : detail === "categories" ? t("Category breakdown", "По категориям")
    : detail === "series" ? t("Activity over time", "Динамика")
    : t("Overview", "Обзор");
  const categoryName = params.get("categoryName") ?? (data && breakdown(data).items.find((item) => item.category.id === query.category_id)?.category.name);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousTitle = useRef(title);
  useEffect(() => {
    if (previousTitle.current !== title) heading.current?.focus();
    previousTitle.current = title;
  }, [title]);

  return <div className={`ob-overview-page${picker ? " ob-overview-picker" : ""}`}>
    <header className="ob-overview-heading">
      {(detail || picker) && <Button className="ob-overview-back" aria-label={t("Back", "Назад")} onPress={picker ? closePicker : leaveReport}>
        <span className="ob-overview-back-icon" aria-hidden="true" />
      </Button>}
      <div><h1 ref={heading} tabIndex={-1}>{title}</h1><p>{t("Personal budget · everything that matters", "Личный бюджет · всё важное в одном месте")}</p></div>
      {!detail && !picker && <Button className="ob-button-filled ob-overview-desktop-add" onPress={addTransaction}>{t("Add transaction", "Добавить операцию")}</Button>}
    </header>
    {!detail && !picker && notice}
    {periodPicker ? <PeriodPicker account={account} query={query} onApply={applyPeriod} onCancel={closePicker} />
      : intervalPicker ? <section className="ob-card ob-overview-card ob-overview-interval-card">
        <h2>{t("Chart interval", "Интервал графика")}</h2>
        <div className="ob-overview-interval-options" role="group" aria-label={t("Interval", "Интервал")}>
          {intervals.map(([value, en, ru]) => <Button key={value} className="ob-overview-chip" aria-pressed={value === query.interval}
            onPress={() => updateParams({ interval: value, picker: undefined }, true)}>
            {value === query.interval && <span className="ob-overview-check" aria-hidden="true" />}{t(en, ru)}
          </Button>)}
        </div>
      </section> : <>
        <div className="ob-overview-chip-row">
          <Button className="ob-overview-chip selected" onPress={() => updateParams({ picker: "period" })}>{t("Period", "Период")}: {caption} <span aria-hidden="true" className="ob-overview-caret">▾</span></Button>
          <Link className="ob-button ob-overview-chip" to="/settings?currency=change" aria-label={`${t("Totals in", "Итоги в")} ${currencyLabel(currency, language)}`}>
            {t("Totals in", "Итоги в")} {currencySymbol(currency, language)}
          </Link>
        </div>
        {detail === "categories" && <>
          <div className="ob-overview-chip-row compact" role="group" aria-label={t("Type", "Тип")}>
            <Button className="ob-overview-chip" aria-pressed={type === "expense"} onPress={() => selectType("expense")}>
              {type === "expense" && <span className="ob-overview-check" aria-hidden="true" />}{t("Expenses", "Расходы")}
            </Button>
            <Button className="ob-overview-chip" aria-pressed={type === "income"} onPress={() => selectType("income")}>
              {type === "income" && <span className="ob-overview-check" aria-hidden="true" />}{t("Income", "Доходы")}
            </Button>
          </div>
          <div className="ob-overview-chip-row">
            <Button className="ob-overview-chip" onPress={clearCategory}>{t("All categories", "Все категории")}</Button>
            <div className="ob-overview-select-chip selected">
              <span className="ob-overview-check" aria-hidden="true" />
              <select aria-label={t("Category level", "Уровень категории")} value={query.level} onChange={(event) => updateParams({ level: event.target.value })}>
                {[1, 2, 3, 4, 5].map((level) => <option key={level} value={level}>{t(`Level ${level}`, `Уровень ${level}`)}</option>)}
              </select>
            </div>
            {query.category_id && <select className="ob-overview-chip" aria-label={t("Category scope", "Область категории")} value={query.subtree === false ? "direct" : "subtree"}
              onChange={(event) => updateParams({ scope: event.target.value === "direct" ? "direct" : undefined })}>
              <option value="subtree">{t("Whole subtree", "Вся ветка")}</option><option value="direct">{t("Category only", "Только категория")}</option>
            </select>}
            {(query.currency || data?.originals.some((item) => item.currency !== currency)) && <select className="ob-overview-chip" aria-label={t("Original currency filter", "Фильтр исходной валюты")}
              value={query.currency ?? ""} onChange={(event) => updateParams({ original: event.target.value })}>
              <option value="">{t("All currencies", "Все валюты")}</option>
              {currencies.map((code) => <option key={code} value={code}>{currencyLabel(code, language)}</option>)}
            </select>}
          </div>
        </>}
        {detail === "series" && <div className="ob-overview-chip-row">
          <Button className="ob-overview-chip selected" onPress={() => updateParams({ picker: "interval" })}>
            <span className="ob-overview-check" aria-hidden="true" />{t("Interval", "Интервал")}: {t(intervalLabel[1], intervalLabel[2]).toLocaleLowerCase(language)}
          </Button>
        </div>}
        {report.isPending && <p className="ob-overview-caption" role="status">{t("Loading overview…", "Загрузка обзора…")}</p>}
        {report.error && <div className="ob-card ob-overview-card" role="alert">
          <p>{t("Could not load the overview. Try again.", "Не удалось загрузить обзор. Повторите попытку.")}</p>
          <Button onPress={() => void report.refetch()}>{t("Retry", "Повторить")}</Button>
        </div>}
        {data && !detail && <>
          <div className="ob-overview-metrics">
            <div className="ob-card ob-overview-metric ob-overview-income-metric">
              <span>{t("Income", "Доходы")}</span>
              <strong className="ob-overview-on-desktop">{fmt(data.summary.income)}</strong>
              <strong className="ob-overview-on-mobile">{chartAmount(data.summary.income, currency, language)}</strong>
              <small className="ob-overview-on-desktop">{t("In the main currency", "В основной валюте")}</small>
              <small className="ob-overview-on-mobile">{t("This period", "За период")}</small>
            </div>
            <div className="ob-card ob-overview-metric ob-overview-expense-metric">
              <span>{t("Expenses", "Расходы")}</span>
              <strong className="ob-overview-on-desktop">{fmt(data.summary.expense)}</strong>
              <strong className="ob-overview-on-mobile">{chartAmount(data.summary.expense, currency, language)}</strong>
              <small className="ob-overview-on-desktop">{t("In the main currency", "В основной валюте")}</small>
              <small className="ob-overview-on-mobile">{t("This period", "За период")}</small>
            </div>
            <div className={`ob-card ob-overview-metric ob-overview-net-metric ${data.summary.net.startsWith("-") ? "negative" : "positive"}`}>
              <span>{t("Net change", "Изменение за период")}</span><strong>{fmt(data.summary.net)}</strong>
              <small>{t("Income minus expenses", "Доходы минус расходы")}</small>
            </div>
          </div>
          <Button className="ob-button-filled ob-overview-mobile-add" onPress={addTransaction}>{t("Add transaction", "Добавить операцию")}</Button>
          <div className="ob-overview-charts">
            <div className="ob-overview-chart-preview">
              <CategoryDistribution report={data} type="expense" language={language} onFollow={saveScroll}
                transactionLink={(item) => reportLink(data, "expense", item.category.id, item.kind !== "unassigned", undefined, undefined, query.currency, back)} />
              <Button onPress={() => updateParams({ detail: "categories" })}>{t("View details", "Подробнее")}</Button>
            </div>
            <div className="ob-overview-chart-preview">
              <ActivityChart report={data} language={language} dateFormat={date_format} />
              <Button onPress={() => updateParams({ detail: "series" })}>{t("View details", "Подробнее")}</Button>
            </div>
          </div>
          <RecentTransactions account={account} />
          {(Boolean(data.missing_count) || Boolean(data.provisional_count)) && <p className="ob-overview-note" role="status">
            {data.missing_count ? t(`Without a rate: ${data.missing_count}`, `Без курса: ${data.missing_count}`) : ""}
            {data.missing_count && data.provisional_count ? " · " : ""}
            {data.provisional_count ? t(`Provisional rates: ${data.provisional_count}`, `Предварительный курс: ${data.provisional_count}`) : ""}
          </p>}
          {data.originals.some((item) => item.currency !== currency) && <details className="ob-card ob-overview-originals">
            <summary>{t("Original currencies", "Исходные валюты")}</summary>
            {data.originals.map((item) => <p key={item.currency}>{currencyLabel(item.currency, language)} · {t("Income", "Доходы")}: {displayAmount(item.income, item.currency, language)} · {t("Expenses", "Расходы")}: {displayAmount(item.expense, item.currency, language)}</p>)}
          </details>}
        </>}
        {data && detail === "categories" && <>
          <CategoryDistribution report={data} type={type} language={language} category={query.category_id} onSelect={openCategory} onFollow={saveScroll}
            transactionLink={(item) => reportLink(data, type, item.category.id, false, undefined, undefined, query.currency, back)} />
          <section className="ob-card ob-overview-card">
            <h2>{categoryName ? t(`${categoryName} category details`, `Категория «${categoryName}»`) : t("Category details", "Сведения о категории")}</h2>
            <strong className="ob-overview-category-total">{fmt(breakdown(data).total)}</strong>
            {query.category_id && <p className="ob-overview-caption">{query.subtree === false ? t("Only transactions in this category.", "Только операции в этой категории.") : t("Includes subcategories.", "Включая подкатегории.")}</p>}
            <Link className="ob-button ob-button-filled ob-link-button" onClick={saveScroll}
              to={reportLink(data, type, query.category_id, query.subtree !== false, undefined, undefined, query.currency, back)}>{t("View transactions", "Показать операции")}</Link>
          </section>
        </>}
        {data && detail === "series" && <>
          <ActivityChart report={data} language={language} dateFormat={date_format} />
          <section className="ob-card ob-overview-card">
            <h2>{t("Values by period", "Значения по периодам")}</h2>
            <table className="ob-overview-period-values">
              <thead className="ob-overview-visually-hidden"><tr><th>{t("Period", "Период")}</th><th>{t("Income and expenses", "Доходы и расходы")}</th></tr></thead>
              <tbody>{data.buckets.map((bucket) => <tr key={bucket.start}>
                <td><Link onClick={saveScroll} to={reportLink(data, "all", query.category_id, query.subtree !== false, bucket.start, bucket.end, query.currency, back)}>
                  {displayDate(bucket.start, date_format)} – {displayDate(bucket.end, date_format)}
                </Link></td>
                <td><div className="ob-overview-value-pair">
                  <span className="income"><span className="ob-overview-visually-hidden">{t("Income", "Доходы")}: </span>{chartAmount(bucket.income, currency, language)}</span>
                  <span className="expense"><span className="ob-overview-visually-hidden">{t("Expenses", "Расходы")}: </span>{chartAmount(bucket.expense, currency, language)}</span>
                </div></td>
              </tr>)}</tbody>
            </table>
            <Link className="ob-button ob-link-button" onClick={saveScroll}
              to={reportLink(data, "all", query.category_id, query.subtree !== false, undefined, undefined, query.currency, back)}>{t("Transactions in this period", "Операции за этот период")}</Link>
          </section>
        </>}
      </>}
  </div>;
}
