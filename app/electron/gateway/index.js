// ───────────────────────────────────────────────────────────────────────────
// Gateway — multi-channel agent control (P2-2).
//
// Allows controlling the same agent from multiple messaging platforms:
//   - Web (HTTP webhook / WebSocket)
//   - Telegram (bot API)
//   - Discord (bot API)
//   - CLI (local terminal)
//
// Architecture:
//   Channel (interface) → Gateway (manager) → Agent (execution)
//
// Each channel:
//   - Receives messages from its platform
//   - Normalizes to a standard message format
//   - Routes to the agent via the gateway
//   - Sends the agent's reply back to the platform
//
// The gateway maintains a session per channel+user so conversations
// are isolated per platform but share the same agent core.
// ───────────────────────────────────────────────────────────────────────────

const { runAgent } = require('../llm/agentCore')
const { openDatabase, resolveProviderModel } = require('../llm/agentCore')
const log = require('../logger')

// ── Channel interface ─────────────────────────────────────────────────────

class Channel {
  constructor(config, gateway) {
    this.config = config
    this.gateway = gateway
    this.status = 'disconnected'
  }

  async start() { throw new Error('Channel.start() not implemented') }
  async stop() { throw new Error('Channel.stop() not implemented') }
  async send(recipientId, message) { throw new Error('Channel.send() not implemented') }
  normalizeMessage(raw) { return { userId: 'anonymous', text: String(raw), timestamp: Date.now() } }
}

// ── Webhook Channel (HTTP-based, for testing / custom integrations) ───────

const crypto = require('crypto')

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest()
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest()
  return crypto.timingSafeEqual(digestA, digestB)
}

const SECRET_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-webhook-secret',
  'cookie',
  'set-cookie',
])

function isSecretHeaderName(name) {
  const lower = String(name || '').toLowerCase().trim()
  return SECRET_HEADER_NAMES.has(lower) || lower.startsWith('x-hub-signature')
}

function stripSecretHeaders(headers) {
  const out = {}
  if (!headers || typeof headers !== 'object') return out
  for (const [k, v] of Object.entries(headers)) {
    if (isSecretHeaderName(k)) continue
    out[k.toLowerCase()] = v
  }
  return out
}

function isSensitivePayloadKey(key) {
  const lower = String(key || '').toLowerCase().trim()
  return (
    lower === 'secret' ||
    lower === 'password' ||
    lower === 'passwd' ||
    lower === 'token' ||
    lower === 'access_token' ||
    lower === 'refresh_token' ||
    lower === 'auth_token' ||
    lower === 'api_key' ||
    lower === 'apikey' ||
    lower === 'x-api-key' ||
    lower === 'authorization' ||
    lower === 'cookie' ||
    lower === 'set-cookie' ||
    lower === 'private_key' ||
    lower === 'webhook_secret' ||
    lower === 'client_secret' ||
    lower === 'signature' ||
    lower.includes('secret') ||
    lower.includes('api_key') ||
    lower.includes('password') ||
    lower.startsWith('x-hub-signature')
  )
}

function redactWebhookPayload(value, depth = 0) {
  if (depth > 8 || value == null) return value
  if (Array.isArray(value)) return value.map(item => redactWebhookPayload(item, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (isSensitivePayloadKey(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = redactWebhookPayload(v, depth + 1)
      }
    }
    return out
  }
  return value
}

class WebhookChannel extends Channel {
  constructor(config, gateway) {
    super(config, gateway)
    this.port = config.port || 3080
    // QVD-2026-57410 defense: bind to loopback (127.0.0.1) by default to prevent 0.0.0.0 exposure
    this.host = config.host || '127.0.0.1'
    this.secret = config.secret || ''
    this.server = null
  }

  async start() {
    const http = require('http')
    this.server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/webhook') {
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.on('end', () => {
          try {
            const data = JSON.parse(body)
            if (this.secret && !safeTimingEqual(String(data.secret || ''), String(this.secret))) {
              res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unauthorized' })); return
            }
            const msg = this.normalizeMessage(data, req.headers)
            this.gateway.handleMessage(this, msg)
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'ok' }))
          } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Bad Request' }))
          }
        })
      } else if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'ok', channel: 'webhook' }))
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not Found' }))
      }
    })
    return new Promise((resolve, reject) => {
      this.server.listen(this.port, this.host, err => {
        if (err) reject(err)
        else { this.status = 'connected'; resolve() }
      })
    })
  }

  async stop() {
    if (this.server) { this.server.close(); this.status = 'disconnected' }
  }

  async send(recipientId, message) {
    // Webhook channel: POST to a callback URL if configured
    if (this.config.callbackUrl) {
      try {
        const http = require('http')
        const data = JSON.stringify({ recipientId, message })
        const url = new URL(this.config.callbackUrl)
        const req = http.request({
          hostname: url.hostname, port: url.port, path: url.pathname,
          method: 'POST', headers: { 'Content-Type': 'application/json' },
        }, () => {})
        req.write(data); req.end()
      } catch (e) { log.warn('Webhook send failed:', e.message) }
    }
  }

  normalizeMessage(raw, headers) {
    const sanitized = redactWebhookPayload(raw && typeof raw === 'object' ? raw : {})
    const safeHeaders = stripSecretHeaders(headers || sanitized.headers)
    if (sanitized && typeof sanitized === 'object' && sanitized.headers) {
      sanitized.headers = safeHeaders
    }
    const textVal = (typeof sanitized.text === 'string' && sanitized.text)
      || (typeof sanitized.message === 'string' && sanitized.message)
      || JSON.stringify(sanitized)
    return {
      userId: sanitized.userId || sanitized.chatId || 'anonymous',
      text: textVal,
      timestamp: sanitized.timestamp || Date.now(),
      headers: safeHeaders,
      platform: 'webhook',
    }
  }
}

// ── Telegram Channel (stub — requires bot token) ─────────────────────────

class TelegramChannel extends Channel {
  constructor(config, gateway) {
    super(config, gateway)
    this.token = config.token || ''
    this.polling = null
  }

  async start() {
    if (!this.token) { log.warn('Telegram: no token configured'); return }
    // In production: use node-telegram-bot-api or grammY
    // For now, mark as connected (polling would be implemented here)
    this.status = 'connected'
    log.info(`Telegram channel started (token: ${this.token.slice(0, 8)}...)`)
  }

  async stop() {
    if (this.polling) { clearInterval(this.polling); this.polling = null }
    this.status = 'disconnected'
  }

  async send(recipientId, message) {
    if (!this.token) return
    // In production: use Telegram Bot API
    log.info(`Telegram send to ${recipientId}: ${message.slice(0, 100)}`)
  }

  normalizeMessage(raw) {
    return {
      userId: String(raw.from?.id || raw.chat?.id || 'anonymous'),
      text: raw.text || raw.body || JSON.stringify(raw),
      timestamp: raw.date || Date.now(),
      platform: 'telegram',
    }
  }
}

// ── Discord Channel (stub — requires bot token) ──────────────────────────

class DiscordChannel extends Channel {
  constructor(config, gateway) {
    super(config, gateway)
    this.token = config.token || ''
    this.client = null
  }

  async start() {
    if (!this.token) { log.warn('Discord: no token configured'); return }
    // In production: use discord.js
    this.status = 'connected'
    log.info(`Discord channel started (token: ${this.token.slice(0, 8)}...)`)
  }

  async stop() {
    if (this.client) { /* client.destroy() */ }
    this.status = 'disconnected'
  }

  async send(recipientId, message) {
    if (!this.token) return
    log.info(`Discord send to ${recipientId}: ${message.slice(0, 100)}`)
  }

  normalizeMessage(raw) {
    return {
      userId: raw.author?.id || raw.userId || 'anonymous',
      text: raw.content || raw.text || JSON.stringify(raw),
      timestamp: raw.createdTimestamp || Date.now(),
      platform: 'discord',
    }
  }
}

// ── Gateway Manager ───────────────────────────────────────────────────────

class Gateway {
  constructor() {
    this.channels = new Map()  // name → Channel
    this.sessions = new Map()   // channel:userId → sessionId
    this.config = {}
  }

  loadConfig(db) {
    try {
      const row = db.getSetting('gateway.config')
      if (row) this.config = JSON.parse(row)
    } catch {}
  }

  saveConfig(db) {
    try {
      db.setSetting('gateway.config', JSON.stringify(this.config))
    } catch {}
  }

  addChannel(name, type, config) {
    if (this.channels.has(name)) throw new Error(`Channel ${name} already exists`)
    const channel = type === 'webhook' ? new WebhookChannel(config, this)
      : type === 'telegram' ? new TelegramChannel(config, this)
      : type === 'discord' ? new DiscordChannel(config, this)
      : null
    if (!channel) throw new Error(`Unknown channel type: ${type}`)
    this.channels.set(name, channel)
    return channel
  }

  async startChannel(name) {
    const channel = this.channels.get(name)
    if (!channel) throw new Error(`Channel ${name} not found`)
    await channel.start()
    return channel
  }

  async stopChannel(name) {
    const channel = this.channels.get(name)
    if (!channel) return
    await channel.stop()
  }

  async stopAll() {
    for (const [name, ch] of this.channels) {
      try { await ch.stop() } catch {}
    }
  }

  async handleMessage(channel, msg) {
    const key = `${channel.constructor.name}:${msg.userId}`
    let sessionId = this.sessions.get(key)

    if (!sessionId) {
      // Create new session for this channel+user
      try {
        const db = this.config.db
        if (db) {
          const info = db.createSession({ title: `${msg.platform}:${msg.userId}`, persona_id: null })
          sessionId = info?.lastInsertRowid || info
          this.sessions.set(key, sessionId)
        }
      } catch {}
    }

    // Route to agent
    const db = this.config.db
    if (!db || !sessionId) return

    const providerModel = resolveProviderModel(db, this.config.provider || {})
    if (!providerModel) return

    try {
      const result = await runAgent({
        prompt: msg.text,
        provider: providerModel.provider,
        model: providerModel.model,
        agentMode: this.config.agentMode || 'auto',
        workspace: this.config.workspace,
        sessionId,
        db,
      })

      // Send reply back to channel
      await channel.send(msg.userId, result.text || '(no response)')
    } catch (e) {
      await channel.send(msg.userId, `Error: ${e.message}`)
    }
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────

const gateway = new Gateway()

module.exports = {
  Gateway,
  gateway,
  Channel,
  WebhookChannel,
  TelegramChannel,
  DiscordChannel,
  stripSecretHeaders,
  redactWebhookPayload,
  isSecretHeaderName,
}
