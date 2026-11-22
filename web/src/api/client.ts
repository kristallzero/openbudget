/// <reference types="vite/client" />
import createClient from "openapi-fetch";

import { getDesktopBridge, requestAPI } from "./desktop";
import type { components, paths } from "./generated/schema";

export type Account = components["schemas"]["Account"];
export type Category = components["schemas"]["Category"];
export type RecordItem = components["schemas"]["Record"];
export type Breakdown = components["schemas"]["CategoryBreakdown"];
export type TimeSeries = components["schemas"]["TimeSeries"];
export type RecordType = components["schemas"]["RecordType"];
export type Credentials = components["schemas"]["LoginRequest"];
export type AccountUpdate = components["schemas"]["UpdateAccountRequest"];
export type CategoryCreate = components["schemas"]["CreateCategoryRequest"];
export type CategoryDeletionPreview = components["schemas"]["CategoryDeletionPreview"];
export type RecordCreate = components["schemas"]["CreateRecordRequest"];

type TokenResponse = components["schemas"]["TokenResponse"];
type ErrorResponse = components["schemas"]["ErrorResponse"];

export class APIError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export class RegistrationPreferencesError extends Error {
  constructor(readonly account: Account, readonly preferences: NonNullable<AccountUpdate["preferences"]>) {
    super("Account created, but the selected preferences could not be saved.");
  }
}

let accessToken: string | undefined;
let refreshAllowed = true;
let refreshPromise: Promise<string | undefined> | undefined;
let accountCache: { account: Account; tag: string } | undefined;
const accountTags = new WeakMap<Account, { tag: string; generation: number }>();
let pendingAccountWrite: { body: string; etag: string; key: string } | undefined;
let serverGeneration = 0;
const serverStorageKey = "openbudget.server";

export function getDefaultServerAddress(): string {
  const configured = getDesktopBridge()?.defaultServer || import.meta.env.VITE_API_BASE_URL;
  if (!configured) return window.location.origin;
  try {
    const url = new URL(configured);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return window.location.origin;
    return url.origin;
  } catch { return window.location.origin; }
}

export function getServerAddress(): string {
  return localStorage.getItem(serverStorageKey) || getDefaultServerAddress();
}

function requireCurrentGeneration(generation: number): void {
  if (generation !== serverGeneration) throw new DOMException("Server changed during request.", "AbortError");
}

export function setServerAddress(address: string): void {
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter a server origin, including http:// or https://.");
  }
  if (getDesktopBridge() && url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Use HTTPS, or HTTP on localhost.");
  }
  const normalized = url.origin;
  if (normalized === getServerAddress()) return;
  if (normalized === getDefaultServerAddress()) localStorage.removeItem(serverStorageKey);
  else localStorage.setItem(serverStorageKey, normalized);
  serverGeneration++;
  refreshAllowed = false;
  rememberToken(undefined);
  pendingAccountWrite = undefined;
  pendingCategoryKeys.clear();
  refreshPromise = undefined;
  client = makeClient();
}


function rememberToken(token: string | undefined) {
  accessToken = token;
  if (!token) accountCache = undefined;
}

async function refreshAccessToken(): Promise<string | undefined> {
  if (!refreshPromise) {
    const generation = serverGeneration;
    const init: RequestInit = {
      method: "POST",
      credentials: "include",
    };
    const url = `${getServerAddress()}/api/v1/auth/refresh`;
    const request = (getDesktopBridge() ? requestAPI(new Request(url, init)) : fetch(url, init))
      .then(async (response) => {
        if (!response.ok) return undefined;
        const body = (await response.json()) as TokenResponse;
        if (generation !== serverGeneration) return undefined;
        rememberToken(body.access_token);
        return body.access_token;
      })
      .finally(() => {
        if (refreshPromise === request) refreshPromise = undefined;
      });
    refreshPromise = request;
  }
  return refreshPromise;
}

async function authenticatedFetch(input: Request): Promise<Response> {
  const generation = serverGeneration;
  const request = new Request(input);
  const pathname = new URL(request.url).pathname;
  const isAuthenticationRequest = pathname.startsWith("/api/v1/auth/");
  if (accessToken && !isAuthenticationRequest) {
    request.headers.set("Authorization", `Bearer ${accessToken}`);
  }
  const retry = request.clone();
  const response = await requestAPI(request);
  requireCurrentGeneration(generation);
  if (response.status !== 401 || isAuthenticationRequest || !refreshAllowed) return response;

  const refreshed = await refreshAccessToken();
  requireCurrentGeneration(generation);
  if (!refreshed) {
    rememberToken(undefined);
    window.dispatchEvent(new Event("openbudget:unauthorized"));
    return response;
  }
  retry.headers.set("Authorization", `Bearer ${refreshed}`);
  const retried = await requestAPI(retry);
  requireCurrentGeneration(generation);
  return retried;
}

function makeClient() {
  return createClient<paths>({
    baseUrl: new URL("/api/v1", getServerAddress()).toString(),
    credentials: "include",
    fetch: authenticatedFetch,
  });
}
let client = makeClient();

async function checked<T>(request: Promise<T>): Promise<T> {
  const generation = serverGeneration;
  try {
    const result = await request;
    requireCurrentGeneration(generation);
    return result;
  } catch (error) {
    requireCurrentGeneration(generation);
    if (error instanceof TypeError && document.documentElement.lang === "ru") {
      throw new APIError("Не удалось связаться с сервером. Проверьте подключение и повторите попытку.", 0, "REQUEST_FAILED");
    }
    throw error;
  }
}

function unwrap<T>(result: { data?: T; error?: ErrorResponse; response: Response }): T {
  if (result.response.ok) return result.data as T;
  const code = result.error?.error?.code ?? "REQUEST_FAILED";
  throw new APIError(
    errorMessage(code, result.error?.error?.message, "Request failed."),
    result.response.status,
    code,
  );
}

function errorMessage(code: string, message: string | undefined, fallback: string): string {
  if (document.documentElement.lang !== "ru") return message || fallback;
  switch (message) {
    case "Cursor is invalid or the journal changed. Reload the first page.": return "Список операций изменился. Обновите страницу списка.";
    case "Invalid email or password.": return "Неверный адрес электронной почты или пароль.";
    case "Unsupported currency.": return "Эта валюта не поддерживается.";
    case "Invalid amount or currency precision.": return "Проверьте сумму и число знаков после запятой.";
    case "Description is too long.": return "Описание слишком длинное.";
    case "Invalid manual rate.": return "Проверьте введённый курс.";
    case "A confirmed exchange quote or manual rate is required.": return "Загрузите курс или укажите его вручную.";
    case "Currency change requires confirmation.": return "Подтвердите изменение валюты.";
  }
  switch (code) {
    case "DESKTOP_OFFLINE": return "Для этого действия нужно подключение к серверу.";
    case "DESKTOP_RATE_ONLINE": return "Подключитесь к серверу, чтобы изменить сумму или курс этой операции.";
    case "DESKTOP_PENDING_CHANGES": return "Сначала синхронизируйте локальные изменения или разберите конфликты.";
    case "DESKTOP_PENDING_LOGOUT": return "Перед выходом синхронизируйте локальные изменения или разберите конфликты.";
    case "DESKTOP_CURSOR_CHANGED": return "Список операций изменился. Обновите первую страницу.";
    case "DESKTOP_SERVER_CHANGED": return "Сервер изменился. Обновите данные и повторите действие.";
    case "UNAUTHORIZED": return "Войдите в аккаунт ещё раз и повторите действие.";
    case "NOT_FOUND": return "Запрошенные данные не найдены.";
    case "VALIDATION_ERROR": return "Проверьте введённые данные и повторите попытку.";
    case "CONFLICT": return "Данные конфликтуют с уже сохранёнными.";
    case "PRECONDITION_FAILED": return "Данные были изменены. Обновите их и повторите действие.";
    case "PRECONDITION_REQUIRED": return "Обновите данные перед сохранением.";
    case "IDEMPOTENCY_CONFLICT": return "Эта операция уже была отправлена с другими данными.";
    case "RATE_LIMITED": return "Слишком много запросов. Подождите и повторите попытку.";
    case "REQUEST_TOO_LARGE": return "Файл превышает допустимый размер.";
    case "SHEET_SELECTION_REQUIRED": return "Выберите лист для импорта.";
    case "INTERNAL_ERROR": return "Сервер не смог выполнить операцию. Повторите попытку позже.";
    default: return "Не удалось выполнить запрос. Повторите попытку.";
  }
}

export async function restoreSession(): Promise<Account | undefined> {
  const token = await refreshAccessToken();
  if (!token) return undefined;
  return getAccount();
}

function deviceTimezone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone || zone === "Local") return "UTC";
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch { return "UTC"; }
}

export async function authenticate(mode: "login" | "register", credentials: Credentials): Promise<Account> {
  const priorRefresh = refreshPromise;
  const generation = ++serverGeneration;
  refreshAllowed = false;
  rememberToken(undefined);
  pendingAccountWrite = undefined;
  pendingCategoryKeys.clear();
  if (priorRefresh) { try { await priorRefresh; } catch { /* Authentication can still proceed. */ } }
  requireCurrentGeneration(generation);
  const result = mode === "login"
    ? await checked(client.POST("/auth/login", { body: credentials }))
    : await checked(client.POST("/auth/register", { body: { ...credentials, timezone: deviceTimezone() } }));
  const token = unwrap<TokenResponse>(result);
  requireCurrentGeneration(generation);
  rememberToken(token.access_token);
  refreshAllowed = true;
  pendingCategoryKeys.clear();
  const account = await getAccount();
  const language = localStorage.getItem("openbudget.auth.language"); const theme = localStorage.getItem("openbudget.theme"); const dateFormat = localStorage.getItem("openbudget.date_format");
  const preferences: NonNullable<AccountUpdate["preferences"]> = {};
  if ((language === "en" || language === "ru") && account.preferences.language !== language) preferences.language = language;
  if ((theme === "system" || theme === "light" || theme === "dark") && account.preferences.theme !== theme) preferences.theme = theme;
  if ((dateFormat === "DD.MM.YYYY" || dateFormat === "MM/DD/YYYY" || dateFormat === "YYYY-MM-DD") && account.preferences.date_format !== dateFormat) preferences.date_format = dateFormat;
  if (mode === "register" && Object.keys(preferences).length) {
    try { return await updateAccount({ preferences }, account); }
    catch { requireCurrentGeneration(generation); throw new RegistrationPreferencesError(account, preferences); }
  }
  return account;
}

export async function logout(): Promise<void> {
  const priorRefresh = refreshPromise;
  const generation = ++serverGeneration;
  refreshAllowed = false;
  rememberToken(undefined);
  pendingAccountWrite = undefined;
  pendingCategoryKeys.clear();
  if (priorRefresh) { try { await priorRefresh; } catch { /* Still attempt to revoke the cookie. */ } }
  requireCurrentGeneration(generation);
  const result = await checked(client.POST("/auth/logout"));
  requireCurrentGeneration(generation);
  unwrap<void>(result);
  rememberToken(undefined);
  pendingAccountWrite = undefined;
  pendingCategoryKeys.clear();
}

function readAccount(result: { data?: Account; error?: ErrorResponse; response: Response }, generation: number): Account {
  const account = unwrap<Account>(result);
  const tag = result.response.headers.get("ETag");
  accountCache = tag ? { account, tag } : undefined;
  if (tag) accountTags.set(account, { tag, generation });
  return account;
}

export async function getAccount(): Promise<Account> {
  const generation = serverGeneration;
  const cached = accountCache;
  const result = await checked(client.GET("/account", {
    cache: "no-store",
    params: { header: cached ? { "If-None-Match": cached.tag } : {} },
  }));
  requireCurrentGeneration(generation);
  if (result.response.status === 304 && cached && accountCache) return cached.account;
  return readAccount(result, generation);
}

export async function updateAccount(body: AccountUpdate, source: Account): Promise<Account> {
  return (await saveAccountSettings(body, source)).account;
}

export async function saveAccountSettings(body: AccountUpdate, source: Account): Promise<{ account: Account; sessionRevoked: boolean }> {
  const generation = serverGeneration;
  const version = accountTags.get(source);
  const expectedTag = version?.generation === generation ? version.tag : undefined;
  if (!expectedTag) throw new APIError("Reload your account before saving.", 428, "PRECONDITION_REQUIRED");
  const serialized = JSON.stringify(body);
  if (!pendingAccountWrite || pendingAccountWrite.body !== serialized || pendingAccountWrite.etag !== expectedTag) {
    pendingAccountWrite = { body: serialized, etag: expectedTag, key: crypto.randomUUID() };
  }
  const result = await checked(client.PATCH("/account", { body, params: { header: { "If-Match": expectedTag, "Idempotency-Key": pendingAccountWrite.key } } }));
  requireCurrentGeneration(generation);
  const account = readAccount(result, generation);
  pendingAccountWrite = undefined;
  const sessionRevoked = result.response.headers.get("X-Session-Revoked") === "true";
  if (sessionRevoked) {
    serverGeneration++;
    refreshAllowed = false;
    rememberToken(undefined);
    pendingCategoryKeys.clear();
    window.dispatchEvent(new Event("openbudget:session-revoked"));
  }
  return { account, sessionRevoked };
}

export type CategoryTree = components["schemas"]["CategoryTree"];
export type CategoryMove = components["schemas"]["CategoryMove"];
type CategorySort = NonNullable<paths["/categories"]["get"]["parameters"]["query"]["sort"]>;
const pendingCategoryKeys = new Map<string, string>();
function categoryKey(operation: string, payload: unknown): [string, string] {
  const identity = `${operation}:${JSON.stringify(payload)}`;
  let key = pendingCategoryKeys.get(identity);
  if (!key) { key = crypto.randomUUID(); pendingCategoryKeys.set(identity, key); }
  return [identity, key];
}
export async function getCategoryTree(recordType: RecordType, sort: CategorySort = "manual", direction: "asc" | "desc" = "asc"): Promise<CategoryTree> {
  const result = await checked(client.GET("/categories", { params: { query: { record_type: recordType, sort, direction } } }));
  const tree = unwrap(result);
  if (!tree || !Array.isArray(tree.items) || typeof tree.order_revision !== "string") {
    throw new APIError("The server returned an incompatible category response. Check that the web app and server versions match.", result.response.status, "INCOMPATIBLE_CATEGORY_RESPONSE");
  }
  return tree;
}
export async function listCategories(recordType: RecordType): Promise<Category[]> {
  return (await getCategoryTree(recordType)).items;
}
export async function createCategory(body: CategoryCreate): Promise<Category> {
  const [identity, key] = categoryKey("create", body);
  const result = unwrap<Category>(await checked(client.POST("/categories", { body, params: { header: { "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
  return result;
}
export async function updateCategory(category: Category, name: string): Promise<Category> {
  const body = { name };
  const [identity, key] = categoryKey("update", { id: category.id, etag: category.etag, body });
  const result = unwrap<Category>(await checked(client.PATCH("/categories/{category_id}", { body, params: { path: { category_id: category.id }, header: { "If-Match": category.etag, "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
  return result;
}
export async function moveCategory(category: Category, body: CategoryMove): Promise<components["schemas"]["CategoryMoveResult"]> {
  const [identity, key] = categoryKey("move", { id: category.id, etag: category.etag, body });
  const result = unwrap(await checked(client.POST("/categories/{category_id}/move", { body, params: { path: { category_id: category.id }, header: { "If-Match": category.etag, "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
  return result;
}
export async function getCategoryDeletionPreview(categoryID: number): Promise<CategoryDeletionPreview> {
  return unwrap<CategoryDeletionPreview>(await checked(client.GET("/categories/{category_id}/deletion-preview", { params: { path: { category_id: categoryID } } })));
}
export async function deleteCategory(categoryID: number, preview: CategoryDeletionPreview, etag: string): Promise<void> {
  const [identity, key] = categoryKey("delete", { categoryID, preview, etag });
  unwrap<void>(await checked(client.DELETE("/categories/{category_id}", { params: { path: { category_id: categoryID }, query: { expected_category_count: preview.category_count, expected_record_count: preview.record_count, expected_snapshot: preview.snapshot }, header: { "If-Match": etag, "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
}

export type RecordFilters = NonNullable<paths["/records"]["get"]["parameters"]["query"]>;
export type RecordUpdate = components["schemas"]["UpdateRecordRequest"];
export type RecordMove = components["schemas"]["RecordMove"];
export async function getExchangeQuote(currency: string, date: string): Promise<components["schemas"]["ExchangeQuote"]> {
  return unwrap(await checked(client.GET("/rates/quote", { params: { query: { currency, date } } })));
}
export async function listRecords(filters: RecordFilters | RecordType = { record_type: "all" }, signal?: AbortSignal): Promise<components["schemas"]["RecordsPage"]> {
  const query = typeof filters === "string" ? { record_type: filters } : filters;
  return unwrap(await checked(client.GET("/records", { params: { query }, signal })));
}
export async function getRecord(recordID: number): Promise<RecordItem> {
  return unwrap(await checked(client.GET("/records/{record_id}", { params: { path: { record_id: recordID } } })));
}
export async function createRecord(body: RecordCreate): Promise<RecordItem> {
  const [identity, key] = categoryKey("record-create", body);
  const result = unwrap(await checked(client.POST("/records", { body, params: { header: { "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
  return result;
}
export async function updateRecord(record: RecordItem, body: RecordUpdate): Promise<RecordItem> {
  const [identity, key] = categoryKey("record-update", { id: record.id, etag: record.etag, body });
  const result = unwrap(await checked(client.PATCH("/records/{record_id}", { body, params: { path: { record_id: record.id }, header: { "If-Match": record.etag, "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
  return result;
}
export async function moveRecord(record: RecordItem, body: RecordMove): Promise<components["schemas"]["RecordMoveResult"]> {
  const [identity, key] = categoryKey("record-move", { id: record.id, etag: record.etag, body });
  const result = unwrap(await checked(client.POST("/records/{record_id}/move", { body, params: { path: { record_id: record.id }, header: { "If-Match": record.etag, "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
  return result;
}
export async function deleteRecord(record: RecordItem): Promise<void> {
  const [identity, key] = categoryKey("record-delete", { id: record.id, etag: record.etag });
  unwrap<void>(await checked(client.DELETE("/records/{record_id}", { params: { path: { record_id: record.id }, header: { "If-Match": record.etag, "Idempotency-Key": key } } })));
  pendingCategoryKeys.delete(identity);
}

export type ImportJob = components["schemas"]["ImportJob"];
export type ImportConfig = components["schemas"]["ImportConfig"];
export class ImportUploadError extends APIError {
  constructor(message: string, status: number, code: string, readonly sheets: string[]) { super(message, status, code); }
}
export async function importUploadKey(account: Account, file: File, format: "csv" | "tsv" | "xlsx", sheet?: string): Promise<string> {
  const generation = serverGeneration; const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer()); requireCurrentGeneration(generation);
  const digest = Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("");
  return currencyWriteKey(account, "import-upload", { digest, format, sheet: sheet ?? "" })[1];
}
export async function createImport(account: Account, file: File, format: "csv" | "tsv" | "xlsx", key: string, sheet?: string): Promise<ImportJob> {
  const generation = serverGeneration; const url = new URL("/api/v1/imports", getServerAddress()); url.searchParams.set("format", format); if (sheet) url.searchParams.set("sheet", sheet);
  const response = await authenticatedFetch(new Request(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/octet-stream", "Idempotency-Key": key }, body: file }));
  const raw = await response.text(); requireCurrentGeneration(generation);
  let data: { error?: { message?: string; code?: string }; sheets?: string[] } & Partial<ImportJob> = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { /* An old server may return plain text. */ }
  if (!response.ok) {
    const code = data.error?.code ?? "REQUEST_FAILED";
    throw new ImportUploadError(errorMessage(code, data.error?.message, "Import failed."), response.status, code, data.sheets ?? []);
  }
  clearCreateKey(account, "import-upload", key);
  return data as ImportJob;
}
export async function getImport(id: string): Promise<ImportJob> { return unwrap(await checked(client.GET("/imports/{job_id}", { params: { path: { job_id: id } } }))); }
export async function getImportByKey(account: Account, key: string): Promise<ImportJob> { const result = unwrap<ImportJob>(await checked(client.GET("/imports/status", { params: { query: { key } } }))); clearCreateKey(account, "import-upload", key); return result; }
export async function configureImport(account: Account, job: ImportJob, body: ImportConfig): Promise<ImportJob> {
  const [identity, key] = currencyWriteKey(account, "import-config", { id: job.id, etag: job.etag, body });
  const result = unwrap(await checked(client.PATCH("/imports/{job_id}", { body, params: { path: { job_id: job.id }, header: { "If-Match": job.etag, "Idempotency-Key": key } } })));
  localStorage.removeItem(identity); return result;
}
export async function finishImport(account: Account, job: ImportJob, action: "commit" | "cancel", confirm_partial = false): Promise<ImportJob> {
  const [identity, key] = currencyWriteKey(account, `import-${action}`, { id: job.id, etag: job.etag, confirm_partial });
  const params = { path: { job_id: job.id }, header: { "If-Match": job.etag, "Idempotency-Key": key } };
  const response = action === "commit" ? await checked(client.POST("/imports/{job_id}/commit", { body: { confirm_partial }, params })) : await checked(client.POST("/imports/{job_id}/cancel", { params }));
  const result = unwrap(response); localStorage.removeItem(identity); return result;
}

export type ExportQuery = NonNullable<paths["/exports"]["get"]["parameters"]["query"]>;
export async function exportRecords(query: ExportQuery): Promise<Blob> {
  const result = await checked(client.GET("/exports", { params: { query }, parseAs: "blob" }));
  return unwrap<Blob>(result);
}

export type CurrencyJob = components["schemas"]["CurrencyJob"];
function currencyWriteKey(account: Account, action: string, body: unknown): [string, string] {
  const identity = `openbudget.currency-write:${getServerAddress()}:${account.id}:${action}:${JSON.stringify(body)}`;
  let key = localStorage.getItem(identity);
  if (!key) { key = crypto.randomUUID(); localStorage.setItem(identity, key); }
  return [identity, key];
}
function clearCreateKey(account: Account, action: "create" | "import-upload", key: string): void {
  const prefix = `openbudget.currency-write:${getServerAddress()}:${account.id}:${action}:`;
  for (let i = localStorage.length - 1; i >= 0; i--) { const name = localStorage.key(i); if (name?.startsWith(prefix) && localStorage.getItem(name) === key) localStorage.removeItem(name); }
}
export function currencyJobCreateKey(account: Account, target: string): string { return currencyWriteKey(account, "create", { target_currency: target })[1]; }
export async function getCurrencyJobByKey(account: Account, key: string): Promise<CurrencyJob> { const result = unwrap<CurrencyJob>(await checked(client.GET("/currency-jobs/status", { params: { query: { key } } }))); clearCreateKey(account, "create", key); return result; }
export async function createCurrencyJob(account: Account, target_currency: string): Promise<CurrencyJob> {
  const body = { target_currency }; const [identity, key] = currencyWriteKey(account, "create", body);
  const result = unwrap(await checked(client.POST("/currency-jobs", { body, params: { header: { "Idempotency-Key": key } } })));
  localStorage.removeItem(identity); return result;
}
export async function getCurrencyJob(id: string): Promise<CurrencyJob> {
  return unwrap(await checked(client.GET("/currency-jobs/{job_id}", { params: { path: { job_id: id } } })));
}
export async function resolveCurrencyJobRow(account: Account, job: CurrencyJob, recordID: number, body: { manual_rate?: string; approved?: boolean }): Promise<CurrencyJob> {
  const [identity, key] = currencyWriteKey(account, "resolve", { job: job.id, etag: job.etag, recordID, body });
  const result = unwrap(await checked(client.PATCH("/currency-jobs/{job_id}/records/{record_id}", { body, params: { path: { job_id: job.id, record_id: recordID }, header: { "If-Match": job.etag, "Idempotency-Key": key } } })));
  localStorage.removeItem(identity); return result;
}
export async function changeCurrencyJob(account: Account, job: CurrencyJob, action: "refresh" | "apply" | "cancel", allowMissing = false): Promise<CurrencyJob> {
  const deferred = allowMissing && action === "apply" && getDesktopBridge();
  const [identity, key] = currencyWriteKey(account, action, { job: job.id, etag: job.etag, ...(deferred ? { allow_missing: true } : {}) });
  if (deferred) {
    const response = await checked(authenticatedFetch(new Request(new URL(`/api/v1/currency-jobs/${encodeURIComponent(job.id)}/apply`, getServerAddress()), {
      method: "POST", headers: { "Content-Type": "application/json", "If-Match": job.etag, "Idempotency-Key": key },
      body: JSON.stringify({ allow_missing: true }),
    })));
    const value = await response.json();
    const result = unwrap<CurrencyJob>({ response, ...(response.ok ? { data: value } : { error: value }) });
    localStorage.removeItem(identity);
    return result;
  }
  const options = { params: { path: { job_id: job.id }, header: { "If-Match": job.etag, "Idempotency-Key": key } } };
  const response = action === "refresh" ? await checked(client.POST("/currency-jobs/{job_id}/refresh", options)) : action === "apply" ? await checked(client.POST("/currency-jobs/{job_id}/apply", options)) : await checked(client.POST("/currency-jobs/{job_id}/cancel", options));
  const result = unwrap(response); localStorage.removeItem(identity); return result;
}

export type OverviewQuery = NonNullable<paths["/analytics/overview"]["get"]["parameters"]["query"]>;
export type OverviewReport = components["schemas"]["OverviewReport"];
export async function getOverview(query: OverviewQuery): Promise<OverviewReport> {
  return unwrap(await checked(client.GET("/analytics/overview", { params: { query } })));
}

export async function getBreakdown(recordType: RecordType, level = 1, scope: { date_from?: string; date_to?: string; root_category_id?: number } = {}): Promise<Breakdown> {
  return unwrap<Breakdown>(await checked(client.GET("/analytics/category-breakdown", { params: { query: { record_type: recordType, level, ...scope } } })));
}

export async function getTimeSeries(): Promise<TimeSeries> {
  return unwrap<TimeSeries>(await checked(client.GET("/analytics/timeseries", { params: { query: { interval: "month" } } })));
}
