'use strict'

/**
 * Python language pack.
 * Pure data module — zero dependencies, Electron-free.
 */
module.exports = Object.freeze({
  id: 'python',
  displayName: 'Python',
  extensions: ['.py', '.pyi'],
  manifests: ['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile'],
  // Priority order matters: uv > poetry > pipenv
  lockfiles: {
    'uv.lock': 'uv',
    'poetry.lock': 'poetry',
    'Pipfile.lock': 'pipenv',
  },
  monorepoMarkers: [],
  toolchain: {
    // Plain projects without a lockfile prefer direct pytest/ruff/mypy first;
    // prioritizeByManager() promotes uv/poetry/pipenv when their lockfile exists.
    test: [
      'pytest',
      'python -m pytest',
      'python -m unittest discover',
      'uv run pytest',
      'poetry run pytest',
      'pipenv run pytest',
    ],
    lint: [
      'ruff check',
      'flake8',
      'uv run ruff check',
      'poetry run ruff check',
    ],
    format: [
      'ruff format',
      'black',
      'uv run ruff format',
      'poetry run ruff format',
    ],
    typecheck: [
      'mypy',
      'pyright',
      'uv run mypy',
      'poetry run mypy',
    ],
    build: [],
  },
  testPath: 'tests/test_{name}.py',
  lsp: {
    languageIds: {
      '.py': 'python',
      '.pyi': 'python',
    },
    servers: [
      {
        command: 'pyright-langserver',
        args: ['--stdio'],
        installHint: 'npm i -g pyright',
      },
      {
        command: 'pylsp',
        args: [],
        installHint: 'pip install python-lsp-server',
      },
    ],
    rootMarkers: ['pyproject.toml', 'requirements.txt', 'setup.py'],
  },
  sandbox: {
    allow: ['python', 'python3', 'py', 'pip', 'pip3', 'pytest', 'uv', 'poetry', 'pipenv', 'ruff', 'flake8', 'mypy', 'black', 'pyright'],
    // Wrappers are proxy executors: callers must recursively validate target subcommands.
    wrappers: {
      uv: {
        subcommandPrefix: ['run'],
        allowedTargets: ['pytest', 'ruff', 'mypy', 'pyright', 'black', 'flake8', 'python', 'python3'],
      },
      poetry: {
        subcommandPrefix: ['run'],
        allowedTargets: ['pytest', 'ruff', 'mypy', 'pyright', 'black', 'flake8', 'python', 'python3'],
      },
      pipenv: {
        subcommandPrefix: ['run'],
        allowedTargets: ['pytest', 'ruff', 'mypy', 'pyright', 'black', 'flake8', 'python', 'python3'],
      },
    },
    dangerous: [
      { re: /\btwine\s+upload\b/i, msg: 'twine upload is blocked by sandbox', commands: ['twine'] },
      { re: /\b(?:uv|poetry)\s+publish\b/i, msg: 'python package publish is blocked by sandbox', commands: ['uv', 'poetry'] },
    ],
  },
  trust: {
    benignPatterns: [
      /^\s*(?:uv|poetry|pipenv)\s+run\s+(?:pytest|ruff\s+check|mypy|pyright|flake8)\b/i,
      /^\s*(?:pytest|ruff\s+check|mypy|pyright|flake8)\b/i,
      /^\s*python3?\s+-m\s+(?:pytest|unittest)\b/i,
    ],
  },
  capability: {
    installPrefixes: ['pip install', 'pip3 install', 'python -m pip install', 'python3 -m pip install', 'py -m pip install', 'uv add', 'uv pip install', 'poetry add', 'poetry install', 'pipenv install'],
    // Keep approval preset keys strictly scoped to pytest — never whole wrapper prefixes.
    testRunnerKeys: ['pytest', 'uv run pytest', 'poetry run pytest', 'pipenv run pytest'],
  },
  symbols: { extractor: 'extractPY', treeSitter: 'python' },
  promptHints: [
    '- Prefer the project env runner implied by lockfiles (`uv run` / `poetry run` / `pipenv run`).',
    '- On Windows, `pytest` / `ruff` / `poetry` may be `.cmd` shims or venv scripts; prefer `python -m pytest` if bare command is missing.',
    '- Default lint is `ruff check` (fallback `flake8`).',
  ].join('\n'),
})
