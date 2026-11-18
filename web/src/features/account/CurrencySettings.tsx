import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { APIError, changeCurrencyJob, createCurrencyJob, currencyJobCreateKey, getAccount, getCurrencyJob, getCurrencyJobByKey, getServerAddress, resolveCurrencyJobRow } from "../../api/client";
import type { Account, CurrencyJob } from "../../api/client";
import { getDesktopBridge } from "../../api/desktop";
import { displayDate } from "../../components/DateInput";
import { DraftGuard } from "../../components/DraftGuard";
import { Button, Field, PageHeading, SelectField } from "../../components/ui";
import { currencies, currencyLabel, currencySymbol, displayAmount, localizeDecimal, rateSourceLabel } from "../budget/money";
import "./currency-settings.css";

type CurrencyRow = CurrencyJob["rows"][number];
type ReviewStep = "summary" | "rates" | "record";
type Operation = "prepare" | "refresh" | "resolve" | "apply" | "cancel" | "check" | "sync";
type ChangeAction = "refresh" | "apply" | "cancel";
type Issue = { operation: Operation; message: string; uncertain: boolean };

function isAwaitingApproval(row: CurrencyRow) {
  return row.proposal !== null && row.manual_approval_required && !row.approved;
}

export function CurrencySettings({ account, onAccountChange }: { account: Account; onAccountChange: (account: Account) => void }) {
  const { language, main_currency, date_format } = account.preferences;
  const t = (en: string, ru: string) => language === "ru" ? ru : en;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const storage = `openbudget.currency-job:${getServerAddress()}:${account.id}`;
  const [jobID, setJobID] = useState(() => localStorage.getItem(storage) ?? "");
  const [target, setTarget] = useState(() => localStorage.getItem(`${storage}:target`) ?? main_currency);
  const [draftRates, setDraftRates] = useState<Record<number, string>>({});
  const [step, setStep] = useState<ReviewStep>("summary");
  const [recordID, setRecordID] = useState<number>();
  const [issue, setIssue] = useState<Issue>();
  const syncedJob = useRef("");
  const query = useQuery({ queryKey: ["currencyJob", jobID], queryFn: () => getCurrencyJob(jobID), enabled: Boolean(jobID), retry: false });
  const job = query.data;

  function setJob(value: CurrencyJob) {
    setJobID(value.id);
    localStorage.setItem(storage, value.id);
    queryClient.setQueryData(["currencyJob", value.id], value);
    setIssue(undefined);
  }

  function fail(operation: Operation, error: Error) {
    const uncertain = !(error instanceof APIError) || error.status === 408 || error.status >= 500;
    setIssue({ operation, message: error.message, uncertain });
  }

  const sync = useMutation({
    mutationFn: async () => {
      const next = await getAccount();
      onAccountChange(next);
      await Promise.all(["overview", "records", "breakdown", "series"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
    onSuccess: () => setIssue(undefined),
    onError: (error) => fail("sync", error),
  });
  useEffect(() => {
    if (job?.status !== "applied" || syncedJob.current === job.id) return;
    syncedJob.current = job.id;
    sync.mutate();
  }, [job?.id, job?.status, sync.mutate]);

  const recover = useMutation({
    mutationFn: async () => {
      if (!jobID) return getCurrencyJobByKey(account, currencyJobCreateKey(account, target));
      const refreshed = await query.refetch({ throwOnError: true });
      if (!refreshed.data) throw new Error(t("Could not check the currency change.", "Не удалось проверить состояние смены валюты."));
      return refreshed.data;
    },
    onSuccess: setJob,
    onError: (error) => {
      if (!jobID && error instanceof APIError && error.status === 404) {
        setIssue({ operation: "prepare", message: error.message, uncertain: false });
        return;
      }
      setIssue({ operation: "check", message: error.message, uncertain: true });
    },
  });
  const create = useMutation({
    mutationFn: () => createCurrencyJob(account, target),
    onMutate: () => setIssue(undefined),
    onSuccess: setJob,
    onError: (error) => fail("prepare", error),
  });
  const change = useMutation({
    mutationFn: ({ value, action, allowMissing }: { value: CurrencyJob; action: ChangeAction; allowMissing?: boolean }) => changeCurrencyJob(account, value, action, allowMissing),
    onMutate: () => setIssue(undefined),
    onSuccess: setJob,
    onError: (error, { action }) => fail(action, error),
  });
  const resolve = useMutation({
    mutationFn: ({ value, row, body }: { value: CurrencyJob; row: CurrencyRow; body: { manual_rate?: string; approved?: boolean } }) =>
      resolveCurrencyJobRow(account, value, row.record_id, body),
    onMutate: () => setIssue(undefined),
    onSuccess: (next, { row }) => {
      setJob(next);
      setDraftRates((current) => {
        const updated = { ...current };
        delete updated[row.record_id];
        return updated;
      });
      const matching = next.rows.find((item) => item.record_id === row.record_id && (!item.proposal || isAwaitingApproval(item)));
      const following = matching ?? next.rows.find(isAwaitingApproval) ?? next.rows.find((item) => !item.proposal);
      if (next.missing_count === 0 && next.approval_count === 0) setStep("summary");
      else if (following) setRecordID(following.record_id);
      else setStep("rates");
    },
    onError: (error) => fail("resolve", error),
  });

  const pending = create.isPending || recover.isPending || change.isPending || resolve.isPending || sync.isPending;
  const row = job?.rows.find((item) => item.record_id === recordID);
  const pendingApproval = job?.rows.find(isAwaitingApproval);
  const missingRate = job?.rows.find((item) => !item.proposal);
  const ready = Boolean(job && !job.stale && job.missing_count === 0 && job.approval_count === 0);
  const verifiedCount = job?.rows.filter((item) => item.proposal && !isAwaitingApproval(item)).length ?? 0;
  const applying = change.isPending && change.variables?.action === "apply";
  const unknown = Boolean(issue?.uncertain && ["prepare", "apply", "cancel", "check"].includes(issue.operation));
  const failed = issue?.operation === "apply" && !issue.uncertain;
  const statusUnavailable = Boolean(jobID && !job && query.error);
  const openSettings = () => navigate("/settings");
  const formatted = (amount: string, currency: string) => displayAmount(amount.replace(/\.0+$/, ""), currency, language);
  const formatCurrency = (currency: string) => currencySymbol(currency, language);
  const formatDate = (date: string) => displayDate(date, date_format);
  const pair = job ? `${formatCurrency(main_currency)} → ${formatCurrency(job.target_currency)}` : "";
  const jumpToRate = (item: CurrencyRow) => { setRecordID(item.record_id); setStep("record"); };
  const cancel = () => { if (job) change.mutate({ value: job, action: "cancel" }); };
  const refresh = () => {
    if (!job) return;
    change.mutate({ value: job, action: "refresh" }, {
      onSuccess: (next) => {
        const item = next.rows.find((candidate) => candidate.record_id === recordID);
        if (step === "record" && (!item || (row?.proposal === null && item.proposal))) {
          setStep(next.missing_count || next.approval_count || next.stale ? "rates" : "summary");
        }
      },
    });
  };
  const reset = () => {
    localStorage.removeItem(storage);
    localStorage.removeItem(`${storage}:target`);
    setTarget(main_currency);
    setJobID("");
    setRecordID(undefined);
    setDraftRates({});
    setStep("summary");
    setIssue(undefined);
  };

  const title = applying ? t("Applying currency change", "Изменение основной валюты")
    : unknown || statusUnavailable ? t("Currency change status not confirmed", "Статус смены валюты не подтверждён")
    : failed ? t("Currency change failed", "Не удалось изменить основную валюту")
    : !jobID ? t("Change main currency", "Изменить основную валюту")
    : !job ? t("Review currency change", "Проверьте изменение валюты")
    : job.status === "applied" ? t("Main currency changed", "Основная валюта изменена")
    : job.status === "cancelled" ? t("Conversion cancelled", "Пересчёт отменён")
    : row && step === "record" ? !row.proposal ? t("Historical rate unavailable", "Исторический курс недоступен")
      : isAwaitingApproval(row) ? t("Confirm a manual rate", "Подтвердите ручной курс") : t("Edit a historical rate", "Измените исторический курс")
    : step === "rates" ? t("Review historical rates", "Проверьте исторические курсы")
    : ready ? t("Confirm main currency", "Подтвердите основную валюту")
    : t("Review currency change", "Проверьте изменение валюты");
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const previousTitle = useRef(title);
  useEffect(() => {
    if (previousTitle.current !== title) panelHeading.current?.focus({ preventScroll: true });
    previousTitle.current = title;
  }, [title]);

  const cancelJobButton = <Button className="ob-currency-text-button" isDisabled={pending} onPress={cancel}>{t("Cancel", "Отмена")}</Button>;
  const allowMissing = Boolean(getDesktopBridge() && job?.etag.startsWith('"local-currency-') && !job.stale &&
    job.missing_count > 0 && job.approval_count === 0);
  const blockedApply = allowMissing && job ? <Button className="ob-button-filled ob-currency-compact" isDisabled={pending}
    onPress={() => change.mutate({ value: job, action: "apply", allowMissing: true })}>
    {t("Apply with missing rates", "Применить без недостающих курсов")}
  </Button> : <Button className="ob-button-filled ob-currency-compact" isDisabled>{t("Apply change", "Применить изменение")}</Button>;
  const checkStatus = <Button className="ob-button-filled" isDisabled={pending} onPress={() => recover.mutate()}>{t("Check change status", "Проверить статус изменения")}</Button>;

  const renderPanel = () => {
    if (applying) return <>
      <p role="status">{t("Updating historical totals…", "Обновляем итоги за прошлые периоды…")}</p>
      <p>{t("Updating totals for the entire history. Please wait before starting another currency change.", "Обновляем итоги за всю историю. Дождитесь завершения, прежде чем снова менять валюту.")}</p>
      <Button className="ob-button-filled ob-currency-compact" isDisabled>{t("Applying…", "Применение…")}</Button>
    </>;
    if (unknown || statusUnavailable) return <>
      <p className="ob-currency-error" role="alert">{t("The response was lost. Do not start another currency change until the outcome is verified.", "Ответ не получен. Проверьте результат, прежде чем снова менять основную валюту.")}</p>
      <p>{t("Displayed totals will refresh after the status is confirmed. A lost response does not mean the change was cancelled.", "Итоги обновятся после подтверждения статуса. Изменение могло примениться, даже если ответ не получен.")}</p>
      {checkStatus}
      {!jobID && <Button className="ob-currency-text-button" isDisabled={pending} onPress={() => create.mutate()}>{t("Retry preparation", "Повторить подготовку")}</Button>}
    </>;
    if (failed && job) return <>
      <p className="ob-currency-error" role="alert">{t("The change was not applied. The previous main currency remains active.", "Изменение не применилось. Основная валюта осталась прежней.")}</p>
      <p>{t("The verified choices are preserved. Retry applying or return to settings.", "Проверенные курсы сохранены. Повторите применение или вернитесь к настройкам.")}</p>
      <p>{issue?.message}</p>
      <Button className="ob-button-filled" isDisabled={pending} onPress={() => change.mutate({ value: job, action: "apply" })}>{t("Retry applying", "Повторить применение")}</Button>
      <Button className="ob-currency-text-button" isDisabled={pending} onPress={() => recover.mutate()}>{t("Check change status", "Проверить статус изменения")}</Button>
      <Button className="ob-currency-text-button" isDisabled={pending} onPress={openSettings}>{t("Back to settings", "К настройкам")}</Button>
    </>;
    if (!jobID) return <>
      <p>{t("Current main currency", "Текущая основная валюта")}: {formatCurrency(main_currency)}</p>
      <SelectField label={t("New main currency", "Новая основная валюта")} value={target} disabled={pending}
        onChange={(event) => { setTarget(event.target.value); localStorage.setItem(`${storage}:target`, event.target.value); setIssue(undefined); }}>
        {currencies.map((code) => <option key={code} value={code}>{currencyLabel(code, language)}</option>)}
      </SelectField>
      <p>{t("Totals for the entire history will use the new currency after confirmation. Original amounts and currencies remain saved.", "После подтверждения итоги за всю историю будут в новой валюте. Исходные суммы и валюты сохранятся.")}</p>
      <p>{t("Previous rates and calculated amounts are kept. Review the new calculations before applying them.", "Прежние курсы и пересчитанные суммы сохранятся. Проверьте новый расчёт перед применением.")}</p>
      {issue && <p className="ob-currency-error" role="alert">{issue.message}</p>}
      <Button className="ob-button-filled" isDisabled={pending || target === main_currency} onPress={() => create.mutate()}>{create.isPending ? t("Preparing…", "Подготовка…") : t("Prepare preview", "Подготовить расчёт")}</Button>
      <Button className="ob-currency-text-button" isDisabled={pending} onPress={openSettings}>{t("Cancel", "Отмена")}</Button>
    </>;
    if (!job) return <p role="status">{t("Loading conversion status…", "Загрузка состояния пересчёта…")}</p>;
    if (job.status === "applied") return <>
      <p className="ob-currency-emphasis ob-currency-positive" role="status">{t("Main currency is now", "Новая основная валюта")} {formatCurrency(job.target_currency)}</p>
      <p>{t("Historical totals use the rates you reviewed. Original amounts, currencies and previous rates are kept.", "Итоги за всю историю пересчитаны по проверенным курсам. Исходные суммы, валюты и прежние курсы сохранены.")}</p>
      {issue?.operation === "sync" && <>
        <p className="ob-currency-error" role="alert">{issue.message}</p>
        <Button isDisabled={pending} onPress={() => sync.mutate()}>{t("Retry account sync", "Повторить обновление аккаунта")}</Button>
      </>}
      <Button className="ob-button-filled" isDisabled={pending} onPress={() => navigate("/dashboard")}>{t("Open overview", "Открыть обзор")}</Button>
      <Button className="ob-currency-text-button" isDisabled={pending} onPress={openSettings}>{t("Open settings", "Открыть настройки")}</Button>
      <Button className="ob-currency-text-button" isDisabled={pending} onPress={reset}>{t("Start another change", "Начать новое изменение")}</Button>
    </>;
    if (job.status === "cancelled") return <>
      <p role="status">{t("The main currency is unchanged.", "Основная валюта осталась прежней.")}</p>
      <Button className="ob-button-filled" isDisabled={pending} onPress={reset}>{t("Start another change", "Начать новое изменение")}</Button>
      <Button className="ob-currency-text-button" isDisabled={pending} onPress={openSettings}>{t("Back to settings", "К настройкам")}</Button>
    </>;
    if (row && step === "record") {
      const { record, proposal } = row;
      const draft = draftRates[row.record_id];
      const savedRate = proposal ? localizeDecimal(proposal.rate, language) : "";
      const value = draft ?? savedRate;
      const editsRate = value.trim().replace(",", ".") !== proposal?.rate;
      const validRate = /^\d+(?:[.,]\d{1,18})?$/.test(value.trim()) && /[1-9]/.test(value);
      const canConfirm = validRate && (editsRate || isAwaitingApproval(row));
      const fieldLabel = `1${formatCurrency(record.currency)} ${t("in", "в")} ${formatCurrency(job.target_currency)}`;
      return <>
        {proposal ? <>
          <p>{t("Transaction date", "Дата операции")}: {formatDate(record.occurred_on)} · {t("Stored rate date", "Дата сохранённого курса")}: {formatDate(record.conversion.effective_date)}</p>
          <p>{t("Original amount", "Исходная сумма")}: {formatted(record.amount, record.currency)}</p>
          <p>{t("Previous converted amount", "Предыдущий пересчёт")}: {formatted(record.conversion.converted_amount, record.conversion.target_currency)}</p>
        </> : <>
          <p>{t(`Historical rates still needing confirmation: ${job.missing_count}`, `Исторических курсов требуют подтверждения: ${job.missing_count}`)}</p>
          <p className="ob-currency-error">{t(`No provider rate is available for ${formatDate(record.conversion.requested_date)}. Today’s rate is not substituted.`, `Нет курса поставщика на ${formatDate(record.conversion.requested_date)}. Текущий курс не подставляется.`)}</p>
        </>}
        <Field label={fieldLabel} inputMode="decimal" disabled={pending} value={value}
          onChange={(event) => setDraftRates((current) => ({ ...current, [row.record_id]: event.target.value }))} />
        {proposal && !editsRate && <p className="ob-currency-emphasis">{t("New converted amount", "Новый пересчёт")}: {formatted(proposal.converted_amount, job.target_currency)}</p>}
        <p>{proposal ? isAwaitingApproval(row) ? t("Your previous rate is kept. Confirm the rate for this transaction in the new main currency.", "Прежний курс сохраняется. Подтвердите курс этой операции в новой основной валюте.")
          : t("The existing rate source is", "Источник текущего курса") + ` ${rateSourceLabel(proposal.source, language)}. ` + t("Save a correction to update the calculation.", "Сохраните исправление для обновления расчёта.")
          : t("Review the rate and date before confirming this manual entry.", "Проверьте курс и дату, прежде чем подтвердить ручной ввод.")}</p>
        <Button className="ob-button-filled" isDisabled={pending || !canConfirm} onPress={() => resolve.mutate({
          value: job,
          row,
          body: editsRate ? { manual_rate: value.trim().replace(",", ".") } : { approved: true },
        })}>{!proposal ? t("Confirm manual entry", "Подтвердить ручной ввод") : editsRate ? t("Save rate", "Сохранить курс") : t("Confirm this rate", "Подтвердить этот курс")}</Button>
        {!proposal && <Button className="ob-currency-text-button" isDisabled={pending} onPress={refresh}>{t("Retry loading historical rate", "Повторить загрузку исторического курса")}</Button>}
        <Button className="ob-currency-text-button" isDisabled={pending} onPress={() => setStep("rates")}>{proposal ? t("Back", "Назад") : t("Cancel", "Отмена")}</Button>
      </>;
    }
    if (step === "rates") return <>
      {(pendingApproval || missingRate) ? <>
        <p className="ob-currency-emphasis">{t("Rates need attention", "Курсы нужно проверить")}</p>
        <ol className="ob-currency-issues">
          {pendingApproval && <li>{t("A transaction has a manually corrected rate. Confirm its rate for the new main currency.", "Для операции ранее исправили курс вручную. Подтвердите её курс в новой основной валюте.")}</li>}
          {missingRate && <li>{t("A historical rate could not be loaded. Retry or confirm a manual entry.", "Исторический курс не загрузился. Повторите загрузку или введите курс вручную.")}</li>}
        </ol>
        <Button className="ob-button-filled" isDisabled={pending} onPress={() => { const next = pendingApproval ?? missingRate; if (next) jumpToRate(next); }}>
          {pendingApproval ? t("Review manual rate", "Проверить ручной курс") : t("Review missing rate", "Проверить недоступный курс")}
        </Button>
        {blockedApply}
        {cancelJobButton}
      </> : <>
        <ul className="ob-currency-rate-list">
          {job.rows.map((item) => <li key={item.record_id}>
            <Button className="ob-currency-rate-row" isDisabled={pending} onPress={() => jumpToRate(item)}>
              <span>{item.record.category.name} · {formatted(item.record.amount, item.record.currency)}</span>
              <small>{formatDate(item.record.occurred_on)}{item.proposal && ` · ${rateSourceLabel(item.proposal.source, language)}`}</small>
            </Button>
          </li>)}
        </ul>
        <Button className="ob-currency-text-button" isDisabled={pending} onPress={() => setStep("summary")}>{t("Back", "Назад")}</Button>
      </>}
    </>;
    if (ready) return <>
      <p className="ob-currency-emphasis">{pair}</p>
      {job.rows.length > 0 && <Button className="ob-currency-review-link ob-currency-positive" isDisabled={pending} onPress={() => setStep("rates")}>
        {t(`${verifiedCount} of ${job.rows.length} transactions have verified rates. No unresolved items.`, `Проверены курсы для ${verifiedCount} из ${job.rows.length} операций. Все вопросы решены.`)}
      </Button>}
      <p>{t("Income", "Доходы")}: {formatted(job.income, job.target_currency)}</p>
      <p>{t("Expenses", "Расходы")}: {formatted(job.expense, job.target_currency)}</p>
      <p className="ob-currency-emphasis">{t("Net change", "Изменение за период")}: {formatted(job.net, job.target_currency)}</p>
      <p>{t("Apply to the entire history. Keep original amounts, currencies and previous rates.", "Изменение касается всей истории. Исходные суммы, валюты и прежние курсы сохранятся.")}</p>
      <Button className="ob-button-filled" isDisabled={pending} onPress={() => change.mutate({ value: job, action: "apply" })}>{t("Apply main currency change", "Применить изменение основной валюты")}</Button>
      {cancelJobButton}
    </>;
    return <>
      <p className="ob-currency-emphasis">{pair}</p>
      <p>{t(`Entire history · ${job.rows.length} saved transactions`, `Вся история · операций: ${job.rows.length}`)}</p>
      <p>{t(`${verifiedCount} rates ready · ${job.approval_count} manual rate${job.approval_count === 1 ? " requires" : "s require"} approval · ${job.missing_count} historical rate${job.missing_count === 1 ? "" : "s"} missing`, `Курсов проверено: ${verifiedCount} · Требуется подтверждений: ${job.approval_count} · Недоступно исторических курсов: ${job.missing_count}`)}</p>
      <p>{allowMissing
        ? t("Transactions without a rate keep their original amounts. They will enter the combined totals when a rate is available.", "Операции без курса сохранят исходные суммы. В сводные итоги они войдут после появления курса.")
        : t("The current main currency stays active until every affected transaction has a verified rate.", "Текущая основная валюта действует, пока не проверены курсы всех затронутых операций.")}</p>
      <Button className="ob-button-filled" isDisabled={pending || Boolean(job.stale)} onPress={() => setStep("rates")}>{t("Review rates", "Проверить курсы")}</Button>
      {blockedApply}
      {cancelJobButton}
    </>;
  };

  return <div className="ob-currency-page">
    <DraftGuard dirty={(!jobID && target !== main_currency) || Object.values(draftRates).some(Boolean)} pending={pending} language={language} />
    <PageHeading title={title} language={language} />
    <section className="ob-card ob-currency-panel" aria-busy={pending}>
      <h2 ref={panelHeading} tabIndex={-1}>{title}</h2>
      {renderPanel()}
      {job?.status === "preparing" && job.stale && !applying && !unknown && <>
        <p className="ob-currency-error" role="alert">{t("History changed. Refresh the preview before applying.", "История изменилась. Обновите предварительный расчёт.")}</p>
        <Button className="ob-currency-text-button" isDisabled={pending} onPress={refresh}>{t("Refresh rates", "Обновить курсы")}</Button>
      </>}
      {issue && job?.status === "preparing" && !unknown && !failed && !applying && <>
        <p className="ob-currency-error" role="alert">{issue.message}</p>
        <Button className="ob-currency-text-button" isDisabled={pending} onPress={() => recover.mutate()}>{t("Check change status", "Проверить статус изменения")}</Button>
      </>}
    </section>
  </div>;
}
