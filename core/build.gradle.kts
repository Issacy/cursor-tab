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
        commonTest.dependencies { implementation(kotlin("test")) }
    }
}
