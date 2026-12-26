'use strict'

/**
 * Rust language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'rust',
  displayName: 'Rust',
  extensions: ['.rs'],
  manifests: ['Cargo.toml'],
  lockfiles: {
    'Cargo.lock': 'cargo',
  },
  monorepoMarkers: [],
  toolchain: {
    test: ['cargo test'],
    lint: ['cargo clippy'],
    format: ['cargo fmt'],
    typecheck: ['cargo check'],
    build: ['cargo build'],
  },
  testPath: 'tests/{name}.rs',
  lsp: {
    languageIds: {
      '.rs': 'rust',
    },
    servers: [
      {
        command: 'rust-analyzer',
        args: [],
        installHint: 'rustup component add rust-analyzer',
      },
    ],
    rootMarkers: ['Cargo.toml'],
  },
  sandbox: {
    allow: ['cargo', 'rustc'],
    wrappers: {},
    dangerous: [
      { re: /\bcargo\s+publish\b/i, msg: 'cargo publish is blocked by sandbox' },
      { re: /\bcargo\s+yank\b/i, msg: 'cargo yank is blocked by sandbox' },
      { re: /\bcargo\s+owner\b/i, msg: 'cargo owner is blocked by sandbox' },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*cargo\s+(?:test|check|build|clippy)\b/i,
    ],
  },
  capability: {
    installPrefixes: ['cargo install', 'cargo add'],
    testRunnerKeys: ['cargo test', 'cargo check', 'cargo clippy'],
  },
  symbols: { extractor: 'extractRust', treeSitter: 'rust' },
  promptHints: [
    '- Use `cargo check` for fast type verification, `cargo test` for tests, and `cargo clippy` for lint.',
    '- In Cargo workspaces, scope commands with `-p <crate>` when only one member changed.',
    '- Integration tests live in `tests/*.rs`; unit tests live in `#[cfg(test)] mod tests`.',
  ].join('\n'),
})
