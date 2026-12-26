'use strict'

/**
 * Java / Kotlin language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'java',
  displayName: 'Java / Kotlin',
  extensions: ['.java', '.kt', '.kts'],
  manifests: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'],
  lockfiles: {
    'gradle.lockfile': 'gradle',
    'pom.xml': 'maven',
    'build.gradle.kts': 'gradle',
    'build.gradle': 'gradle',
  },
  monorepoMarkers: ['settings.gradle', 'settings.gradle.kts'],
  toolchain: {
    test: ['mvn test', 'gradle test', './gradlew test'],
    lint: ['mvn checkstyle:check', 'gradle check', './gradlew check'],
    format: ['mvn spotless:apply', 'gradle spotlessApply'],
    typecheck: ['mvn test-compile', 'gradle compileTestJava'],
    build: ['mvn package -DskipTests', 'gradle build -x test'],
  },
  testPath: 'src/test/java/{name}Test.java',
  lsp: {
    languageIds: {
      '.java': 'java',
      '.kt': 'kotlin',
      '.kts': 'kotlin',
    },
    servers: [
      {
        command: 'jdtls',
        args: [],
        installHint: 'Install Eclipse JDT Language Server and add jdtls to PATH',
      },
      {
        command: 'kotlin-language-server',
        args: [],
        installHint: 'Install kotlin-language-server and add it to PATH',
      },
    ],
    rootMarkers: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle'],
  },
  sandbox: {
    allow: ['mvn', 'gradle', 'gradlew', 'java', 'javac'],
    wrappers: {},
    dangerous: [
      { re: /\bmvn\s+(?:[^\n]*\s)?deploy\b/i, msg: 'mvn deploy is blocked by sandbox' },
      { re: /\bmvn\s+(?:[^\n]*\s)?release:(?:prepare|perform)\b/i, msg: 'mvn release is blocked by sandbox' },
      { re: /\bgradle(?:w)?\s+(?:[^\n]*\s)?publish[a-z0-9_:-]*\b/i, msg: 'gradle publish is blocked by sandbox' },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*mvn\s+(?:test|test-compile|checkstyle:check|compile)\b/i,
      /^\s*(?:\.\/)?gradlew?\s+(?:test|check|compileJava|compileTestJava)\b/i,
    ],
  },
  capability: {
    installPrefixes: ['mvn dependency:resolve', 'mvn install'],
    testRunnerKeys: ['mvn test', 'gradle test', './gradlew test'],
  },
  symbols: { extractor: 'extractJava', treeSitter: 'java' },
  promptHints: [
    '- Prefer Maven (`mvn test`) for `pom.xml` projects and Gradle (`gradle test` / `gradlew test`) for `build.gradle*`.',
    '- On Windows, `mvn`/`gradle` are often `.cmd`/`.bat` shims; prefer resolved shim execution.',
    '- In multi-module Maven/Gradle builds, target the changed module (`-pl <mod>` or `:<mod>:test`).',
  ].join('\n'),
})
