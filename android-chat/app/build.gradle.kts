import com.android.build.api.artifact.SingleArtifact

plugins {
    id("com.android.application") version "8.13.2"
    id("org.jetbrains.kotlin.android") version "2.2.10"
}

val webAssets = rootProject.layout.buildDirectory.dir("web")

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
        versionCode = 1
        versionName = "0.1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets.getByName("main").assets.srcDir(webAssets)
}

kotlin.compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17

tasks.named("preBuild") {
    dependsOn(buildChatWeb)
}

androidComponents.onVariants(androidComponents.selector().withBuildType("debug")) { variant ->
    val exportApk = tasks.register<Copy>("exportDebugApk") {
        from(variant.artifacts.get(SingleArtifact.APK)) {
            include("*.apk")
            rename { "omp.apk" }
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
