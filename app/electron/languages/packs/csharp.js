'use strict'

/**
 * C# / .NET language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'csharp',
  displayName: 'C# / .NET',
  extensions: ['.cs', '.csx'],
  manifests: ['Directory.Build.props', 'global.json'],
  manifestExtensions: ['.csproj', '.sln', '.fsproj'],
  lockfiles: {
    'packages.lock.json': 'dotnet',
    'global.json': 'dotnet',
  },
  monorepoMarkers: [],
  toolchain: {
    test: ['dotnet test'],
    lint: ['dotnet format --verify-no-changes'],
    format: ['dotnet format'],
    typecheck: ['dotnet build --no-restore'],
    build: ['dotnet build'],
  },
  testPath: 'tests/{name}Tests.cs',
  lsp: {
    languageIds: {
      '.cs': 'csharp',
      '.csx': 'csharp',
    },
    servers: [
      {
        command: 'csharp-ls',
        args: [],
        installHint: 'dotnet tool install --global csharp-ls',
      },
      {
        command: 'omnisharp',
        args: ['--languageserver'],
        installHint: 'Install OmniSharp and add it to PATH',
      },
    ],
    rootMarkers: ['global.json', 'Directory.Build.props'],
  },
  sandbox: {
    allow: ['dotnet'],
    wrappers: {},
    dangerous: [
      { re: /\bdotnet\s+nuget\s+push\b/i, msg: 'dotnet nuget push is blocked by sandbox' },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*dotnet\s+(?:test|build|restore|format\s+--verify-no-changes)\b/i,
    ],
  },
  capability: {
    installPrefixes: ['dotnet add', 'dotnet tool install'],
    testRunnerKeys: ['dotnet test', 'dotnet build'],
  },
  symbols: { extractor: 'extractCSharp', treeSitter: 'c_sharp' },
  promptHints: [
    '- Use `dotnet test`, `dotnet build`, and `dotnet format --verify-no-changes`.',
    '- In multi-project solutions, target the relevant `.csproj` to keep verification fast.',
    '- Never commit `bin/` or `obj/` build outputs.',
  ].join('\n'),
})
