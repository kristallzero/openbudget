const assert = require("node:assert/strict");
const { join } = require("node:path");
const test = require("node:test");
const { apiPartition, apiRequest, assetPath, isAppPage, isAppSender, publicHeaders, serverOrigin } = require("./boundary.cjs");

const testOrigin = "https://budget.example";
const request = (options = {}) => ({
  url: testOrigin + "/api/v1/records?search=rent%2Fhome",
  method: "GET",
  headers: [],
  body: null,
  ...options,
});

test("desktop accepts HTTPS and loopback HTTP origins and scopes cookies to the full origin", () => {
  const localOrigin = "http://localhost:8088";
  assert.equal(serverOrigin(localOrigin), localOrigin);
  assert.equal(serverOrigin(testOrigin + "/"), testOrigin);
  assert.equal(apiPartition(testOrigin + "/"), apiPartition(testOrigin));
  assert.notEqual(apiPartition(localOrigin), apiPartition("http://localhost:8089"));
  assert.notEqual(apiPartition(testOrigin), apiPartition("https://budget.example:8443"));
  for (const origin of ["http://budget.example", "file:///tmp", "https://user@budget.example", testOrigin + "/api", testOrigin + "#tab"]) {
    assert.throws(() => serverOrigin(origin), /HTTPS server address/);
  }
});

test("IPC accepts application API requests, not cookies, origin overrides or renderer authorization", () => {
  const headers = [["Content-Type", "application/json"], ["If-Match", '"condition"'], ["Idempotency-Key", "retry"],
    ["Cookie", "injected"], ["Origin", "https://other.example"], ["Authorization", "Bearer untrusted"]];
  const accepted = apiRequest(request({ headers }));
  assert.deepEqual(accepted.headers, [["content-type", "application/json"], ["idempotency-key", "retry"], ["if-match", '"condition"']]);
  assert.equal(new Headers(apiRequest(request({ headers }), true).headers).get("authorization"), "Bearer untrusted");
  for (const pathname of ["/admin", "/api/v1/../admin", "/api/v1/%2fadmin", "/api/v1/records#draft"]) {
    assert.throws(() => apiRequest(request({ url: testOrigin + pathname })), /API requests/);
  }
  assert.throws(() => apiRequest(request({ body: new Uint8Array([123]) })), /request body/);
  assert.throws(() => apiRequest(request({ method: "PUT" })), /Invalid OpenBudget request/);
  assert.deepEqual(publicHeaders([["Set-Cookie", "private"], ["ETag", "visible"]]), [["ETag", "visible"]]);
});

test("only the main frame of the app window can invoke the bridge", () => {
  const mainFrame = { url: "openbudget://app/#/records" };
  const contents = { mainFrame };
  assert.equal(isAppSender({ sender: contents, senderFrame: mainFrame }, contents), true);
  assert.equal(isAppSender({ sender: contents, senderFrame: { url: mainFrame.url } }, contents), false);
  assert.equal(isAppSender({ sender: {}, senderFrame: mainFrame }, contents), false);
  assert.equal(isAppPage("openbudget://app.evil/#/records"), false);
  assert.equal(isAppPage("https://app/"), false);
});

test("protocol serves files only underneath the renderer directory", () => {
  const root = join(__dirname, "renderer");
  assert.equal(assetPath("openbudget://app/", root), join(root, "index.html"));
  assert.equal(assetPath("openbudget://app/assets/main.js", root), join(root, "assets/main.js"));
  for (const url of [
    "openbudget://app/a%2f..%2f..%2fsecret.html",
    "openbudget://app/%5c..%5csecret.html",
    "openbudget://different/index.html",
    "file:///etc/hosts",
  ]) assert.equal(assetPath(url, root), undefined);
});
