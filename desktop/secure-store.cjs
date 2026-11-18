const { randomUUID } = require("node:crypto");
const { mkdir, open, readFile, rename, rm } = require("node:fs/promises");
const { dirname } = require("node:path");

async function openSecureStore(path, safeStorage, platform = process.platform) {
  const keyAvailable = await safeStorage.isAsyncEncryptionAvailable();
  if (!keyAvailable || (platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
    throw new Error("OpenBudget needs secure storage. Unlock the system keychain or configure a Linux secret store and restart.");
  }
  const directory = dirname(path);

  async function save(value) {
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = path + "." + randomUUID() + ".tmp";
    try {
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(encrypted);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function load() {
    let encrypted;
    try {
      encrypted = await readFile(path);
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted);
    const value = JSON.parse(result);
    if (shouldReEncrypt) await save(value);
    return value;
  }

  return { load, save };
}

module.exports = { openSecureStore };
