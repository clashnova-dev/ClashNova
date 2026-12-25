import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val releaseKeyFile = rootProject.file("key.properties")
val releaseKey = Properties().apply {
    if (releaseKeyFile.exists()) releaseKeyFile.inputStream().use { load(it) }
}

android {
    namespace = "dev.airport.airport_mobile"
    compileSdk = 36
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }

    defaultConfig {
        applicationId = "dev.airport.airport_mobile"
        minSdk = 26
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        // 拆包时由 Flutter 的 splits 决定 ABI（arm64-v8a、armeabi-v7a、x86_64）。
        // 这时再写 ndk.abiFilters，AGP 会直接拒绝配置。
        // 不拆包时默认只留 arm64；模拟器或老 32 位机用 -PairportIncludeAbis=... 覆盖。
        if ((project.findProperty("split-per-abi") as String?)?.toBoolean() != true) {
            ndk {
                abiFilters.clear()
                abiFilters += (project.findProperty("airportIncludeAbis") as String?)
                    ?.split(',')
                    ?.map { it.trim() }
                    ?.filter { it.isNotEmpty() }
                    ?: listOf("arm64-v8a")
            }
        }
    }

    signingConfigs {
        if (releaseKeyFile.exists()) {
            create("release") {
                fun required(name: String) = releaseKey.getProperty(name)
                    ?.takeIf { it.isNotBlank() }
                    ?: throw GradleException("Missing release signing property: $name")
                keyAlias = required("keyAlias")
                keyPassword = required("keyPassword")
                storeFile = file(required("storeFile"))
                storePassword = required("storePassword")
            }
        }
    }

    buildTypes {
        release {
            // Without a private release key, build unsigned for validation.
            // Never silently ship a publicly reproducible debug identity.
            signingConfig = if (releaseKeyFile.exists()) signingConfigs.getByName("release") else null
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

// AGP 9 new DSL: Kotlin JVM target is configured via the Kotlin compilerOptions.
kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
}

flutter {
    source = "../.."
}

// 打包命令没有 --split-per-abi 时，Flutter 结束后仍会找 app-release.apk。
// 三个架构包已经生成后，放一个空文件让命令成功退出。收集脚本会删掉它，不会把它当安装包。
tasks.configureEach {
    if (name == "assembleRelease" && (project.findProperty("split-per-abi") as String?)?.toBoolean() == true) {
        doLast {
            val outDir = layout.buildDirectory.dir("outputs/flutter-apk").get().asFile
            val splits = listOf("arm64-v8a", "armeabi-v7a", "x86_64").map { abi ->
                outDir.resolve("app-$abi-release.apk")
            }
            check(splits.all { it.isFile && it.length() > 0L }) {
                "Expected one release APK for each ABI in ${outDir.path}"
            }
            outDir.resolve("app-release.apk").writeBytes(ByteArray(0))
        }
    }
}
