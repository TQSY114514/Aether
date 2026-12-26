'use strict'

/**
 * PHP language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'php',
  displayName: 'PHP',
  extensions: ['.php', '.phtml'],
  manifests: ['composer.json'],
  lockfiles: {
    'composer.lock': 'composer',
  },
  monorepoMarkers: [],
  toolchain: {
    test: ['composer test', './vendor/bin/phpunit', 'phpunit'],
    lint: ['composer lint', './vendor/bin/phpstan analyse', 'php -l'],
    format: ['./vendor/bin/php-cs-fixer fix', './vendor/bin/pint'],
    typecheck: ['./vendor/bin/phpstan analyse', './vendor/bin/psalm'],
    build: [],
  },
  testPath: 'tests/{name}Test.php',
  lsp: {
    languageIds: {
      '.php': 'php',
      '.phtml': 'php',
    },
    servers: [
      {
        command: 'intelephense',
        args: ['--stdio'],
        installHint: 'npm i -g intelephense',
      },
      {
        command: 'phpactor',
        args: ['language-server'],
        installHint: 'Install phpactor and add it to PATH',
      },
    ],
    rootMarkers: ['composer.json'],
  },
  sandbox: {
    allow: ['php', 'composer', 'phpunit', 'phpstan'],
    wrappers: {},
    dangerous: [],
  },
  trust: {
    benignPatterns: [
      /^\s*(?:\.\/vendor\/bin\/)?(?:phpunit|phpstan\s+analyse|psalm)\b/i,
      /^\s*composer\s+(?:test|lint)\b/i,
      /^\s*php\s+-l\b/i,
    ],
  },
  capability: {
    installPrefixes: ['composer require', 'composer install'],
    testRunnerKeys: ['composer test', 'phpunit'],
  },
  symbols: { extractor: 'extractPHP', treeSitter: 'php' },
  promptHints: [
    '- Prefer project-local binaries in `vendor/bin/` or Composer scripts (`composer test`).',
    '- Use `php -l <file>` as a fast syntax check when PHPStan/Psalm is unavailable.',
    '- Follow PSR-4 autoload namespaces declared in `composer.json`.',
  ].join('\n'),
})
