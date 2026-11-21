# OpenBudget Desktop

The Electron application bundles the shared OpenBudget interface. It opens a
local budget on first launch. Sign in to an OpenBudget server to synchronize
with other devices. The default address is
`http://localhost:8088`. Use **Enter a custom server address** on the sign-in screen for
another installation. Remote installations require HTTPS.

## Run locally

From the repository root:

```sh
npm ci --prefix web
npm ci --prefix desktop
npm --prefix desktop run build:web
npm --prefix desktop start
```

Set `OPENBUDGET_DEFAULT_SERVER` to use another default address for a local run
or packaged build. Local validation can use an isolated Electron profile:

```sh
OPENBUDGET_DESKTOP_PROFILE=/tmp/openbudget-desktop-test \
OPENBUDGET_DEFAULT_SERVER=http://localhost:18088 \
npm --prefix desktop start
```

Electron stores the offline budget and queue in its user-data directory,
encrypted through the operating system's secure storage. Unlock Keychain on
macOS or use Secret Service/KWallet on Linux. Windows uses DPAPI.

## Build desktop packages

```sh
npm --prefix desktop test
npm --prefix desktop run pack
npm --prefix desktop run dist
```

`pack` produces an unpacked application. `dist` builds installers in
`desktop/release/`. The configured formats are macOS DMG and ZIP, Windows
NSIS, and Linux AppImage. Build and verify on each target operating system.
Distribution signing and notarization use the standard electron-builder
credentials for that platform.
