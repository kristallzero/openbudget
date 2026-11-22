const assert = require("node:assert/strict");
const test = require("node:test");
const { createReleaseChecker } = require("./updates.cjs");

function harness() {
  let time = 0;
  const calls = [];
  const opened = [];
  let response;
  const checker = createReleaseChecker({
    fetch: async (url, options) => {
      calls.push({ url, options });
      return response;
    },
    installed: "0.1.0", platform: "darwin", arch: "arm64",
    openExternal: async (url) => { opened.push(url); },
    now: () => time,
  });
  return {
    checker, calls, opened,
    advance(milliseconds) { time += milliseconds; },
    manifest(version, platforms = ["macos-arm64"]) {
      response = Response.json({ version, platforms });
    },
    unavailable(status) { response = new Response(null, { status }); },
  };
}

test("checks only the trusted GitHub repository and opens only a recognized release", async () => {
  const app = harness();
  app.manifest("0.1.1");
  await assert.rejects(app.checker.open("0.1.1"));
  assert.deepEqual(await app.checker.check(), { status: "available", version: "0.1.1" });
  assert.equal(app.calls[0].url, "https://github.com/kristallzero/openbudget/releases/latest/download/openbudget-update.json");
  assert.equal(app.calls[0].options.credentials, "omit");
  await assert.rejects(app.checker.open("https://example.net"));
  await app.checker.open("0.1.1");
  assert.deepEqual(app.opened, ["https://github.com/kristallzero/openbudget/releases/tag/v0.1.1"]);
});

test("keeps checks hourly across rapid foreground events and checks on demand", async () => {
  const app = harness();
  app.manifest("0.1.0");
  assert.deepEqual(await app.checker.check(), { status: "current" });
  app.manifest("0.1.1");
  assert.deepEqual(await app.checker.check(), { status: "current" });
  assert.deepEqual(await app.checker.check(true), { status: "available", version: "0.1.1" });
  app.advance(3_600_000);
  await app.checker.check();
  assert.equal(app.calls.length, 3);
});

test("handles older, prerelease, unlisted, missing and unavailable releases", async () => {
  const app = harness();
  for (const version of ["0.0.99", "0.1.0", "1.0.0-beta.1"]) {
    app.manifest(version);
    assert.deepEqual(await app.checker.check(true), { status: "current" });
  }
  app.manifest("1.0.0", ["android"]);
  assert.deepEqual(await app.checker.check(true), { status: "current" });
  app.unavailable(404);
  assert.deepEqual(await app.checker.check(true), { status: "current" });
  app.unavailable(503);
  assert.deepEqual(await app.checker.check(true), { status: "unavailable" });
});
