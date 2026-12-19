plugins {
    kotlin("multiplatform") version "2.4.10"
}

kotlin {
    jvm()
    js {
        nodejs()
        useCommonJs()
        binaries.library()
        generateTypeScriptDefinitions()
    }
    sourceSets {
        jvmMain.dependencies { implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2") }
        commonTest.dependencies { implementation(kotlin("test")) }
    }
}
