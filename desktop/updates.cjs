const repository = "https://github.com/kristallzero/openbudget";
const platformKeys = { darwin: "macos", win32: "windows", linux: "linux" };
const manifestURL = repository + "/releases/latest/download/openbudget-update.json";
const checkInterval = 60 * 60 * 1000;
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i;

function isNewerStableVersion(candidate, installed) {
  const next = typeof candidate === "string" && versionPattern.exec(candidate);
  const current = versionPattern.exec(installed);
  if (!next || next[4] || !current) return false;
  for (let part = 1; part <= 3; part++) {
    const difference = Number(next[part]) - Number(current[part]);
    if (difference !== 0) return difference > 0;
  }
  return Boolean(current[4]);
}

function createReleaseChecker({ fetch, installed, platform, arch, openExternal, now = Date.now }) {
  const os = platformKeys[platform];
  const key = os && `${os}-${arch}`;
  let checkedAt;
  let result = { status: "current" };
  let pending;

  const request = async () => {
    try {
      const response = await fetch(manifestURL, {
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 404) return { status: "current" };
      if (!response.ok) return { status: "unavailable" };
      const manifest = await response.json();
      if (!manifest || typeof manifest.version !== "string" || !versionPattern.test(manifest.version)
          || !Array.isArray(manifest.platforms) || !manifest.platforms.every((item) => typeof item === "string")) {
        return { status: "unavailable" };
      }
      if (!manifest.platforms.includes(key) || !isNewerStableVersion(manifest.version, installed)) {
        return { status: "current" };
      }
      return { status: "available", version: manifest.version };
    } catch {
      return { status: "unavailable" };
    }
  };

  return {
    check(manual = false) {
      if (!key) return Promise.resolve(result);
      if (pending) return pending;
      if (!manual && checkedAt !== undefined && now() - checkedAt < checkInterval) return Promise.resolve(result);
      checkedAt = now();
      pending = request().then((next) => { result = next; return next; })
        .finally(() => { pending = undefined; });
      return pending;
    },
    async open(version) {
      if (result.status !== "available" || version !== result.version) {
        throw new Error("No matching OpenBudget release is available.");
      }
      await openExternal(`${repository}/releases/tag/v${version}`);
    },
  };
}

module.exports = { createReleaseChecker };
