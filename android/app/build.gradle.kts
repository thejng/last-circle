plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.lastcircle.app"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.lastcircle.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 2
        versionName = "1.1"
        buildConfigField("String", "SITE", "\"https://hide-and-seek-cxf9.onrender.com\"")
        // The web client of the Firebase project. It is public: the website shows it to every visitor.
        buildConfigField("String", "GOOGLE_CLIENT_ID", "\"156290621214-fm73ecmvb5d9kp4l72dk3nidbjiaql9g.apps.googleusercontent.com\"")
    }
    buildTypes {
        debug {
            // Tests run against a server on the computer, reached with: adb reverse tcp:3000 tcp:3000
            buildConfigField("String", "SITE", "\"http://localhost:3000\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

dependencies {
    implementation("androidx.activity:activity-ktx:1.11.0")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.google.android.gms:play-services-location:21.3.0")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
}
