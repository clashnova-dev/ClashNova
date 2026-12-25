import groovy.json.JsonSlurper
import java.security.MessageDigest
import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/** airport-mobile: the Flutter app whose native code and resources this app uses. */
val mobile: File = rootProject.file("../../../airport-mobile")
val singBox = mobile.resolve("third_party/sing_box/android")

// The reviewed libbox build only, checked as the sing_box plugin checks it.
val libbox = mobile.resolve("build/libbox/libbox.aar")
if (!libbox.isFile) {
    throw GradleException("Build reviewed libbox first: python3 scripts/prepare-libbox.py android")
}
fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    .joinToString("") { "%02x".format(it) }
val buildRecord = Properties().apply {
    mobile.resolve("build/libbox/android-build.properties").inputStream().use { load(it) }
}
for ((name, key) in listOf("go.mod" to "goModSHA256", "go.sum" to "goSumSHA256", "source.json" to "sourceSHA256")) {
    if (sha256(mobile.resolve("native/$name").readBytes()) != buildRecord.getProperty(key)) {
        throw GradleException("Native dependency pins changed; rerun python3 scripts/prepare-libbox.py android")
    }
}
val extensions = listOf("clash_resolve.go", "compat_group.go", "node_delay.go", "rule_cache.go", "socks_tls.go")
    .joinToString(", ", "{", "}") { name ->
        "\"$name\": \"${sha256(mobile.resolve("native/extensions/$name").readBytes())}\""
    }
if (sha256(extensions.toByteArray()) != buildRecord.getProperty("extensionsSHA256")) {
    throw GradleException("Native subscription extensions changed; rerun python3 scripts/prepare-libbox.py android")
}
val libboxHash = mobile.resolve("build/libbox/libbox.aar.sha256").readText().trim().split(" ")[0]
if (sha256(libbox.readBytes()) != libboxHash) {
    throw GradleException("Reviewed libbox checksum mismatch; rebuild native library")
}

// One version for the interface and the package.
val app = JsonSlurper().parse(rootProject.file("../nsh.json")) as Map<*, *>

val releaseKeyFile = rootProject.file("key.properties")
val releaseKey = Properties().apply {
    if (releaseKeyFile.exists()) releaseKeyFile.inputStream().use { load(it) }
}
val splitPerAbi = (project.findProperty("split-per-abi") as String?)?.toBoolean() == true
val abis = (project.findProperty("airportIncludeAbis") as String?)
    ?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }
    ?: listOf("arm64-v8a")

android {
    namespace = "dev.airport.nsh"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.airport.airport_mobile.nsh"
        minSdk = 26
        targetSdk = 36
        versionCode = (app["build"] as Number).toInt()
        versionName = app["version"] as String
        if (!splitPerAbi) ndk { abiFilters += abis }
    }

    if (splitPerAbi) {
        splits {
            abi {
                isEnable = true
                reset()
                include("arm64-v8a", "armeabi-v7a", "x86_64")
                isUniversalApk = false
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }

    signingConfigs {
        if (releaseKeyFile.exists()) {
            create("release") {
                fun required(name: String) = releaseKey.getProperty(name)?.takeIf { it.isNotBlank() }
                    ?: throw GradleException("Missing release signing property: $name")
                keyAlias = required("keyAlias")
                keyPassword = required("keyPassword")
                storeFile = file(required("storeFile"))
                storePassword = required("storePassword")
            }
        }
    }

    buildTypes {
        debug {
            manifestPlaceholders["appLabel"] = "ClashNova NSH"
        }
        release {
            manifestPlaceholders["appLabel"] = "ClashNova"
            // Without a private release key, build unsigned for validation.
            signingConfig = if (releaseKeyFile.exists()) signingConfigs.getByName("release") else null
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    sourceSets {
        getByName("main") {
            // The VPN service and core of the plugin, without its Flutter adapter (excluded below).
            java.srcDirs("src/main/kotlin", singBox.resolve("src/main/kotlin"))
            // The Flutter app's icons, launch theme and backup rules.
            res.srcDirs("src/main/res", mobile.resolve("android/app/src/main/res"))
        }
    }
}

tasks.withType<KotlinCompile>().configureEach {
    exclude("**/sing_box/SingBoxPlugin.kt", "**/sing_box/plugin/StreamHandlers.kt")
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    // Copied from the NSH embed SDK by scripts/build_android.sh.
    debugImplementation(files("libs/nsh-dev.aar"))
    releaseImplementation(files("libs/nsh.aar"))
    implementation(files(libbox))
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    // The camera and reader of the Flutter app's mobile_scanner.
    implementation("androidx.camera:camera-camera2:1.6.1")
    implementation("androidx.camera:camera-lifecycle:1.6.1")
    implementation("com.google.mlkit:barcode-scanning:17.3.0")
    // The lifecycle the camera runs on, at the version the Flutter app resolves to.
    implementation("androidx.lifecycle:lifecycle-runtime:2.10.0")
    constraints {
        implementation("androidx.lifecycle:lifecycle-livedata:2.10.0")
        implementation("androidx.lifecycle:lifecycle-livedata-core:2.10.0")
        implementation("androidx.activity:activity:1.9.0")
        implementation("androidx.fragment:fragment:1.7.1")
        implementation("androidx.exifinterface:exifinterface:1.4.2")
    }
}
