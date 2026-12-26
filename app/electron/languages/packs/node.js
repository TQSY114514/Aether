'use strict'

/**
 * Node.js / TypeScript language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'node',
  displayName: 'JavaScript / TypeScript',
  extensions: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'],
  manifests: ['package.json'],
  // Priority order matters: pnpm > yarn > bun > npm
  lockfiles: {
    'pnpm-lock.yaml': 'pnpm',
    'yarn.lock': 'yarn',
    'bun.lockb': 'bun',
    'bun.lock': 'bun',
    'package-lock.json': 'npm',
  },
  monorepoMarkers: ['pnpm-workspace.yaml', 'lerna.json', 'turbo.json', 'nx.json'],
  toolchain: {
    test: ['pnpm test', 'yarn test', 'bun test', 'npm test', 'npm run test'],
    lint: ['pnpm run lint', 'yarn lint', 'bun run lint', 'npm run lint'],
    format: ['pnpm run format', 'npm run format', 'prettier --write .'],
    typecheck: ['pnpm exec tsc --noEmit', 'yarn tsc --noEmit', 'npx tsc --noEmit'],
    build: ['pnpm run build', 'yarn build', 'bun run build', 'npm run build'],
  },
  testPath: 'test/{name}.test.js',
  testPathTs: 'test/{name}.test.ts',
  lsp: {
    languageIds: {
      '.js': 'javascript',
      '.jsx': 'javascriptreact',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
      '.ts': 'typescript',
      '.tsx': 'typescriptreact',
      '.mts': 'typescript',
      '.cts': 'typescript',
    },
    servers: [
      {
        command: 'typescript-language-server',
        args: ['--stdio'],
        installHint: 'npm i -g typescript-language-server typescript',
      },
    ],
    rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
  },
  sandbox: {
    allow: ['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun'],
    wrappers: {
      pnpm: { subcommandPrefix: ['exec'], allowedTargets: ['tsc', 'vitest', 'jest', 'eslint', 'prettier', 'tsx'] },
      yarn: { subcommandPrefix: ['exec'], allowedTargets: ['tsc', 'vitest', 'jest', 'eslint', 'prettier', 'tsx'] },
    },
    dangerous: [
      { re: /\b(?:npm|pnpm|yarn)\s+publish\b/i, msg: 'package publish command is blocked by sandbox' },
      { re: /\bnpm\s+unpublish\b/i, msg: 'npm unpublish is blocked by sandbox' },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*(?:npm|pnpm|yarn)\s+(?:test|run\s+\S+)/i,
      /^\s*bun\s+(?:test|run\s+\S+)/i,
      /^\s*npx\s+(?:vitest|jest|tsc)\b/i,
    ],
  },
  capability: {
    installPrefixes: ['npm install', 'npm i ', 'pnpm add', 'pnpm install', 'yarn add', 'bun add', 'bun install'],
    testRunnerKeys: ['npm test', 'npm run test', 'pnpm test', 'yarn test', 'bun test', 'vitest'],
  },
  symbols: { extractor: 'extractJS', treeSitter: 'typescript' },
  promptHints: [
    '- Prefer the workspace lockfile manager (pnpm / yarn / bun / npm) over assuming npm.',
    '- Inspect package.json scripts before invoking `run lint` or `run build`.',
    '- For TypeScript projects, run `tsc --noEmit` alongside unit tests when types change.',
  ].join('\n'),
})
