# Releasing OpenBudget

Prepare release assets from the same verified revision. Stable product clients
and the server use the same application version, starting with `0.1.0`, and
share the `/api/v1` compatibility baseline. Follow the installation and
acceptance instructions for [Electron](../desktop/README.md),
[Android](../android/README.md), and [iOS](../ios/README.md).

## Assets

For the first release, gather the macOS ARM64 DMG, Windows x64 NSIS installer,
Linux x64 AppImage, signed Android APK, and ZIP of the iOS Simulator app. Label
the iOS archive for the Simulator in the release notes. Use the normal platform
signing credentials through the local environment or toolchain. The Android
APK must retain a consistent signing identity across versions. Keep the iOS
Simulator archive separate from device distribution.

Before publishing, verify installed startup, workspace recovery, and
the update release page on each advertised platform. Include SHA-256 checksums
for the final files. Publish manually in
[GitHub Releases](https://github.com/kristallzero/openbudget/releases) with a
stable tag such as `v0.1.0` after verification and approval.

## Update manifests

Attach an asset named `openbudget-update.json` to each stable release with
the release version and only the platforms that have a matching asset. For
example, a release with all first-release desktop and Android installers uses:

```json
{
  "version": "0.1.0",
  "platforms": ["macos-arm64", "windows-x64", "linux-x64", "android"]
}
```

Desktop and Android request the public asset using the latest stable release
link. Each client compares its installed version, filters by platform, and
opens the versioned GitHub release page on request. Dismissing a notice affects
that version's banner on the device. The release remains accessible from
Settings. iOS shows its installed version in Settings.

The web build writes `app-version.json` for that installation. Finish deploying
the assets before switching the active build and manifest together. Keep the
manifest uncached. A browser on an older build offers an explicit reload.

For a local check, build web twice with different `OPENBUDGET_BUILD_ID` values
into two disposable directories. Start Vite Preview on the first directory and
sign into a test budget. Copy the second build into the served directory,
return to the old tab, and confirm the update notice. Verify that continuing
editing retains the draft and that explicit reload opens the second build.
The desktop and Android check tests model published, unchanged, unavailable
and unsupported-platform responses without publishing a release.
