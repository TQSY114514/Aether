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

/**
 * Locate the compiled `aether-gateway` binary.
 * Priority:
 *   1. `process.env.AETHER_GATEWAY_BIN`
 *   2. Packaged resources path: `<resourcesPath>/bin/aether-gateway[.exe]`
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

/**
 * Query `/healthz` on a running gateway instance.
 *
 * @param {string} baseUrl
 * @param {number} [timeoutMs]
 * @returns {Promise<import('../../shared/workbench-contracts').GoGatewayHealthz>}
 */
function fetchHealthz(baseUrl, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const url = new URL('/healthz', baseUrl)
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        if ((res.statusCode || 500) >= 400) {
          reject(new Error(`healthz returned HTTP ${res.statusCode}`))
          return
        }
        try {
          resolve(JSON.parse(body))
        } catch (err) {
          reject(err)
        }
      })
    })
    req.on('timeout', () => {
      req.destroy(new Error('healthz request timed out'))
    })
    req.on('error', reject)
  })
}

/**
 * Start the Go gateway sidecar, wait for its ready signal and `/healthz` probe,
 * and return a handle with `stop()` and `healthz()`.
 *
 * @param {import('../../shared/workbench-contracts').GoGatewayStartOptions} [opts]
 * @returns {Promise<import('../../shared/workbench-contracts').GoGatewayHandle>}
 */
async function startGateway(opts = {}) {
  const binPath = findGatewayBinary()
  if (!binPath) {
    throw new Error('aether-gateway binary not found (build services/aether-gateway or set AETHER_GATEWAY_BIN)')
  }

  const args = ['--listen', opts.listen || '127.0.0.1:0']
  if (opts.token) args.push('--token', String(opts.token))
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

  // Readiness probe via /healthz
  await fetchHealthz(url, Math.min(3000, readyTimeoutMs))

  let stopped = false
  const stop = () => new Promise((resolve) => {
    if (stopped || child.exitCode !== null || child.killed) {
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
      // Trigger graceful shutdown via stdin EOF (--parent-watch) and SIGTERM
      child.stdin.end()
    } catch {}
    try {
      child.kill('SIGTERM')
    } catch {}
  })

  return {
    addr,
    url,
    pid: child.pid,
    binPath,
    healthz: () => fetchHealthz(url),
    stop,
  }
}

module.exports = {
  findGatewayBinary,
  isGatewayAvailable,
  fetchHealthz,
  startGateway,
}
