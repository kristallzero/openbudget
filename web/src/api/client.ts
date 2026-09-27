import createClient from "openapi-fetch";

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

let accessToken: string | undefined;
let refreshPromise: Promise<string | undefined> | undefined;

function rememberToken(token: string | undefined) {
  accessToken = token;
}

async function refreshAccessToken(): Promise<string | undefined> {
  if (!refreshPromise) {
    refreshPromise = fetch("/api/v1/auth/refresh", {
      method: "POST",
      credentials: "include",
    })
      .then(async (response) => {
        if (!response.ok) return undefined;
        const body = (await response.json()) as TokenResponse;
        rememberToken(body.access_token);
        return body.access_token;
      })
      .finally(() => {
        refreshPromise = undefined;
      });
  }
  return refreshPromise;
}

async function authenticatedFetch(input: Request): Promise<Response> {
  const request = new Request(input);
  const pathname = new URL(request.url).pathname;
  const isAuthenticationRequest = pathname.startsWith("/api/v1/auth/");
  if (accessToken && !isAuthenticationRequest) {
    request.headers.set("Authorization", `Bearer ${accessToken}`);
  }
  const retry = request.clone();
  const response = await fetch(request);
  if (response.status !== 401 || isAuthenticationRequest) return response;

  const refreshed = await refreshAccessToken();
  if (!refreshed) {
    rememberToken(undefined);
    window.dispatchEvent(new Event("openbudget:unauthorized"));
    return response;
  }
  retry.headers.set("Authorization", `Bearer ${refreshed}`);
  return fetch(retry);
}

const client = createClient<paths>({
  baseUrl: new URL("/api/v1", window.location.origin).toString(),
  credentials: "include",
  fetch: authenticatedFetch,
});

function unwrap<T>(result: { data?: T; error?: ErrorResponse; response: Response }): T {
  if (result.response.ok) return result.data as T;
  throw new APIError(
    result.error?.error.message ?? "Request failed.",
    result.response.status,
    result.error?.error.code ?? "REQUEST_FAILED",
  );
}

export async function restoreSession(): Promise<Account | undefined> {
  const token = await refreshAccessToken();
  if (!token) return undefined;
  return getAccount();
}

export async function authenticate(mode: "login" | "register", credentials: Credentials): Promise<Account> {
  const result = mode === "login"
    ? await client.POST("/auth/login", { body: credentials })
    : await client.POST("/auth/register", { body: credentials });
  const token = unwrap<TokenResponse>(result);
  rememberToken(token.access_token);
  return getAccount();
}

export async function logout(): Promise<void> {
  const result = await client.POST("/auth/logout");
  unwrap<void>(result);
  rememberToken(undefined);
}

export async function getAccount(): Promise<Account> {
  return unwrap<Account>(await client.GET("/account"));
}

export async function updateAccount(body: AccountUpdate): Promise<Account> {
  return unwrap<Account>(await client.PATCH("/account", { body }));
}

export async function listCategories(recordType: RecordType): Promise<Category[]> {
  return unwrap<Category[]>(await client.GET("/categories", { params: { query: { record_type: recordType } } }));
}

export async function createCategory(body: CategoryCreate): Promise<Category> {
  return unwrap<Category>(await client.POST("/categories", { body }));
}

export async function getCategoryDeletionPreview(categoryID: number): Promise<CategoryDeletionPreview> {
  return unwrap<CategoryDeletionPreview>(await client.GET("/categories/{category_id}/deletion-preview", { params: { path: { category_id: categoryID } } }));
}

export async function deleteCategory(categoryID: number, preview: CategoryDeletionPreview): Promise<void> {
  unwrap<void>(await client.DELETE("/categories/{category_id}", { params: { path: { category_id: categoryID }, query: { expected_category_count: preview.category_count, expected_record_count: preview.record_count, expected_snapshot: preview.snapshot } } }));
}

export async function listRecords(recordType: RecordType): Promise<components["schemas"]["RecordsPage"]> {
  return unwrap(await client.GET("/records", { params: { query: { record_type: recordType } } }));
}

export async function createRecord(body: RecordCreate): Promise<RecordItem> {
  return unwrap<RecordItem>(await client.POST("/records", { body }));
}

export async function deleteRecord(recordID: number): Promise<void> {
  unwrap<void>(await client.DELETE("/records/{record_id}", { params: { path: { record_id: recordID } } }));
}

export async function getBreakdown(recordType: RecordType, level = 1): Promise<Breakdown> {
  return unwrap<Breakdown>(await client.GET("/analytics/category-breakdown", { params: { query: { record_type: recordType, level } } }));
}

export async function getTimeSeries(): Promise<TimeSeries> {
  return unwrap<TimeSeries>(await client.GET("/analytics/timeseries", { params: { query: { interval: "month" } } }));
}
