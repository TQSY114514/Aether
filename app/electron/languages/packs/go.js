'use strict'

/**
 * Go language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'go',
  displayName: 'Go',
  extensions: ['.go'],
  manifests: ['go.mod', 'go.work'],
  lockfiles: {
    'go.sum': 'go',
  },
  monorepoMarkers: ['go.work'],
  toolchain: {
    test: ['go test ./...'],
    // Note: golint is deprecated; use go vet (or staticcheck when installed).
    lint: ['go vet ./...', 'staticcheck ./...'],
    format: ['gofmt -w .'],
    typecheck: ['go vet ./...'],
    build: ['go build ./...'],
  },
  testPath: '{name}_test.go',
  lsp: {
    languageIds: {
      '.go': 'go',
    },
    servers: [
      {
        command: 'gopls',
        args: [],
        installHint: 'go install golang.org/x/tools/gopls@latest',
      },
    ],
    rootMarkers: ['go.work', 'go.mod'],
  },
  sandbox: {
    allow: ['go', 'gofmt', 'staticcheck'],
    wrappers: {},
    dangerous: [
      { re: /\bgo\s+clean\s+-modcache\b/i, msg: 'go clean -modcache is blocked by sandbox' },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*go\s+(?:test|vet|build|list|version)\b/i,
      /^\s*staticcheck\b/i,
    ],
  },
  capability: {
    installPrefixes: ['go install', 'go get'],
    testRunnerKeys: ['go test', 'go vet'],
  },
  symbols: { extractor: 'extractGo', treeSitter: 'go' },
  promptHints: [
    '- Use `go test ./...` and `go vet ./...` (`golint` is deprecated and removed).',
    '- Keep tests colocated as `*_test.go` in the same package.',
    '- In multi-module workspaces with `go.work`, run commands from the module dir containing `go.mod`.',
  ].join('\n'),
})
