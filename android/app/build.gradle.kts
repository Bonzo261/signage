plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Versie uit de CI (VERSION_NAME/VERSION_CODE), anders een ontwikkelversie.
val appVersionName = System.getenv("VERSION_NAME") ?: "0.1.0-dev"
val appVersionCode = (System.getenv("VERSION_CODE") ?: "1").toInt()

android {
    namespace = "nl.dialoop.speler"
    compileSdk = 35

    defaultConfig {
        applicationId = "nl.dialoop.speler"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
    }

    signingConfigs {
        create("release") {
            // Eigen sleutel via omgevingsvariabelen (GitHub-secrets), anders de testsleutel uit de repo.
            // Let op: een app met een andere sleutel kan niet over de oude heen worden bijgewerkt.
            val ownKeystore = System.getenv("ANDROID_KEYSTORE_FILE")
            if (!ownKeystore.isNullOrBlank()) {
                storeFile = file(ownKeystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            } else {
                storeFile = file("dialoop-test.keystore")
                storePassword = "dialoop-test"
                keyAlias = "dialoop"
                keyPassword = "dialoop-test"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        // Een speler is geen gewone app (startscherm, schermvullend, eigen updates): niet bouwen laten stoppen.
        abortOnError = false
    }
}

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
