// ---------------------------------------------------------------------------
// mca-rcc — pure-Java Fabric client mod, retargeted to Minecraft 26.3.
//
// 26.x uses Mojang official mappings (Yarn + Intermediary were discontinued
// after 1.21.11), so this build uses the NON-remapping Loom plugin
// (net.fabricmc.fabric-loom). Consequences vs the old yarn setup:
//   - the game ships with Mojang names, so no mappings dependency is needed
//   - fabric-loader / fabric-api use plain implementation(), not modImplementation()
//   - the packaged artifact is `jar`, not `remapJar`; include() still works
//     and its jar-in-jar deps are attached to `jar`.
// Requires JDK 25 and Gradle 9.4+.
// ---------------------------------------------------------------------------

plugins {
    id("net.fabricmc.fabric-loom") version "1.17.16"
    java
}

base { archivesName = property("archives_base_name") as String }
version = property("mod_version") as String
group = property("maven_group") as String

repositories {
    maven("https://maven.fabricmc.net/")
    maven("https://libraries.minecraft.net/")
    mavenCentral()
    exclusiveContent {
        forRepository {
            ivy {
                name = "BaritoneReleases"
                url = uri("https://github.com/cabaletta/baritone/releases/download")
                patternLayout { artifact("v[revision]/[artifact]-[revision].[ext]") }
                metadataSources { artifact() }
            }
        }
        filter { includeModule("baritone", "baritone-api") }
    }
}

dependencies {
    // 26.x Minecraft ships unobfuscated (Mojang names + parameter names baked
    // in), so the non-remapping Loom plugin needs no mappings() declaration.
    minecraft("com.mojang:minecraft:${property("minecraft_version")}")
    implementation("net.fabricmc:fabric-loader:${property("loader_version")}")
    implementation("net.fabricmc.fabric-api:fabric-api:${property("fabric_version")}")

    // Compile against the public SDK. The optional Fabric mod supplies it at runtime.
    compileOnly("baritone:baritone-api:1.20.0")

    // Jackson for JSON. include() is non-transitive so list each artifact.
    implementation("com.fasterxml.jackson.core:jackson-databind:2.17.2")
    include("com.fasterxml.jackson.core:jackson-databind:2.17.2")
    include("com.fasterxml.jackson.core:jackson-core:2.17.2")
    include("com.fasterxml.jackson.core:jackson-annotations:2.17.2")

    // Luaj — small (~500 KB), pure-Java Lua 5.2 interpreter. Chosen over
    // standalone Nashorn (Nashorn was removed from the JDK in 15+; the standalone
    // artifact is larger and JS is off-theme) and GraalVM JS (tens of MB). Pure
    // Java means it runs on stock JDK 17 with no ScriptEngineManager dependency,
    // and Lua matches this project's CC/Lua heritage. Single jar, no transitives.
    implementation("org.luaj:luaj-jse:3.0.1")
    include("org.luaj:luaj-jse:3.0.1")

    testImplementation("org.junit.jupiter:junit-jupiter:5.11.3")
    // Gradle 9 no longer bundles the JUnit Platform launcher — declare it.
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

// 26.x runs on Java 25.
java { toolchain { languageVersion = JavaLanguageVersion.of(25) } }

tasks.test { useJUnitPlatform() }

// ---------------------------------------------------------------------------
// Generate the bundled OpenRPC schema inside this project's build directory.
// ---------------------------------------------------------------------------
val openRpcDirectory = layout.buildDirectory.dir("generated/openrpc")
val generateOpenRpc = tasks.register<JavaExec>("generateOpenRpc") {
    description = "Generate the bridge's bundled OpenRPC schema."
    group = "build"
    classpath = sourceSets["main"].compileClasspath +
            files(tasks.named("compileJava").get().outputs.files)
    mainClass.set("com.btone.c.schema.Schema")
    val out = openRpcDirectory.get().file("btone-openrpc.json").asFile
    args(out.absolutePath)
    inputs.files(sourceSets["main"].java.srcDirs.flatMap {
        fileTree(it).matching { include("**/schema/**") }
    })
    outputs.file(out)
    dependsOn("compileJava")
}

sourceSets["main"].resources.srcDir(openRpcDirectory)
tasks.named<ProcessResources>("processResources") {
    dependsOn(generateOpenRpc)
    // Expand ${version} in fabric.mod.json only. Scoped by filesMatching so
    // the OpenRPC JSON's `$ref` tokens are left untouched.
    inputs.property("version", project.version)
    filesMatching("fabric.mod.json") {
        expand("version" to project.version)
    }
}
