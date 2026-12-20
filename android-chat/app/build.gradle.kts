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
        versionCode = 19
        versionName = ompChatVersion.get()
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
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

androidComponents.onVariants(androidComponents.selector().withBuildType("debug")) { variant ->
    val exportApk = tasks.register<Copy>("exportDebugApk") {
        val apkName = "omp-chat-${variant.outputs.single().versionName.get()}.apk"
        inputs.property("apkName", apkName)
        from(variant.artifacts.get(SingleArtifact.APK)) {
            include("*.apk")
            rename { apkName }
        }
        into(rootProject.layout.buildDirectory)
    }
    tasks.matching { it.name == "assembleDebug" }.configureEach {
        finalizedBy(exportApk)
    }
}

dependencies {
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
