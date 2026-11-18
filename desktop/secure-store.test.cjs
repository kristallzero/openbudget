const assert = require("node:assert/strict");
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const { mkdtemp, readFile, readdir, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { openSecureStore } = require("./secure-store.cjs");

test("snapshot and queue reopen from encrypted storage and replace atomically", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "openbudget-secure-store-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "budget-state.bin");
  const key = randomBytes(32);
  const provider = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptStringAsync: async (value) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptStringAsync: async (value) => {
      const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      const decoded = Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]);
      return { result: decoded.toString("utf8"), shouldReEncrypt: false };
    },
  };
  const first = await openSecureStore(path, provider, "linux");
  assert.equal(await first.load(), undefined);
  await first.save({ first: true });
  const expected = { pending: [{ description: "private operation for being offline" }] };
  await first.save(expected);
  assert.equal((await readFile(path)).includes(Buffer.from(expected.pending[0].description)), false);
  assert.deepEqual(await readdir(directory), ["budget-state.bin"]);
  assert.deepEqual(await (await openSecureStore(path, provider)).load(), expected);
});

test("unprotected Linux storage is rejected before any data is persisted", async () => {
  await assert.rejects(openSecureStore("unused", {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "basic_text",
  }, "linux"), /secure storage/);
});
