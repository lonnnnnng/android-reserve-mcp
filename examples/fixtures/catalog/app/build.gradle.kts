plugins { id("com.android.application") }
android {
    namespace = "dev.androidreserve.catalog"
    compileSdk = 36
    defaultConfig { applicationId = "dev.androidreserve.catalog"; minSdk = 24; targetSdk = 36; versionCode = 1; versionName = "1.0" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildTypes { getByName("release") { isMinifyEnabled = true; signingConfig = signingConfigs.getByName("debug"); proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro") } }
}
