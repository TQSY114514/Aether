'use strict'

/**
 * Ruby language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'ruby',
  displayName: 'Ruby',
  extensions: ['.rb', '.rake'],
  manifests: ['Gemfile', 'Rakefile'],
  lockfiles: {
    'Gemfile.lock': 'bundler',
  },
  monorepoMarkers: [],
  toolchain: {
    test: ['bundle exec rspec', 'bundle exec rake test', 'rspec'],
    lint: ['bundle exec rubocop', 'rubocop'],
    format: ['bundle exec rubocop -A', 'rubocop -A'],
    typecheck: ['bundle exec srb tc'],
    build: [],
  },
  testPath: 'spec/{name}_spec.rb',
  lsp: {
    languageIds: {
      '.rb': 'ruby',
      '.rake': 'ruby',
    },
    servers: [
      {
        command: 'solargraph',
        args: ['stdio'],
        installHint: 'gem install solargraph',
      },
    ],
    rootMarkers: ['Gemfile', '.solargraph.yml'],
  },
  sandbox: {
    allow: ['ruby', 'bundle', 'gem', 'rspec', 'rubocop', 'rake'],
    // Recursive validation prevents `bundle exec <arbitrary-command>` bypasses.
    wrappers: {
      bundle: {
        subcommandPrefix: ['exec'],
        allowedTargets: ['rspec', 'rake', 'rubocop', 'srb', 'ruby'],
      },
    },
    dangerous: [
      { re: /\bgem\s+push\b/i, msg: 'gem push is blocked by sandbox' },
      { re: /\bgem\s+yank\b/i, msg: 'gem yank is blocked by sandbox' },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*bundle\s+exec\s+(?:rspec|rake\s+test|rubocop|srb\s+tc)\b/i,
      /^\s*(?:rspec|rubocop)\b/i,
    ],
  },
  capability: {
    installPrefixes: ['gem install', 'bundle install', 'bundle add'],
    testRunnerKeys: ['bundle exec rspec', 'bundle exec rake test', 'rspec'],
  },
  symbols: { extractor: 'extractRuby', treeSitter: 'ruby' },
  promptHints: [
    '- Prefer `bundle exec ...` when `Gemfile.lock` is present.',
    '- Default tests use RSpec (`spec/*_spec.rb`) or Minitest (`bundle exec rake test`).',
    '- Default lint is `rubocop`.',
  ].join('\n'),
})
