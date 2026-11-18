import type { Plugin } from "vite";

// A build identity changes even while the development SemVer stays the same.
// Serving this small manifest with no cache enables deliberate web updates.
export function buildVersion(version: string, buildId = process.env.OPENBUDGET_BUILD_ID || new Date().toISOString()): Plugin {
  const manifest = JSON.stringify({ version, build_id: buildId });
  return {
    name: "openbudget-build-version",
    config: () => ({ define: { __OPENBUDGET_VERSION__: JSON.stringify(version), __OPENBUDGET_BUILD_ID__: JSON.stringify(buildId) } }),
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== "/app-version.json") { next(); return; }
        response.setHeader("Content-Type", "application/json");
        response.setHeader("Cache-Control", "no-store");
        response.end(manifest);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "app-version.json", source: manifest });
    },
  };
}
