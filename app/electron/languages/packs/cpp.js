'use strict'

/**
 * C / C++ language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'cpp',
  displayName: 'C / C++',
  extensions: ['.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.hxx', '.hh'],
  manifests: ['CMakeLists.txt', 'Makefile', 'meson.build', 'compile_commands.json'],
  lockfiles: {
    'CMakePresets.json': 'cmake',
    'meson.build': 'meson',
  },
  monorepoMarkers: [],
  toolchain: {
    test: ['ctest --no-tests=error --output-on-failure', 'make test'],
    // clang-tidy requires source paths / compile_commands.json; leave default empty instead of running a guaranteed-failing bare command.
    lint: [],
    format: ['clang-format -i'],
    typecheck: ['cmake --build build'],
    build: ['cmake --build build', 'ninja -C build', 'make'],
  },
  testPath: 'tests/test_{name}.cpp',
  lsp: {
    languageIds: {
      '.c': 'c',
      '.h': 'c',
      '.cpp': 'cpp',
      '.cc': 'cpp',
      '.cxx': 'cpp',
      '.hpp': 'cpp',
      '.hxx': 'cpp',
      '.hh': 'cpp',
    },
    servers: [
      {
        command: 'clangd',
        args: [],
        installHint: 'Install LLVM/clangd and add it to PATH',
      },
    ],
    rootMarkers: ['compile_commands.json', 'CMakeLists.txt', 'meson.build'],
  },
  sandbox: {
    allow: ['cmake', 'ctest', 'ninja', 'make', 'clang-tidy', 'clang-format', 'clangd'],
    wrappers: {},
    dangerous: [],
  },
  trust: {
    benignPatterns: [
      /^\s*ctest\b/i,
      /^\s*clang-tidy\b/i,
    ],
  },
  capability: {
    installPrefixes: ['vcpkg install', 'conan install'],
    testRunnerKeys: ['ctest', 'make test'],
  },
  symbols: { extractor: 'extractC', treeSitter: 'cpp' },
  promptHints: [
    '- Prefer out-of-source CMake builds (`cmake -B build && cmake --build build`) and `ctest --output-on-failure`.',
    '- Ensure `compile_commands.json` exists for accurate `clangd` / `clang-tidy` diagnostics.',
    '- Keep header guards or `#pragma once` consistent across `.h`/`.hpp` files.',
  ].join('\n'),
})
