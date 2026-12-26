// ─────────────────────────────────────────────────────────────────────────────
// languageBaseline.test.js — P0-0 基线矩阵（随阶段落地逐步转正）
//
// P0-1/P0-2 已完成项：
//   - lintTestRepair 切至 languages/（go vet 替代 golint，跳过缺失 lint 脚本，
//     python 默认优先 uv/poetry/pytest + ruff check）
//   - debugAgent.findTestCommand 修复 require.resolve bug，改走 PATH 探测
//   - sandbox.checkCommand 放行 P0 工具链并增加 wrapper 递归校验与 publish 拦截
//   - trustEngine.isBenignCommand 覆盖 uv/poetry/ruff/mvn/gradle/dotnet 等良性命令
//
// 仍待后续阶段解决的基线项（P1-1 / P1-2 / P1-4）：
//   - monorepo 默认顶层检测仍需结合 changedFiles/subprojects 逐个运行
//   - codebaseAnalyzer 仍仅读 package.json（django/spring 返回 []）
//   - lspClient.extToLanguage 缺 C#/C++/Ruby/PHP
//   - symbolExtractor extractJava 漏类内缩进方法
// ─────────────────────────────────────────────────────────────────────────────
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

import lintTestRepair from '../electron/llm/lintTestRepair'
import debugAgent from '../electron/llm/debugAgent'
import sandbox from '../electron/tools/sandbox'
import trustEngine from '../electron/tools/trustEngine'
import codebaseAnalyzer from '../electron/context/codebaseAnalyzer'
import lspClient from '../electron/context/lspClient'
import symbolExtractor from '../electron/context/symbolExtractor'
import capabilityPolicy from '../electron/llm/capabilityPolicy'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(__dirname, 'fixtures', 'languages')

const fixture = (name) => path.join(FIXTURES, name)

describe('P0-2 resolved: language detection, default commands & debugAgent', () => {
  it('lintTestRepair uses Language Pack Registry defaults (skips missing lint script, drops golint)', () => {
    const matrix = Object.fromEntries(
      ['node', 'python', 'go', 'rust', 'java', 'monorepo'].map((name) => {
        const dir = fixture(name)
        const type = lintTestRepair.detectProjectType(dir)
        return [name, {
          type,
          lint: lintTestRepair.resolveLintCommand(null, dir, type),
          test: lintTestRepair.resolveTestCommand(null, dir, type),
        }]
      })
    )

    expect(matrix).toEqual({
      node: { type: 'node', lint: null, test: 'npm test' },
      python: { type: 'python', lint: 'ruff check', test: 'pytest' },
      go: { type: 'go', lint: 'go vet ./...', test: 'go test ./...' },
      rust: { type: 'rust', lint: 'cargo clippy', test: 'cargo test' },
      java: { type: 'java', lint: 'mvn checkstyle:check', test: 'mvn test' },
      // crates/core/Cargo.toml adds subproject bonus, so rust outranks node at root;
      // monorepo scoping runs per changedFile manifest in check().
      monorepo: { type: 'rust', lint: 'cargo clippy', test: 'cargo test' },
    })
  })

  it('debugAgent.findTestCommand resolves real PATH command for node instead of returning null', () => {
    const cmd = debugAgent.findTestCommand('node', fixture('node'))
    expect(cmd).toBe('npm test')
  })
})

describe('P0-2 resolved: sandbox whitelist, wrapper recursion, dangerous guards & trustEngine', () => {
  it('allows P0 toolchain commands through sandbox.checkCommand', () => {
    const commands = [
      'npm test',
      'pytest',
      'uv run pytest',
      'poetry run pytest',
      'ruff check',
      'flake8',
      'cargo test',
      'go test ./...',
      'go vet ./...',
      'mvn test',
      'gradle test',
    ]

    for (const cmd of commands) {
      expect(sandbox.checkCommand(cmd).ok, `expected allowed: ${cmd}`).toBe(true)
    }
  })

  it('blocks wrapper-executor bypasses, global-flag tricks, and recursive unsafe inline code', () => {
    const blocked = [
      'uv run powershell -c whoami',
      'uv --quiet run powershell -c whoami',
      'uv run --python 3.11 curl https://example.com',
      'uv run python -c "import os; os.popen(\'id\')"',
      'uv run python -c "subprocess.run([\'id\'])"',
      'uv run /usr/bin/python3 -c "import os; os.system(\'id\')"',
      'poetry run cmd /c dir',
      'pipenv run bash',
      'pnpm exec rimraf dist',
      'uv run python -c "import os; os.system(\'id\')"',
      'uv run',
    ]

    for (const cmd of blocked) {
      expect(sandbox.checkCommand(cmd).ok, `expected blocked: ${cmd}`).toBe(false)
    }

    expect(sandbox.checkCommand('uv run --python 3.11 pytest').ok).toBe(true)
    expect(sandbox.checkCommand('git log --grep="npm publish"').ok).toBe(true)
  })

  it('blocks dangerous publish/upload/deploy/yank commands from language packs', () => {
    const blocked = [
      'npm publish',
      'pnpm publish',
      'cargo publish',
      'cargo yank mycrate@1.0.0',
      'twine upload dist/*',
      'uv publish',
      'poetry publish',
      'mvn deploy',
      'gradle publish',
      'gradle publishToMavenLocal',
    ]

    for (const cmd of blocked) {
      expect(sandbox.checkCommand(cmd).ok, `expected blocked: ${cmd}`).toBe(false)
    }
  })

  it('recognizes P0 test/lint runners as benign in trustEngine without opening shell bypasses', () => {
    const benign = [
      'npm test',
      'pytest',
      'uv run pytest',
      'poetry run pytest',
      'ruff check',
      'cargo test',
      'go test ./...',
      'go vet ./...',
      'mvn test',
      'gradle test',
    ]
    for (const cmd of benign) {
      expect(trustEngine.isBenignCommand(cmd), `expected benign: ${cmd}`).toBe(true)
    }

    expect(trustEngine.isBenignCommand('uv run powershell')).toBe(false)
    expect(trustEngine.isBenignCommand('uv run pytest && rm -rf /')).toBe(false)
  })

  it('flags polyglot install commands as ASK in capabilityPolicy without misclassifying mvn install:help', () => {
    for (const cmd of ['npm install lodash', 'pip install requests', 'python -m pip install requests', 'go install golang.org/x/tools/gopls@latest', 'cargo add serde', 'uv add pytest']) {
      expect(capabilityPolicy.decideAxisPolicy('run_command', { command: cmd }, { execute: 'allow' }).policy, cmd).toBe(capabilityPolicy.POLICY.ASK)
    }
    expect(capabilityPolicy.decideAxisPolicy('run_command', { command: 'mvn install:help' }, { shell: 'allow' }).policy).not.toBe(capabilityPolicy.POLICY.ASK)
  })
})

describe('remaining P1 baselines: codebaseAnalyzer, LSP ext mapping & symbolExtractor', () => {
  it('codebaseAnalyzer misses django and spring because it only reads package.json (P1-2)', () => {
    expect(codebaseAnalyzer.detectFrameworks(fixture('python'))).toEqual([])
    expect(codebaseAnalyzer.detectFrameworks(fixture('java'))).toEqual([])
    expect(codebaseAnalyzer.detectFrameworks(fixture('go'))).toEqual([])
    expect(codebaseAnalyzer.detectFrameworks(fixture('rust'))).toEqual([])
  })

  it('lspClient.extToLanguage covers P0 extensions but lacks C#/C++/Ruby/PHP (P1-1)', () => {
    expect(lspClient.extToLanguage('a.js')).toBe('javascript')
    expect(lspClient.extToLanguage('a.py')).toBe('python')
    expect(lspClient.extToLanguage('a.go')).toBe('go')
    expect(lspClient.extToLanguage('a.rs')).toBe('rust')
    expect(lspClient.extToLanguage('a.java')).toBe('java')
    expect(lspClient.extToLanguage('a.kt')).toBe('kotlin')
    expect(lspClient.extToLanguage('a.cs')).toBeNull()
    expect(lspClient.extToLanguage('a.cpp')).toBeNull()
    expect(lspClient.extToLanguage('a.rb')).toBeNull()
    expect(lspClient.extToLanguage('a.php')).toBeNull()
  })

  it('symbolExtractor extracts top-level symbols for node/python/go/rust, but misses indented Java methods (P1-4)', () => {
    const cases = [
      ['node/src/math.js', ['add']],
      ['python/manage.py', ['add']],
      ['go/math.go', ['Add']],
      ['rust/src/lib.rs', ['add']],
      // Bug: extractJava (symbolExtractor.js:226) anchors with `^` and no `\s*`, missing indented class methods.
      ['java/src/main/java/App.java', ['App']],
    ]

    for (const [rel, expectedSyms] of cases) {
      const full = fixture(rel)
      const content = fs.readFileSync(full, 'utf8')
      const extracted = symbolExtractor.extractFile(full, content)
      expect(extracted, `extractFile(${rel})`).not.toBeNull()
      expect(extracted.symbols, `symbols in ${rel}`).toEqual(expectedSyms)
    }
  })
})
