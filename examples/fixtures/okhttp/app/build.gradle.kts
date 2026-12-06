plugins { id("com.android.application") }
android {
    namespace = "dev.androidreserve.network"
    compileSdk = 36
    defaultConfig { applicationId = "dev.androidreserve.network"; minSdk = 24; targetSdk = 36; versionCode = 1; versionName = "1.0" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildTypes { getByName("release") { isMinifyEnabled = true; signingConfig = signingConfigs.getByName("debug"); proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro") } }
}
dependencies { implementation("com.squareup.okhttp3:okhttp:4.12.0") }
