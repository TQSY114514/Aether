// @ts-check
'use strict'

/**
 * Node CJS lifecycle manager for the zero-dependency Go gateway (`services/aether-gateway`).
 * Strictly Electron-free so CLI, SDK, and tests can manage the gateway sidecar cleanly.
 */

const fs = require('fs')
const http = require('http')
const path = require('path')
const readline = require('readline')
const { spawn } = require('child_process')

const _handleState = new WeakMap()

/**
 * @param {any} handle
 * @returns {boolean}
 */
function isHandleAlive(handle) {
  const checker = handle && _handleState.get(handle)
  return typeof checker === 'function' ? checker() : true
}

/**
 * Locate the compiled `aether-gateway` binary.
 * Priority:
 *   1. `process.env.AETHER_GATEWAY_BIN`
 *   2. Packaged resources path: `<resourcesPath>/bin/aether-gateway[.exe]` or `<resourcesPath>/resources/bin/aether-gateway[.exe]`
 *   3. Repo dev build: `<repo>/services/aether-gateway/aether-gateway[.exe]`
 *
 * @returns {string | null}
 */
function findGatewayBinary() {
  if (Object.prototype.hasOwnProperty.call(process.env, 'AETHER_GATEWAY_BIN')) {
    const override = String(process.env.AETHER_GATEWAY_BIN || '').trim()
    if (!override) return null
    try {
      if (fs.existsSync(override) && fs.statSync(override).isFile()) return override
    } catch {
      return null
    }
    return null
  }

  const binName = process.platform === 'win32' ? 'aether-gateway.exe' : 'aether-gateway'
  const candidates = []

  const resPath = /** @type {any} */ (process).resourcesPath
  if (typeof resPath === 'string' && resPath.length > 0) {
    candidates.push(path.join(resPath, 'bin', binName))
    candidates.push(path.join(resPath, 'resources', 'bin', binName))
  }

  const repoRoot = path.resolve(__dirname, '..', '..', '..')
  candidates.push(path.join(repoRoot, 'services', 'aether-gateway', binName))

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    } catch {
      // continue
    }
  }
  return null
}

/**
 * @returns {boolean}
 */
function isGatewayAvailable() {
  return findGatewayBinary() !== null
}

const MAX_RESPONSE_BYTES = 1024 * 1024

/**
 * Query `/healthz` on a running gateway instance.
 *
 * @param {string} baseUrl
 * @param {number} [timeoutMs]
 * @returns {Promise<import('../../shared/workbench-contracts').GoGatewayHealthz>}
 */
function fetchHealthz(baseUrl, timeoutMs = 2000) {
  return requestJSON(baseUrl, 'GET', '/healthz', { timeoutMs })
}

/**
 * @typedef {import('../../shared/workbench-contracts.gen').GatewayStatus} GatewayStatus
 * @typedef {import('../../shared/workbench-contracts.gen').BroadcastRequest} BroadcastRequest
 * @typedef {import('../../shared/workbench-contracts.gen').BroadcastResponse} BroadcastResponse
 * @typedef {import('../../shared/workbench-contracts').GoGatewayHandle & {
 *   status: (timeoutMs?: number) => Promise<GatewayStatus>,
 *   broadcast: (event: BroadcastRequest, timeoutMs?: number) => Promise<BroadcastResponse>
 * }} GoGatewayHandleV2
 */

/**
 * Resolve base URL string from either a URL string or a gateway handle object.
 * @param {string | { url: string }} target
 * @returns {string}
 */
function resolveBaseUrl(target) {
  if (typeof target === 'string') return target
  if (target && typeof target.url === 'string') return target.url
  throw new TypeError('gateway target must be a base URL string or handle object')
}

/**
 * Perform an HTTP JSON request against the gateway sidecar.
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} pathname
 * @param {object} [opts]
 * @param {string} [opts.token]
 * @param {unknown} [opts.body]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<any>}
 */
function requestJSON(baseUrl, method, pathname, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 3000
  const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  /** @type {Record<string, string>} */
  const headers = {}
  if (opts.token) {
    headers['X-Aether-Gateway-Token'] = opts.token
  }
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json'
    headers['Content-Length'] = String(Buffer.byteLength(payload, 'utf8'))
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const succeed = (val) => {
      if (settled) return
      settled = true
      resolve(val)
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const url = new URL(pathname, baseUrl)
    const req = http.request(url, { method, headers, timeout: timeoutMs }, (res) => {
      let body = ''
      let totalBytes = 0
      let ended = false
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        totalBytes += Buffer.byteLength(chunk, 'utf8')
        if (totalBytes > MAX_RESPONSE_BYTES) {
          const err = new Error(`${pathname} response exceeded ${MAX_RESPONSE_BYTES} bytes`)
          fail(err)
          req.destroy(err)
          return
        }
        body += chunk
      })
      res.on('end', () => {
        ended = true
        if ((res.statusCode || 500) >= 400) {
          fail(new Error(`${pathname} returned HTTP ${res.statusCode}`))
          return
        }
        try {
          succeed(JSON.parse(body))
        } catch (err) {
          fail(err)
        }
      })
      res.once('error', fail)
      res.once('close', () => {
        if (!ended || !res.complete) {
          fail(new Error(`${pathname} response closed prematurely`))
        }
      })
    })
    req.on('timeout', () => {
      const err = new Error(`${pathname} request timed out`)
      fail(err)
      req.destroy(err)
    })
    req.on('error', fail)
    if (payload !== undefined) {
      req.write(payload)
    }
    req.end()
  })
}

/**
 * Query `/v1/status` on a running gateway instance (authenticated when token configured).
 *
 * @param {string | { url: string }} baseUrlOrHandle
 * @param {string} [token]
 * @param {number} [timeoutMs]
 * @returns {Promise<GatewayStatus>}
 */
function getStatus(baseUrlOrHandle, token, timeoutMs = 3000) {
  return requestJSON(resolveBaseUrl(baseUrlOrHandle), 'GET', '/v1/status', { token, timeoutMs })
}

/**
 * Publish a sanitized event to `/v1/broadcast` on a running gateway instance.
 *
 * @param {string | { url: string }} baseUrlOrHandle
 * @param {BroadcastRequest} event
 * @param {string} [token]
 * @param {number} [timeoutMs]
 * @returns {Promise<BroadcastResponse>}
 */
function broadcastEvent(baseUrlOrHandle, event, token, timeoutMs = 3000) {
  return requestJSON(resolveBaseUrl(baseUrlOrHandle), 'POST', '/v1/broadcast', {
    token,
    body: event,
    timeoutMs,
  })
}

/**
 * Start the Go gateway sidecar, wait for its ready signal and `/healthz` probe,
 * and return a handle with `stop()`, `healthz()`, `status()`, and `broadcast()`.
 *
 * @param {import('../../shared/workbench-contracts').GoGatewayStartOptions} [opts]
 * @returns {Promise<GoGatewayHandleV2>}
 */
async function startGateway(opts = {}) {
  const binPath = findGatewayBinary()
  if (!binPath) {
    throw new Error('aether-gateway binary not found (build services/aether-gateway or set AETHER_GATEWAY_BIN)')
  }

  const explicitToken = opts.token ? String(opts.token) : undefined
  const authToken = explicitToken || (process.env.AETHER_GATEWAY_TOKEN ? String(process.env.AETHER_GATEWAY_TOKEN) : undefined)
  const args = ['--listen', opts.listen || '127.0.0.1:0']
  if (explicitToken) args.push('--token', explicitToken)
  if (Array.isArray(opts.upstreams) && opts.upstreams.length > 0) {
    args.push('--upstreams', opts.upstreams.join(','))
  }
  if (opts.webhookSecret) args.push('--webhook-secret', String(opts.webhookSecret))
  if (typeof opts.cooldownMs === 'number' && opts.cooldownMs > 0) {
    args.push('--cooldown-ms', String(Math.round(opts.cooldownMs)))
  }
  if (opts.parentWatch !== false) {
    args.push('--parent-watch')
  }

  const child = spawn(binPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  const readyTimeoutMs = opts.readyTimeoutMs || 8000
  let stderrBuf = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    if (stderrBuf.length < 4096) stderrBuf += chunk
  })

  /** @type {string} */
  const addr = await new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGTERM') } catch {}
      reject(new Error(`aether-gateway startup timed out after ${readyTimeoutMs}ms`))
    }, readyTimeoutMs)

    const rl = readline.createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      if (settled) return
      try {
        const msg = JSON.parse(line.trim())
        if (msg && msg.event === 'ready' && typeof msg.addr === 'string') {
          settled = true
          clearTimeout(timer)
          resolve(msg.addr)
        }
      } catch {
        // ignore non-JSON stdout lines
      }
    })

    child.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })

    child.once('exit', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`aether-gateway exited early (code=${code}, signal=${signal}): ${stderrBuf.trim()}`))
    })
  })

  const url = `http://${addr}`

  let stopped = false
  const stop = () => /** @type {Promise<void>} */ (new Promise((resolve) => {
    if (stopped || child.exitCode !== null || child.signalCode !== null || child.killed) {
      stopped = true
      resolve()
      return
    }
    stopped = true
    const forceTimer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
    }, 3000)
    forceTimer.unref?.()

    child.once('exit', () => {
      clearTimeout(forceTimer)
      resolve()
    })

    try {
      child.stdin.end()
    } catch {}
    try {
      child.kill('SIGTERM')
    } catch {}
  }))

  // Readiness probe via /healthz — always stop the spawned child on probe failure.
  try {
    await fetchHealthz(url, Math.min(3000, readyTimeoutMs))
  } catch (err) {
    try { await stop() } catch {}
    throw err
  }

  const handle = {
    addr,
    url,
    pid: child.pid,
    binPath,
    healthz: () => fetchHealthz(url),
    status: (timeoutMs) => getStatus(url, authToken, timeoutMs),
    broadcast: (event, timeoutMs) => broadcastEvent(url, event, authToken, timeoutMs),
    stop,
  }
  _handleState.set(handle, () => child.exitCode === null && child.signalCode === null && !child.killed && !stopped)
  return handle
}

module.exports = {
  findGatewayBinary,
  isGatewayAvailable,
  fetchHealthz,
  getStatus,
  broadcastEvent,
  startGateway,
  isHandleAlive,
}
