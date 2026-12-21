import com.android.build.api.artifact.SingleArtifact
import groovy.json.JsonSlurper

plugins {
    id("com.android.application") version "8.13.2"
    id("org.jetbrains.kotlin.android") version "2.2.10"
}

val webAssets = rootProject.layout.buildDirectory.dir("web")
val productManifest = providers.fileContents(rootProject.layout.projectDirectory.file("../package.json"))
val ompChatVersion = productManifest.asText.map { text ->
    val versions = (JsonSlurper().parseText(text) as Map<*, *>)["productVersions"] as? Map<*, *>
    requireNotNull(versions?.get("omp-chat") as? String) { "package.json 缺少 productVersions.omp-chat" }
}

val releaseSigningValues = listOf(
    "OMP_ANDROID_RELEASE_STORE_FILE",
    "OMP_ANDROID_RELEASE_STORE_PASSWORD",
    "OMP_ANDROID_RELEASE_KEY_ALIAS",
    "OMP_ANDROID_RELEASE_KEY_PASSWORD",
).associateWith { providers.environmentVariable(it).orNull?.takeUnless(String::isBlank) }
val missingReleaseSigning = releaseSigningValues.filterValues { it == null }.keys
val checkReleaseSigning by tasks.registering {
    doLast {
        // 正式包缺少签名配置时必须失败；不能沿用调试证书或输出无签名包。
        check(missingReleaseSigning.isEmpty()) {
            "OMP Chat ${ompChatVersion.get()} Release 签名配置缺失：${missingReleaseSigning.joinToString()}"
        }
    }
}

val buildChatWeb by tasks.registering(Exec::class) {
    workingDir(rootProject.file("web"))
    commandLine("bun", "--bun", "../../node_modules/vite/bin/vite.js", "build")
}

android {
    namespace = "com.zcode.chat"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.zcode.chat"
        minSdk = 24
        targetSdk = 36
        versionCode = 20
        versionName = ompChatVersion.get()
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    val releaseSigning = if (missingReleaseSigning.isEmpty()) {
        signingConfigs.create("release") {
            storeFile = file(releaseSigningValues.getValue("OMP_ANDROID_RELEASE_STORE_FILE")!!)
            storePassword = releaseSigningValues.getValue("OMP_ANDROID_RELEASE_STORE_PASSWORD")
            keyAlias = releaseSigningValues.getValue("OMP_ANDROID_RELEASE_KEY_ALIAS")
            keyPassword = releaseSigningValues.getValue("OMP_ANDROID_RELEASE_KEY_PASSWORD")
        }
    } else null

    buildTypes {
        getByName("release").signingConfig = releaseSigning
        create("e2e") {
            initWith(getByName("debug"))
            // 模拟器的回归包与正常安装隔离，不覆盖用户设置和草稿。
            applicationIdSuffix = ".e2e"
        }
    }

    sourceSets.getByName("main").assets.srcDir(webAssets)
}

kotlin.compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17

tasks.named("preBuild") {
    dependsOn(buildChatWeb)
}

tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    dependsOn(checkReleaseSigning)
}

androidComponents.onVariants { variant ->
    val suffix = when (variant.buildType) {
        "debug" -> ""
        "release" -> "-release"
        else -> return@onVariants
    }
    val variantTaskName = variant.name.replaceFirstChar { it.uppercaseChar() }
    val exportApk = tasks.register<Copy>("export${variantTaskName}Apk") {
        val apkName = "omp-chat-${variant.outputs.single().versionName.get()}$suffix.apk"
        inputs.property("apkName", apkName)
        from(variant.artifacts.get(SingleArtifact.APK)) {
            include("app-${variant.name}.apk")
            rename { apkName }
        }
        into(rootProject.layout.buildDirectory)
    }
    tasks.matching { it.name == "assemble$variantTaskName" }.configureEach {
        finalizedBy(exportApk)
    }
}

dependencies {
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
