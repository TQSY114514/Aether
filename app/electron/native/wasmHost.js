// @ts-check
'use strict'

/**
 * Zero-dependency WebAssembly plugin sandbox built on Node's built-in `WebAssembly`
 * and `worker_threads` APIs. Strictly Electron-free plain CommonJS.
 *
 * Security model and honest limitations:
 * - **Capability isolation (deny-by-default imports)**: plugins only receive host
 *   imports explicitly supplied by the caller — no filesystem, network, env vars,
 *   `process`, or `require`.
 * - **Memory cap**: module size (default 4 MB) and declared linear memory pages
 *   (default 16 pages = 1 MB, hard cap 256 pages = 16 MB) are inspected directly in
 *   the WASM binary before instantiation, and imported/exported `WebAssembly.Memory`
 *   instances are verified against the same limit.
 * - **Export guard**: only explicitly requested function exports may be invoked.
 * - **No CPU gas metering in-process**: Node's built-in `WebAssembly` enforces
 *   memory and capability isolation, NOT instruction/CPU gas metering. For untrusted
 *   or potentially infinite CPU loops, use `runWasmInWorker(bytes, exportName, args,
 *   { timeoutMs })`, which executes in an isolated `worker_threads` Worker and kills
 *   runaway loops via `worker.terminate()`.
 */

const { Worker } = require('worker_threads')
const Wasm = /** @type {any} */ (globalThis).WebAssembly

const WASM_PAGE_BYTES = 65536
const DEFAULT_MAX_MEMORY_PAGES = 16
const HARD_MAX_MEMORY_PAGES = 256
const DEFAULT_MAX_MODULE_BYTES = 4 * 1024 * 1024
const DEFAULT_WORKER_TIMEOUT_MS = 5000
const DEFAULT_REQUIRE_MEMORY_MAX = true
const DEFAULT_LIMITS = Object.freeze({
  maxMemoryPages: DEFAULT_MAX_MEMORY_PAGES,
  maxModuleBytes: DEFAULT_MAX_MODULE_BYTES,
  requireMemoryMax: DEFAULT_REQUIRE_MEMORY_MAX,
})

const WORKER_RUNNER_SOURCE = `
'use strict';
const { parentPort, workerData } = require('worker_threads');
try {
  const host = require(workerData.hostModulePath);
  const res = host.callWasmExport(
    workerData.bytes,
    workerData.exportName,
    workerData.args,
    {
      maxMemoryPages: workerData.maxMemoryPages,
      maxModuleBytes: workerData.maxModuleBytes,
      requireMemoryMax: workerData.requireMemoryMax,
    }
  );
  parentPort.postMessage(res);
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: 'worker_error',
    message: err && err.message ? err.message : String(err),
  });
}
`

/**
 * @typedef {Object} WasmLimits
 * @property {number} maxMemoryPages
 * @property {number} maxModuleBytes
 * @property {boolean} requireMemoryMax
 */

/**
 * @typedef {Object} WasmMemoryLimitDecl
 * @property {'import' | 'defined'} source
 * @property {number} min
 * @property {number | undefined} max
 * @property {boolean} shared
 * @property {string} [module]
 * @property {string} [name]
 */

/**
 * @typedef {Object} WasmHostOptions
 * @property {Record<string, Record<string, any>>} [imports]
 * @property {number} [maxMemoryPages]
 * @property {number} [maxModuleBytes]
 * @property {boolean} [requireMemoryMax]
 */

/**
 * @typedef {Object} WasmWorkerOptions
 * @property {number} [timeoutMs]
 * @property {number} [maxMemoryPages]
 * @property {number} [maxModuleBytes]
 * @property {boolean} [requireMemoryMax]
 */

/**
 * Normalize raw WASM input bytes to a `Uint8Array`.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} bytes
 * @returns {Uint8Array | null}
 */
function toUint8Array(bytes) {
  if (!bytes) return null
  if (bytes instanceof Uint8Array) return bytes
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes)
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  return null
}

/**
 * @param {WasmHostOptions} [opts]
 * @returns {WasmLimits}
 */
function normalizeLimits(opts = {}) {
  const rawPages =
    typeof opts.maxMemoryPages === 'number' && Number.isFinite(opts.maxMemoryPages) && opts.maxMemoryPages >= 1
      ? Math.floor(opts.maxMemoryPages)
      : DEFAULT_LIMITS.maxMemoryPages
  const maxMemoryPages = Math.min(rawPages, HARD_MAX_MEMORY_PAGES)

  const maxModuleBytes =
    typeof opts.maxModuleBytes === 'number' && Number.isFinite(opts.maxModuleBytes) && opts.maxModuleBytes > 0
      ? Math.floor(opts.maxModuleBytes)
      : DEFAULT_LIMITS.maxModuleBytes

  return {
    maxMemoryPages,
    maxModuleBytes,
    requireMemoryMax:
      opts.requireMemoryMax === undefined
        ? DEFAULT_LIMITS.requireMemoryMax
        : Boolean(opts.requireMemoryMax),
  }
}

/**
 * Read an unsigned LEB128 integer from `bytes` starting at `offset`.
 *
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {{ value: number, offset: number } | null}
 */
function readU32Leb(bytes, offset) {
  let result = 0
  let shift = 0
  let pos = offset
  while (pos < bytes.length && shift < 35) {
    const byte = bytes[pos++]
    result |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, offset: pos }
    }
    shift += 7
  }
  return null
}

/**
 * Read a length-prefixed UTF-8 name vector in a WASM section.
 *
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} end
 * @returns {{ value: string, offset: number } | null}
 */
function readName(bytes, offset, end) {
  const len = readU32Leb(bytes, offset)
  if (!len || len.offset + len.value > end) return null
  const slice = bytes.subarray(len.offset, len.offset + len.value)
  return {
    value: new TextDecoder('utf-8', { fatal: false }).decode(slice),
    offset: len.offset + len.value,
  }
}

/**
 * Parse WASM `limits` (used in memory, table, and import descriptors).
 *
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} end
 * @returns {{ min: number, max: number | undefined, shared: boolean, offset: number } | null}
 */
function readMemoryLimits(bytes, offset, end) {
  if (offset >= end) return null
  const flags = bytes[offset++]
  const hasMax = (flags & 0x01) !== 0
  const shared = (flags & 0x02) !== 0
  const minRes = readU32Leb(bytes, offset)
  if (!minRes || minRes.offset > end) return null
  let pos = minRes.offset
  /** @type {number | undefined} */
  let max
  if (hasMax) {
    const maxRes = readU32Leb(bytes, pos)
    if (!maxRes || maxRes.offset > end) return null
    max = maxRes.value
    pos = maxRes.offset
  }
  return { min: minRes.value, max, shared, offset: pos }
}

/**
 * Skip a non-memory import descriptor inside the WASM import section (id=2).
 *
 * @param {Uint8Array} bytes
 * @param {number} kind
 * @param {number} offset
 * @param {number} end
 * @returns {number | null}
 */
function skipNonMemoryImportDesc(bytes, kind, offset, end) {
  if (kind === 0x00) {
    // func: typeidx
    const idx = readU32Leb(bytes, offset)
    return idx && idx.offset <= end ? idx.offset : null
  }
  if (kind === 0x01) {
    // table: elemtype + limits
    if (offset + 1 > end) return null
    const lim = readMemoryLimits(bytes, offset + 1, end)
    return lim ? lim.offset : null
  }
  if (kind === 0x03) {
    // global: valtype + mutability
    if (offset + 2 > end) return null
    return offset + 2
  }
  if (kind === 0x04) {
    // tag: attribute + typeidx
    if (offset + 1 > end) return null
    const idx = readU32Leb(bytes, offset + 1)
    return idx && idx.offset <= end ? idx.offset : null
  }
  return null
}

/**
 * Inspect imported and defined memory sections directly from WASM binary bytes.
 *
 * @param {Uint8Array} bytes
 * @returns {{ ok: boolean, memories?: WasmMemoryLimitDecl[], error?: string, message?: string }}
 */
function inspectDeclaredMemories(bytes) {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x00 ||
    bytes[6] !== 0x00 ||
    bytes[7] !== 0x00
  ) {
    return { ok: false, error: 'invalid_wasm_header', message: 'Invalid WebAssembly binary header' }
  }

  /** @type {WasmMemoryLimitDecl[]} */
  const memories = []
  let pos = 8

  while (pos < bytes.length) {
    const sectionId = bytes[pos++]
    const sizeRes = readU32Leb(bytes, pos)
    if (!sizeRes) {
      return { ok: false, error: 'malformed_section', message: 'Truncated WASM section length' }
    }
    const sectionStart = sizeRes.offset
    const sectionEnd = sectionStart + sizeRes.value
    if (sectionEnd > bytes.length) {
      return { ok: false, error: 'malformed_section', message: 'WASM section exceeds module length' }
    }

    if (sectionId === 2) {
      // Import section
      const countRes = readU32Leb(bytes, sectionStart)
      if (!countRes || countRes.offset > sectionEnd) {
        return { ok: false, error: 'malformed_section', message: 'Invalid WASM import section count' }
      }
      let cursor = countRes.offset
      for (let i = 0; i < countRes.value; i++) {
        const modName = readName(bytes, cursor, sectionEnd)
        if (!modName) return { ok: false, error: 'malformed_section', message: 'Invalid import module name' }
        const fieldName = readName(bytes, modName.offset, sectionEnd)
        if (!fieldName || fieldName.offset >= sectionEnd) {
          return { ok: false, error: 'malformed_section', message: 'Invalid import field name' }
        }
        const kind = bytes[fieldName.offset]
        cursor = fieldName.offset + 1
        if (kind === 0x02) {
          const lim = readMemoryLimits(bytes, cursor, sectionEnd)
          if (!lim) return { ok: false, error: 'malformed_section', message: 'Invalid imported memory limits' }
          memories.push({
            source: 'import',
            module: modName.value,
            name: fieldName.value,
            min: lim.min,
            max: lim.max,
            shared: lim.shared,
          })
          cursor = lim.offset
        } else {
          const next = skipNonMemoryImportDesc(bytes, kind, cursor, sectionEnd)
          if (next === null) {
            return { ok: false, error: 'malformed_section', message: `Unsupported or malformed import kind ${kind}` }
          }
          cursor = next
        }
      }
    } else if (sectionId === 5) {
      // Memory section
      const countRes = readU32Leb(bytes, sectionStart)
      if (!countRes || countRes.offset > sectionEnd) {
        return { ok: false, error: 'malformed_section', message: 'Invalid WASM memory section count' }
      }
      let cursor = countRes.offset
      for (let i = 0; i < countRes.value; i++) {
        const lim = readMemoryLimits(bytes, cursor, sectionEnd)
        if (!lim) return { ok: false, error: 'malformed_section', message: 'Invalid declared memory limits' }
        memories.push({
          source: 'defined',
          min: lim.min,
          max: lim.max,
          shared: lim.shared,
        })
        cursor = lim.offset
      }
    }

    pos = sectionEnd
  }

  return { ok: true, memories }
}

/**
 * Validate a WASM module against byte-size caps, declared memory-page caps, and
 * deny-by-default host import policies. Compiles the module if all checks pass.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} bytes
 * @param {WasmHostOptions} [opts]
 */
function validateWasmModule(bytes, opts = {}) {
  const u8 = toUint8Array(bytes)
  if (!u8 || u8.byteLength === 0) {
    return {
      ok: /** @type {const} */ (false),
      error: 'invalid_module',
      message: 'WASM module bytes must be a non-empty Uint8Array, Buffer, or ArrayBuffer',
    }
  }

  const limits = normalizeLimits(opts)
  if (u8.byteLength > limits.maxModuleBytes) {
    return {
      ok: /** @type {const} */ (false),
      error: 'module_too_large',
      message: `WASM module size ${u8.byteLength} bytes exceeds limit ${limits.maxModuleBytes} bytes`,
    }
  }

  const memInspection = inspectDeclaredMemories(u8)
  if (!memInspection.ok) {
    return {
      ok: /** @type {const} */ (false),
      error: memInspection.error,
      message: memInspection.message,
    }
  }

  for (const mem of memInspection.memories) {
    if (mem.min > limits.maxMemoryPages) {
      return {
        ok: /** @type {const} */ (false),
        error: 'memory_limit_exceeded',
        message: `Declared ${mem.source} memory initial pages (${mem.min}) exceeds limit (${limits.maxMemoryPages})`,
        memory: mem,
      }
    }
    if (mem.max !== undefined && mem.max > limits.maxMemoryPages) {
      return {
        ok: /** @type {const} */ (false),
        error: 'memory_limit_exceeded',
        message: `Declared ${mem.source} memory maximum pages (${mem.max}) exceeds limit (${limits.maxMemoryPages})`,
        memory: mem,
      }
    }
    if (limits.requireMemoryMax && mem.max === undefined) {
      return {
        ok: /** @type {const} */ (false),
        error: 'memory_max_required',
        message: `Declared ${mem.source} memory must specify a maximum page limit <= ${limits.maxMemoryPages}`,
        memory: mem,
      }
    }
  }

  if (!Wasm.validate(u8)) {
    return {
      ok: /** @type {const} */ (false),
      error: 'invalid_wasm',
      message: 'WebAssembly.validate() rejected the module binary',
    }
  }

  /** @type {any} */
  let module
  try {
    module = new Wasm.Module(u8)
  } catch (err) {
    return {
      ok: /** @type {const} */ (false),
      error: 'compile_error',
      message: err instanceof Error ? err.message : String(err),
    }
  }

  const providedImports = opts.imports && typeof opts.imports === 'object' ? opts.imports : null
  /** @type {Record<string, Record<string, any>>} */
  const sanitizedImports = Object.create(null)

  const requiredImports = Wasm.Module.imports(module)
  for (const req of requiredImports) {
    if (
      !providedImports ||
      !Object.prototype.hasOwnProperty.call(providedImports, req.module) ||
      typeof providedImports[req.module] !== 'object' ||
      providedImports[req.module] === null ||
      !Object.prototype.hasOwnProperty.call(providedImports[req.module], req.name)
    ) {
      return {
        ok: /** @type {const} */ (false),
        error: 'disallowed_import',
        message: `WASM module requests unapproved ${req.kind} import "${req.module}.${req.name}"`,
        import: { module: req.module, name: req.name, kind: req.kind },
      }
    }

    const value = providedImports[req.module][req.name]
    if (req.kind === 'memory') {
      if (!(value instanceof Wasm.Memory)) {
        return {
          ok: /** @type {const} */ (false),
          error: 'invalid_import_type',
          message: `Import "${req.module}.${req.name}" must be a WebAssembly.Memory`,
        }
      }
      const pages = Math.ceil(value.buffer.byteLength / WASM_PAGE_BYTES)
      if (pages > limits.maxMemoryPages) {
        return {
          ok: /** @type {const} */ (false),
          error: 'memory_limit_exceeded',
          message: `Imported memory "${req.module}.${req.name}" (${pages} pages) exceeds limit (${limits.maxMemoryPages})`,
        }
      }
    } else if (req.kind === 'function' && typeof value !== 'function') {
      return {
        ok: /** @type {const} */ (false),
        error: 'invalid_import_type',
        message: `Import "${req.module}.${req.name}" must be a function`,
      }
    }

    if (!sanitizedImports[req.module]) {
      sanitizedImports[req.module] = Object.create(null)
    }
    sanitizedImports[req.module][req.name] = value
  }

  return {
    ok: /** @type {const} */ (true),
    module,
    sanitizedImports,
    imports: requiredImports,
    exports: Wasm.Module.exports(module),
    memories: memInspection.memories,
    limits,
  }
}

/**
 * Validate and instantiate a capability-isolated WASM plugin.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} bytes
 * @param {WasmHostOptions} [opts]
 */
function loadWasmPlugin(bytes, opts = {}) {
  const validated = validateWasmModule(bytes, opts)
  if (!validated.ok) return validated

  /** @type {any} */
  let instance
  try {
    instance = new Wasm.Instance(validated.module, validated.sanitizedImports)
  } catch (err) {
    return {
      ok: /** @type {const} */ (false),
      error: 'instantiate_error',
      message: err instanceof Error ? err.message : String(err),
    }
  }

  for (const [expName, expVal] of Object.entries(instance.exports)) {
    if (expVal instanceof Wasm.Memory) {
      const pages = Math.ceil(expVal.buffer.byteLength / WASM_PAGE_BYTES)
      if (pages > validated.limits.maxMemoryPages) {
        return {
          ok: /** @type {const} */ (false),
          error: 'memory_limit_exceeded',
          message: `Exported memory "${expName}" (${pages} pages) exceeds limit (${validated.limits.maxMemoryPages})`,
        }
      }
    }
  }

  return {
    ok: /** @type {const} */ (true),
    module: validated.module,
    instance,
    exports: instance.exports,
    memories: validated.memories,
    limits: validated.limits,
  }
}

/**
 * Validate, instantiate, and invoke a single explicitly named function export.
 * Note: runs synchronously on the calling thread — use `runWasmInWorker` when
 * executing untrusted code that could contain an infinite CPU loop.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} bytes
 * @param {string} exportName
 * @param {any[]} [args]
 * @param {WasmHostOptions} [opts]
 */
function callWasmExport(bytes, exportName, args = [], opts = {}) {
  if (typeof exportName !== 'string' || exportName.length === 0) {
    return {
      ok: /** @type {const} */ (false),
      error: 'invalid_export_name',
      message: 'exportName must be a non-empty string',
    }
  }
  if (!Array.isArray(args)) {
    return {
      ok: /** @type {const} */ (false),
      error: 'invalid_args',
      message: 'args must be an array',
    }
  }

  const loaded = loadWasmPlugin(bytes, opts)
  if (!loaded.ok) return loaded

  if (
    !Object.prototype.hasOwnProperty.call(loaded.exports, exportName) ||
    typeof loaded.exports[exportName] !== 'function'
  ) {
    return {
      ok: /** @type {const} */ (false),
      error: 'export_not_found',
      message: `Function export "${exportName}" not found on WASM module`,
      exportName,
    }
  }

  const fn = /** @type {(...fnArgs: any[]) => any} */ (loaded.exports[exportName])
  try {
    const value = fn(...args)
    return {
      ok: /** @type {const} */ (true),
      value,
      exportName,
    }
  } catch (err) {
    return {
      ok: /** @type {const} */ (false),
      error: 'runtime_trap',
      message: err instanceof Error ? err.message : String(err),
      exportName,
    }
  }
}

/**
 * Execute a WASM export inside an isolated `worker_threads` Worker with a hard
 * termination timeout. Unlike in-process `callWasmExport`, this reliably kills
 * runaway infinite CPU loops via `worker.terminate()`.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} bytes
 * @param {string} exportName
 * @param {any[]} [args]
 * @param {WasmWorkerOptions} [opts]
 * @returns {Promise<{ ok: boolean, value?: any, error?: string, message?: string, timedOut?: boolean, timeoutMs?: number, exportName?: string }>}
 */
function runWasmInWorker(bytes, exportName, args = [], opts = {}) {
  const u8 = toUint8Array(bytes)
  if (!u8 || u8.byteLength === 0) {
    return Promise.resolve({
      ok: false,
      error: 'invalid_module',
      message: 'WASM module bytes must be a non-empty Uint8Array, Buffer, or ArrayBuffer',
    })
  }
  if (typeof exportName !== 'string' || exportName.length === 0) {
    return Promise.resolve({
      ok: false,
      error: 'invalid_export_name',
      message: 'exportName must be a non-empty string',
    })
  }
  if (!Array.isArray(args)) {
    return Promise.resolve({
      ok: false,
      error: 'invalid_args',
      message: 'args must be an array',
    })
  }

  const limits = normalizeLimits(opts)
  if (u8.byteLength > limits.maxModuleBytes) {
    return Promise.resolve({
      ok: false,
      error: 'module_too_large',
      message: `WASM module size ${u8.byteLength} bytes exceeds limit ${limits.maxModuleBytes} bytes`,
    })
  }

  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_WORKER_TIMEOUT_MS

  // Copy bytes so caller buffers are never detached by transfer.
  const safeArgs = Array.isArray(args) ? args : []
  for (let i = 0; i < safeArgs.length; i++) {
    const v = safeArgs[i]
    const ok = (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'bigint'
    if (!ok) {
      return Promise.resolve({
        ok: false,
        error: 'invalid_args',
        message: `WASM argument at index ${i} must be a finite number or bigint`,
        exportName,
      })
    }
  }
  const payloadBytes = new Uint8Array(u8)

  return new Promise((resolve) => {
    let settled = false
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null

    /**
     * @param {{ ok: boolean, value?: any, error?: string, message?: string, timedOut?: boolean, timeoutMs?: number, exportName?: string }} res
     */
    const finish = (res) => {
      if (settled) return
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      resolve(res)
    }

    /** @type {Worker} */
    let worker
    try {
      worker = new Worker(WORKER_RUNNER_SOURCE, {
        eval: true,
        workerData: {
          hostModulePath: __filename,
          bytes: payloadBytes,
          exportName,
          args: safeArgs.slice(),
          maxMemoryPages: limits.maxMemoryPages,
          maxModuleBytes: limits.maxModuleBytes,
          requireMemoryMax: limits.requireMemoryMax,
        },
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
      })
    } catch (err) {
      finish({
        ok: false,
        error: 'worker_spawn_error',
        message: err instanceof Error ? err.message : String(err),
      })
      return
    }

    timer = setTimeout(() => {
      worker.terminate().catch(() => {})
      finish({
        ok: false,
        error: 'timeout',
        message: `WASM worker terminated after ${timeoutMs}ms timeout`,
        timedOut: true,
        timeoutMs,
        exportName,
      })
    }, timeoutMs)
    timer.unref?.()

    worker.once('message', (msg) => {
      worker.terminate().catch(() => {})
      finish(msg)
    })

    worker.once('error', (err) => {
      worker.terminate().catch(() => {})
      finish({
        ok: false,
        error: 'worker_error',
        message: err.message,
        exportName,
      })
    })

    worker.once('exit', (code) => {
      if (!settled) {
        finish({
          ok: false,
          error: 'worker_exited',
          message: `WASM worker exited unexpectedly with code ${code}`,
          exportName,
        })
      }
    })
  })
}

/**
 * Bounds-checked UTF-8 read from WASM linear memory (never throws out-of-range).
 *
 * @param {any} memory
 * @param {number} ptr
 * @param {number} len
 * @returns {{ ok: boolean, text?: string, bytesRead?: number, error?: string, message?: string }}
 */
function readUtf8FromMemory(memory, ptr, len) {
  if (!(memory instanceof Wasm.Memory)) {
    return { ok: false, error: 'invalid_memory', message: 'Expected a WebAssembly.Memory instance' }
  }
  if (!Number.isInteger(ptr) || ptr < 0 || !Number.isInteger(len) || len < 0) {
    return { ok: false, error: 'out_of_bounds', message: 'ptr and len must be non-negative integers' }
  }
  const byteLength = memory.buffer.byteLength
  if (ptr + len > byteLength) {
    return {
      ok: false,
      error: 'out_of_bounds',
      message: `Read range [${ptr}, ${ptr + len}) exceeds memory size ${byteLength}`,
    }
  }
  const view = new Uint8Array(memory.buffer, ptr, len)
  return {
    ok: true,
    text: new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(view),
    bytesRead: len,
  }
}

/**
 * Bounds-checked UTF-8 write into WASM linear memory (never throws out-of-range).
 *
 * @param {any} memory
 * @param {number} ptr
 * @param {string} text
 * @returns {{ ok: boolean, ptr?: number, bytesWritten?: number, error?: string, message?: string }}
 */
function writeUtf8ToMemory(memory, ptr, text) {
  if (!(memory instanceof Wasm.Memory)) {
    return { ok: false, error: 'invalid_memory', message: 'Expected a WebAssembly.Memory instance' }
  }
  if (!Number.isInteger(ptr) || ptr < 0) {
    return { ok: false, error: 'out_of_bounds', message: 'ptr must be a non-negative integer' }
  }
  if (typeof text !== 'string') {
    return { ok: false, error: 'invalid_text', message: 'text must be a string' }
  }
  const encoded = new TextEncoder().encode(text)
  const byteLength = memory.buffer.byteLength
  if (ptr + encoded.byteLength > byteLength) {
    return {
      ok: false,
      error: 'out_of_bounds',
      message: `Write range [${ptr}, ${ptr + encoded.byteLength}) exceeds memory size ${byteLength}`,
    }
  }
  new Uint8Array(memory.buffer, ptr, encoded.byteLength).set(encoded)
  return {
    ok: true,
    ptr,
    bytesWritten: encoded.byteLength,
  }
}

module.exports = {
  WASM_PAGE_BYTES,
  DEFAULT_MAX_MEMORY_PAGES,
  HARD_MAX_MEMORY_PAGES,
  DEFAULT_MAX_MODULE_BYTES,
  DEFAULT_WORKER_TIMEOUT_MS,
  DEFAULT_REQUIRE_MEMORY_MAX,
  DEFAULT_LIMITS,
  validateWasmModule,
  loadWasmPlugin,
  callWasmExport,
  runWasmInWorker,
  readUtf8FromMemory,
  writeUtf8ToMemory,
}
