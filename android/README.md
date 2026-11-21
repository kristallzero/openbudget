# OpenBudget for Android

The native Android client uses Kotlin and Jetpack Compose Material 3. It
starts with a guest budget stored on the device. Link an OpenBudget server
from the sign-in screen to synchronize with the web and desktop clients.

## Build and test

Install Android SDK 35 and configure the JDK and SDK paths in Android Studio or
in the environment. Use the included Gradle Wrapper from the repository root.

```sh
./android/gradlew -p android :app:assembleDebug
./android/gradlew -p android :app:testDebugUnitTest :app:connectedDebugAndroidTest
```

The debug build can use an OpenBudget server on the computer through an
Android Debug Bridge reverse port. For example, point the app at
`http://127.0.0.1:8088` after running `adb reverse tcp:8088 tcp:8088`.
Release builds require HTTPS. The server needs the current database
migrations for the change feed and reporting-currency synchronization.

See the [implementation and acceptance plan](../docs/android-plan.md).
