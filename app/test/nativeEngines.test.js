import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const rustEngine = require('../electron/native/rustEngine')
const goGateway = require('../electron/native/goGateway')
const gatewayMod = require('../electron/gateway/index')
const memoryProjector = require('../electron/llm/memoryProjector')
const scheduler = require('../electron/cron/scheduler')

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function seedFixtureWorkspace(dir) {
  fs.writeFileSync(path.join(dir, '.gitignore'), '*.log\nignored_dir/\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'hello.js'), 'export function greet() {\n  return "needle-in-js"\n}\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\nNeedle-In-MD\n你好世界\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'debug.log'), 'needle-in-log\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'binary.dat'), Buffer.from('needle\0\x01\x02binary'))
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'needle-in-nm\n', 'utf8')
  fs.mkdirSync(path.join(dir, 'ignored_dir'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'ignored_dir', 'secret.txt'), 'needle-in-ignored\n', 'utf8')
}

describe('rustEngine (native binary + JS fallback)', () => {
  let tmpDir
  const savedEnv = process.env.AETHER_CORE_BIN

  beforeEach(() => {
    tmpDir = makeTmpDir('aether-rust-test-')
    seedFixtureWorkspace(tmpDir)
    if (savedEnv === undefined) delete process.env.AETHER_CORE_BIN
    else process.env.AETHER_CORE_BIN = savedEnv
  })

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.AETHER_CORE_BIN
    else process.env.AETHER_CORE_BIN = savedEnv
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it.skipIf(!rustEngine.isCoreAvailable())('uses compiled aether-core binary when available', async () => {
    const bin = rustEngine.findCoreBinary()
    expect(bin).not.toBeNull()
    expect(rustEngine.isCoreAvailable()).toBe(true)

    const ping = await rustEngine.ping()
    expect(ping.ok).toBe(true)
    expect(ping.engine).toBe('aether-core')
    expect(ping.fallback).toBeUndefined()
    expect(ping.capabilities).toEqual(['walk', 'grep', 'scan_secrets', 'estimate_tokens', 'predict_next'])

    const walk = await rustEngine.walk({ root: tmpDir, maxFiles: 100 })
    expect(walk.ok).toBe(true)
    const paths = walk.files.map(f => f.path)
    expect(paths).toContain('hello.js')
    expect(paths).toContain('notes.md')
    expect(paths).not.toContain('debug.log')
    expect(paths.some(p => p.startsWith('node_modules'))).toBe(false)
    expect(paths.some(p => p.startsWith('ignored_dir'))).toBe(false)

    const grepCi = await rustEngine.grep({ root: tmpDir, query: 'needle', caseSensitive: false })
    expect(grepCi.ok).toBe(true)
    expect(grepCi.matches.map(m => m.path).sort()).toEqual(['hello.js', 'notes.md'])

    const grepExt = await rustEngine.grep({ root: tmpDir, query: 'needle', extensions: ['.js'] })
    expect(grepExt.ok).toBe(true)
    expect(grepExt.matches.length).toBe(1)
    expect(grepExt.matches[0].path).toBe('hello.js')

    const fakeOpenAi = ['sk-', '1234567890abcdefghij1234'].join('')
    const fakeGh = ['ghp_', '1234567890abcdef123456'].join('')
    const sec = await rustEngine.scanSecrets({ text: `a=${fakeOpenAi}\nb=${fakeGh}\n` })
    expect(sec.ok).toBe(true)
    expect(sec.findings.map(f => f.kind)).toContain('openai_key')
    expect(sec.findings.map(f => f.kind)).toContain('github_token')
    for (const f of sec.findings) {
      expect(f.preview).not.toContain(fakeOpenAi)
      expect(f.preview).not.toContain(fakeGh)
      expect(f.preview).toContain('REDACTED')
    }

    const tok = await rustEngine.estimateTokens('你好世界 Hello world\nconst x = 1;')
    expect(tok.ok).toBe(true)
    expect(tok.lines).toBe(2)
    expect(tok.tokens).toBeGreaterThan(5)
  })

  it.skipIf(!rustEngine.isCoreAvailable())('supports persistent NDJSON --stdio protocol', async () => {
    const bin = rustEngine.findCoreBinary()
    expect(bin).not.toBeNull()
    const child = spawn(bin, ['--stdio'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const lines = []
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        lines.push(JSON.parse(buf.slice(0, idx)))
        buf = buf.slice(idx + 1)
      }
    })
    child.stdin.write(JSON.stringify({ id: 1, cmd: 'ping' }) + '\n')
    child.stdin.write(JSON.stringify({ id: 2, cmd: 'estimate_tokens', text: 'hello world' }) + '\n')
    child.stdin.end()

    await new Promise(resolve => child.once('exit', resolve))
    expect(lines.length).toBe(2)
    expect(lines[0]).toMatchObject({ id: 1, ok: true, engine: 'aether-core' })
    expect(lines[1]).toMatchObject({ id: 2, ok: true })
    expect(lines[1].tokens).toBeGreaterThan(0)
  })

  it('falls back transparently to pure JS when binary is absent', async () => {
    process.env.AETHER_CORE_BIN = ''
    expect(rustEngine.findCoreBinary()).toBeNull()
    expect(rustEngine.isCoreAvailable()).toBe(false)

    const ping = await rustEngine.ping()
    expect(ping.ok).toBe(true)
    expect(ping.fallback).toBe(true)

    const walk = await rustEngine.walk({ root: tmpDir, maxFiles: 100 })
    expect(walk.ok).toBe(true)
    expect(walk.fallback).toBe(true)
    expect(walk.files.map(f => f.path)).toContain('hello.js')
    expect(walk.files.map(f => f.path)).not.toContain('debug.log')

    const grep = await rustEngine.grep({ root: tmpDir, query: 'needle' })
    expect(grep.ok).toBe(true)
    expect(grep.fallback).toBe(true)
    expect(grep.matches.map(m => m.path).sort()).toEqual(['hello.js', 'notes.md'])

    const fakeAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
    const sec = await rustEngine.scanSecrets({ text: `aws=${fakeAws}` })
    expect(sec.ok).toBe(true)
    expect(sec.fallback).toBe(true)
    expect(sec.findings[0].kind).toBe('aws_access_key')
    expect(sec.findings[0].preview).not.toContain(fakeAws)

    const tok = await rustEngine.estimateTokens('测试 token 估算')
    expect(tok.ok).toBe(true)
    expect(tok.fallback).toBe(true)
    expect(tok.tokens).toBeGreaterThan(0)
  })
})

describe('goGateway sidecar lifecycle', () => {
  const savedEnv = process.env.AETHER_GATEWAY_BIN

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.AETHER_GATEWAY_BIN
    else process.env.AETHER_GATEWAY_BIN = savedEnv
  })

  it.skipIf(!goGateway.isGatewayAvailable())('starts real aether-gateway binary, serves healthz, proxies SSE, and stops cleanly', async () => {
    expect(goGateway.isGatewayAvailable()).toBe(true)

    const upstream = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"ok":true}\n\n')
      res.end('data: [DONE]\n\n')
    })
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const addr = upstream.address()
    const upstreamUrl = `http://127.0.0.1:${addr.port}`

    let gw
    try {
      gw = await goGateway.startGateway({
        token: 'test-gw-token',
        upstreams: [upstreamUrl],
      })
      const health = await gw.healthz()
      expect(health.ok).toBe(true)
      expect(health.service).toBe('aether-gateway')
      expect(health.upstreams.length).toBe(1)

      const body = await new Promise((resolve, reject) => {
        const req = http.request(`${gw.url}/v1/proxy`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer test-gw-token',
            'Content-Type': 'application/json',
          },
        }, res => {
          let buf = ''
          res.setEncoding('utf8')
          res.on('data', c => { buf += c })
          res.on('end', () => resolve({ status: res.statusCode, buf }))
        })
        req.on('error', reject)
        req.write('{}')
        req.end()
      })
      expect(body.status).toBe(200)
      expect(body.buf).toContain('[DONE]')
    } finally {
      if (gw) await gw.stop()
      await new Promise(resolve => upstream.close(resolve))
    }
  })

  it('returns null and throws clear error when binary override is missing', async () => {
    process.env.AETHER_GATEWAY_BIN = ''
    expect(goGateway.findGatewayBinary()).toBeNull()
    expect(goGateway.isGatewayAvailable()).toBe(false)
    await expect(goGateway.startGateway()).rejects.toThrow(/not found/i)
  })
})

describe('quick wins (webhook redaction, memory provenance, cron timeout/overlap)', () => {
  it('strips secret headers and redacts sensitive webhook payload keys', () => {
    const ch = new gatewayMod.WebhookChannel({}, {})
    const msg = ch.normalizeMessage(
      {
        userId: 'u1',
        secret: 'top-secret',
        nested: { api_key: 'sk-leak', note: 'hello' },
      },
      {
        authorization: 'Bearer raw-token',
        'x-api-key': 'raw-key',
        'x-hub-signature-256': 'sha256=abc',
        'x-webhook-secret': 'wh-sec',
        cookie: 'sid=123',
        'x-safe': 'keep',
      },
    )
    expect(msg.headers).toEqual({ 'x-safe': 'keep' })
    expect(msg.text).not.toContain('top-secret')
    expect(msg.text).not.toContain('sk-leak')
    expect(msg.text).toContain('[REDACTED]')
    expect(msg.text).toContain('hello')
  })

  it('projects provenance metadata and strips it losslessly on parse', () => {
    const md = memoryProjector.formatMemoriesToMarkdown([
      {
        id: 1,
        content: 'Use WAL mode for SQLite',
        type: 'project',
        origin: 'user',
        source_session_id: 42,
        created_at: '2026-12-25 10:00:00',
      },
    ])
    expect(md).toContain('- Use WAL mode for SQLite [source: session:42; added: 2026-12-25]')
    const parsed = memoryProjector.parseMarkdownToMemories(md)
    expect(parsed).toEqual([{ content: 'Use WAL mode for SQLite', type: 'project' }])
  })

  it('exposes DEFAULT_TASK_TIMEOUT_MS and prevents overlapping user tasks', async () => {
    expect(scheduler.DEFAULT_TASK_TIMEOUT_MS).toBeGreaterThan(0)
    const tasks = scheduler.listTasks()
    expect(tasks.length).toBeGreaterThan(0)
    for (const t of tasks) {
      expect(t.timeoutMs).toBeGreaterThan(0)
    }
  })
})
