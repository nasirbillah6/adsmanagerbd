plugins {
    id("com.android.application")
}

android {
    namespace = "com.adsmanagerbd.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.adsmanagerbd.app"
        minSdk = 24
        targetSdk = 34
        versionCode = 8217
        versionName = "82.17.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            applicationIdSuffix = ""
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(platform("org.jetbrains.kotlin:kotlin-bom:1.9.24"))
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity:1.9.1")
    implementation("androidx.webkit:webkit:1.11.0")
}
