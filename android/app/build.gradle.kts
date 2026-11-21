import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val configuredServer = providers.gradleProperty("openbudgetDefaultServer").map { address ->
    val server = URI(address)
    require(server.scheme == "https" && server.host != null && server.rawUserInfo == null &&
        server.rawQuery == null && server.rawFragment == null && server.rawPath in listOf("", "/") &&
        (server.port == -1 || server.port in 1..65535)) {
        "openbudgetDefaultServer must be an HTTPS origin."
    }
    URI("https", null, server.host, server.port.takeUnless { it == 443 } ?: -1, null, null, null).toASCIIString()
}.orElse("")

android {
    namespace = "io.github.kristallzero.openbudget"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.kristallzero.openbudget"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0-dev"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "CONFIGURED_SERVER", "\"${configuredServer.get()}\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    val compose = platform("androidx.compose:compose-bom:2025.05.01")
    implementation(compose)
    androidTestImplementation(compose)
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
