import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const pythonBridge = require('../electron/native/pythonBridge')
const wasmHost = require('../electron/native/wasmHost')

// Minimal valid WASM binaries constructed directly in bytes (zero external tools):

// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const WASM_ADD = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
])

// (module (import "env" "secret_fn" (func)) (func (export "call") call 0))
const WASM_IMPORT_HOST = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x02, 0x11, 0x01,
  0x03, 0x65, 0x6e, 0x76,
  0x09, 0x73, 0x65, 0x63, 0x72, 0x65, 0x74, 0x5f, 0x66, 0x6e,
  0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x08, 0x01, 0x04, 0x63, 0x61, 0x6c, 0x6c, 0x00, 0x01,
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x10, 0x00, 0x0b,
])

// (module (memory 32)) -> 32 pages = 2 MB > default 16-page cap
const WASM_MEM_MIN_32 = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x05, 0x03, 0x01, 0x00, 0x20,
])

// (module (memory 1 300)) -> max 300 pages > hard cap 256
const WASM_MEM_MAX_300 = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x05, 0x05, 0x01, 0x01, 0x01, 0xac, 0x02,
])

// (module (memory (export "memory") 1 2))
const WASM_MEM_OK = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x05, 0x04, 0x01, 0x01, 0x01, 0x02,
  0x07, 0x0a, 0x01, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
])

// (module (func (export "spin") (loop (br 0))))
const WASM_INFINITE_LOOP = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x08, 0x01, 0x04, 0x73, 0x70, 0x69, 0x6e, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x0b,
])

describe('pythonBridge (lazy uv/python3 sidecar)', () => {
  const savedEnv = {
    AETHER_PYTHON_BIN: process.env.AETHER_PYTHON_BIN,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    CUSTOM_SAFE_VAR: process.env.CUSTOM_SAFE_VAR,
    CUSTOM_SECRET: process.env.CUSTOM_SECRET,
  }
  const hasRealPython = pythonBridge.detectPythonRuntime().available

  beforeEach(() => {
    pythonBridge.clearCache()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  afterEach(() => {
    pythonBridge.clearCache()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  it('returns python_unavailable cleanly when AETHER_PYTHON_BIN does not exist', async () => {
    process.env.AETHER_PYTHON_BIN = '/nonexistent/aether-python-bin-xyz'
    pythonBridge.clearCache()

    const info = pythonBridge.detectPythonRuntime()
    expect(info.available).toBe(false)
    expect(info.command).toBeNull()

    const res = await pythonBridge.runPythonJson({
      code: 'print("{}")',
      input: { x: 1 },
    })
    expect(res.ok).toBe(false)
    expect(res.error).toBe('python_unavailable')
  })

  it.skipIf(!hasRealPython)('transforms JSON over stdin/stdout and parses trailing JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-py-test-'))
    try {
      const res = await pythonBridge.runPythonJson({
        cwd: tmpDir,
        input: { nums: [1, 2, 3, 4], label: 'ok' },
        code: [
          'import json, os, sys',
          'payload = json.load(sys.stdin)',
          'print("diagnostic line")',
          'print(json.dumps({"total": sum(payload["nums"]), "label": payload["label"], "cwd_exists": os.path.isdir(os.getcwd())}))',
        ].join('\n'),
      })
      expect(res.ok).toBe(true)
      expect(res.exitCode).toBe(0)
      expect(res.timedOut).toBe(false)
      expect(res.hasJson).toBe(true)
      expect(res.data).toEqual({ total: 10, label: 'ok', cwd_exists: true })
      expect(res.runtime?.available).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it.skipIf(!hasRealPython)('strips secret env vars inside the child Python process', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-should-be-stripped-123456'
    process.env.GITHUB_TOKEN = 'ghp_testshouldbestripped123456'
    process.env.CUSTOM_SECRET = 'top-secret-value'
    process.env.CUSTOM_SAFE_VAR = 'hello-safe'

    const res = await pythonBridge.runPythonJson({
      code: [
        'import json, os',
        'print(json.dumps({',
        '  "openai": "OPENAI_API_KEY" in os.environ,',
        '  "github": "GITHUB_TOKEN" in os.environ,',
        '  "custom_secret": "CUSTOM_SECRET" in os.environ,',
        '  "safe": os.environ.get("CUSTOM_SAFE_VAR"),',
        '}))',
      ].join('\n'),
    })
    expect(res.ok).toBe(true)
    expect(res.data).toEqual({
      openai: false,
      github: false,
      custom_secret: false,
      safe: 'hello-safe',
    })
  })

  it.skipIf(!hasRealPython)('kills runaway Python sleep cleanly on timeout', async () => {
    const start = Date.now()
    const res = await pythonBridge.runPythonJson({
      code: 'import time; time.sleep(10)',
      timeoutMs: 300,
    })
    const elapsed = Date.now() - start
    expect(res.ok).toBe(false)
    expect(res.timedOut).toBe(true)
    expect(res.error).toBe('timeout')
    expect(elapsed).toBeLessThan(5000)
  })

  it('rejects non-directory cwd cleanly', async () => {
    const tmpFile = path.join(os.tmpdir(), `aether-py-file-${Date.now()}.txt`)
    fs.writeFileSync(tmpFile, 'not a dir', 'utf8')
    try {
      const res = await pythonBridge.runPythonJson({
        cwd: tmpFile,
        code: 'print("{}")',
      })
      expect(res.ok).toBe(false)
      expect(res.error).toBe('invalid_cwd')
    } finally {
      fs.rmSync(tmpFile, { force: true })
    }
  })
})

describe('wasmHost (zero-dependency WebAssembly sandbox)', () => {
  it('compiles and invokes exported add(19, 23) === 42', () => {
    const res = wasmHost.callWasmExport(WASM_ADD, 'add', [19, 23])
    expect(res.ok).toBe(true)
    expect(res.value).toBe(42)

    const missing = wasmHost.callWasmExport(WASM_ADD, 'nope', [])
    expect(missing.ok).toBe(false)
    expect(missing.error).toBe('export_not_found')
  })

  it('enforces deny-by-default host imports', () => {
    const blocked = wasmHost.callWasmExport(WASM_IMPORT_HOST, 'call', [])
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toBe('disallowed_import')

    let called = false
    const allowed = wasmHost.callWasmExport(WASM_IMPORT_HOST, 'call', [], {
      imports: {
        env: {
          secret_fn: () => { called = true },
        },
      },
    })
    expect(allowed.ok).toBe(true)
    expect(called).toBe(true)
  })

  it('rejects modules declaring memory beyond configured or hard caps', () => {
    const minRes = wasmHost.validateWasmModule(WASM_MEM_MIN_32)
    expect(minRes.ok).toBe(false)
    expect(minRes.error).toBe('memory_limit_exceeded')

    const maxRes = wasmHost.validateWasmModule(WASM_MEM_MAX_300, { maxMemoryPages: 9999 })
    expect(maxRes.ok).toBe(false)
    expect(maxRes.error).toBe('memory_limit_exceeded')

    const okRes = wasmHost.validateWasmModule(WASM_MEM_OK, { maxMemoryPages: 4, requireMemoryMax: true })
    expect(okRes.ok).toBe(true)
  })

  it('performs bounds-checked UTF-8 memory read/write without throwing', () => {
    const loaded = wasmHost.loadWasmPlugin(WASM_MEM_OK)
    expect(loaded.ok).toBe(true)
    const mem = loaded.exports.memory

    const written = wasmHost.writeUtf8ToMemory(mem, 16, '{"msg":"你好"}')
    expect(written.ok).toBe(true)

    const readBack = wasmHost.readUtf8FromMemory(mem, 16, written.bytesWritten)
    expect(readBack.ok).toBe(true)
    expect(JSON.parse(readBack.text)).toEqual({ msg: '你好' })

    const oobWrite = wasmHost.writeUtf8ToMemory(mem, wasmHost.WASM_PAGE_BYTES - 2, 'overflow')
    expect(oobWrite.ok).toBe(false)
    expect(oobWrite.error).toBe('out_of_bounds')

    const oobRead = wasmHost.readUtf8FromMemory(mem, wasmHost.WASM_PAGE_BYTES, 10)
    expect(oobRead.ok).toBe(false)
    expect(oobRead.error).toBe('out_of_bounds')
  })

  it('executes cleanly and terminates infinite loops inside worker_threads', async () => {
    const okRes = await wasmHost.runWasmInWorker(WASM_ADD, 'add', [19, 23], { timeoutMs: 2000 })
    expect(okRes.ok).toBe(true)
    expect(okRes.value).toBe(42)

    const start = Date.now()
    const timeoutRes = await wasmHost.runWasmInWorker(WASM_INFINITE_LOOP, 'spin', [], { timeoutMs: 200 })
    const elapsed = Date.now() - start
    expect(timeoutRes.ok).toBe(false)
    expect(timeoutRes.timedOut).toBe(true)
    expect(timeoutRes.error).toBe('timeout')
    expect(elapsed).toBeLessThan(3000)
  })
})
