#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// ui-screenshot-audit.mjs — Zero-dependency headless Chrome multi-theme visual
// audit for Aether's built renderer (`app/dist/`).
//
// Uses Node >= 22 built-in `http`, `child_process`, and `WebSocket` (CDP).
// Serves `app/dist/` on 127.0.0.1:0, injects a realistic read-only mock
// `window.electronAPI`, captures PNG screenshots across `light` (Atelier),
// `dark` (Foundry), `postdigital` (Drafting), and narrow `1024x720`, and
// asserts zero page errors, non-empty `#root`, and zero horizontal overflow.
//
// Usage:
//   cd app && npm run audit:ui -- --out /tmp/aether-ui-audit
// ─────────────────────────────────────────────────────────────────────────────

import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(__dirname, '..')
const DIST_DIR = path.join(APP_DIR, 'dist')

const args = process.argv.slice(2)
const outFlag = args.indexOf('--out')
const OUT_DIR = outFlag >= 0 && args[outFlag + 1]
  ? path.resolve(args[outFlag + 1])
  : path.join(os.tmpdir(), 'aether-ui-audit')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)
  for (const bin of candidates) {
    try { if (fs.existsSync(bin)) return bin } catch {}
  }
  return null
}

function indexStaticFiles(rootDir) {
  const map = new Map()
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        const rel = '/' + path.relative(rootDir, full).split(path.sep).join('/')
        map.set(rel, full)
      }
    }
  }
  walk(rootDir)
  return map
}

function startStaticServer(rootDir) {
  const fileMap = indexStaticFiles(rootDir)
  const indexFile = fileMap.get('/index.html')
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const rawPath = (req.url || '/').split('?')[0]
      let cleanUrl = '/'
      try { cleanUrl = decodeURIComponent(rawPath) } catch { cleanUrl = '/' }
      const key = cleanUrl === '/' ? '/index.html' : cleanUrl
      const filePath = fileMap.get(key) || indexFile
      if (!filePath) {
        res.writeHead(404); res.end('Not found'); return
      }
      const ext = path.extname(filePath)
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` })
    })
  })
}

function waitForDevToolsWs(chromeProc, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for DevTools WebSocket. stderr:\n${stderr.slice(-800)}`))
    }, timeoutMs)
    chromeProc.stderr.on('data', (chunk) => {
      stderr += String(chunk)
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) {
        clearTimeout(timer)
        resolve(m[1])
      }
    })
    chromeProc.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited early (code=${code}). stderr:\n${stderr.slice(-800)}`))
    })
  })
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.seq = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true })
      this.ws.addEventListener('error', (e) => reject(e.error || new Error('CDP WebSocket error')), { once: true })
    })
    this.ws.addEventListener('message', (evt) => {
      let msg
      try { msg = JSON.parse(String(evt.data)) } catch { return }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolve(msg.result)
      } else if (msg.method) {
        const fns = this.listeners.get(msg.method) || []
        for (const fn of fns) fn(msg.params, msg.sessionId)
      }
    })
  }
  send(method, params = {}, sessionId = undefined, timeoutMs = 30000) {
    const id = ++this.seq
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      this.pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val) },
        reject: (err) => { clearTimeout(timer); reject(err) },
      })
      this.ws.send(JSON.stringify(payload))
    })
  }
  on(method, fn) {
    const list = this.listeners.get(method) || []
    list.push(fn)
    this.listeners.set(method, list)
  }
  close() {
    for (const [, entry] of this.pending) {
      entry.reject(new Error('CDP client closed'))
    }
    this.pending.clear()
    try { this.ws.close() } catch {}
  }
}

function buildMockPreloadScript(theme) {
  return `
  (() => {
    const THEME = ${JSON.stringify(theme)};
    const noop = () => () => {};
    const ok = (extra = {}) => Promise.resolve({ ok: true, ...extra });
    const sessions = [
      {
        id: 1,
        title: 'Audit DeepSeek idle timeout & motion tokens',
        cwd: 'D:\\\\Aether',
        pinned: 1,
        archived: 0,
        status: 'active',
        updated_at: '2026-12-26 12:10:00',
        created_at: '2026-12-26 11:00:00',
        provider_id: 1,
        model_id: 'deepseek-chat',
      },
      {
        id: 2,
        title: 'Sync trilingual README acknowledgements',
        cwd: 'D:\\\\Aether',
        pinned: 0,
        archived: 0,
        status: 'active',
        updated_at: '2026-12-26 10:30:00',
        created_at: '2026-12-26 09:40:00',
        provider_id: 1,
        model_id: 'deepseek-reasoner',
      },
    ];
    const messages = [
      {
        id: 101,
        session_id: 1,
        role: 'user',
        content: 'Check why DeepSeek official API streams hit a 30s timeout and polish motion tokens.',
        created_at: '2026-12-26 11:02:00',
      },
      {
        id: 102,
        session_id: 1,
        role: 'assistant',
        status: 'success',
        model_used: 'deepseek-chat',
        provider_used: 1,
        token_count: 684,
        thinking_content: 'Inspecting chat-send.handler.js and streamTimeout.js for flat abort timers...',
        thinking_duration_ms: 4200,
        content: [
          'Found the root cause: \`chat-send.handler.js\` wrapped the stream in a flat **30s** non-resettable \`setTimeout\`.',
          '',
          '### Summary of Changes',
          '- Switched to resettable \`createIdleTimeout\` (**120s** idle, **30m** cap).',
          '- Added Fluent 2 / Carbon \`--space-*\` and \`--ctrl-h-*\` tokens in \`index.css\`.',
          '',
          '\`\`\`ts',
          'const idle = createIdleTimeout(controller.signal, { idleMs: 120000 })',
          '\`\`\`',
        ].join('\\n'),
        created_at: '2026-12-26 11:02:45',
      },
    ];
    const providers = [
      { id: 1, name: 'DeepSeek', api_format: 'openai', base_url: 'https://api.deepseek.com/v1', is_active: 1, enabled: 1 },
    ];
    const models = [
      { id: 'deepseek-chat', model_name: 'deepseek-chat', display_name: 'DeepSeek Chat', provider_id: 1, context_window: 128000 },
      { id: 'deepseek-reasoner', model_name: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner', provider_id: 1, context_window: 128000 },
    ];
    const prs = [
      { number: 166, title: 'docs: sync trilingual README acknowledgements', state: 'MERGED', isDraft: false, headRefName: 'docs/sync-acknowledgements-notices', url: 'https://github.com/TQSY114514/Aether/pull/166' },
      { number: 165, title: 'fix(timeout): resettable idle timeout & UI polish', state: 'MERGED', isDraft: false, headRefName: 'feat/timeout-ui-motion-docs', url: 'https://github.com/TQSY114514/Aether/pull/165' },
    ];
    const subagents = [
      {
        id: 'sa_audit_1',
        parentSessionId: 1,
        name: 'UI Audit Worker',
        role: 'review',
        status: 'completed',
        task: 'Verify contrast and reduced-motion states across light, dark, and postdigital themes.',
        providerName: 'DeepSeek',
        modelId: 'deepseek-chat',
        latencyMs: 1840,
        ttftMs: 420,
        inputTokens: 1240,
        outputTokens: 310,
      },
    ];

    const settingsStore = {
      theme: THEME,
      lang: 'zh-CN',
      language: 'zh-CN',
      fallback_timeout_ms: '120000',
      onboarding_completed: '1',
      workspace_rail_open: '1',
      workspace_rail_tab: 'overview',
      workspace_rail_width: '400',
      last_cwd: 'D:\\\\Aether',
    };

    const proxyHandler = {
      get(_target, prop) {
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        const name = String(prop);
        if (name.startsWith('on')) return noop;
        if (name.startsWith('list') || name === 'history' || name === 'scores') return () => Promise.resolve([]);
        return () => Promise.resolve({ ok: true, items: [], data: [] });
      },
    };
    const makeNs = (overrides = {}) => new Proxy(overrides, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return proxyHandler.get(target, prop);
      },
    });

    window.electronAPI = new Proxy({
      settings: makeNs({
        getAll: () => Promise.resolve({ ...settingsStore }),
        get: (k) => Promise.resolve(settingsStore[k] ?? null),
        set: (k, v) => { settingsStore[k] = String(v); return ok() },
      }),
      flags: makeNs({
        getAll: () => Promise.resolve({}),
        list: () => Promise.resolve([]),
        isEnabled: () => Promise.resolve(false),
        set: () => ok(),
        onChanged: noop,
      }),
      session: makeNs({
        list: () => Promise.resolve(sessions),
        get: (id) => Promise.resolve(sessions.find((s) => s.id === id) || sessions[0]),
        getById: (id) => Promise.resolve(sessions.find((s) => s.id === id) || sessions[0]),
        getMessages: () => Promise.resolve(messages),
        listMessages: () => Promise.resolve(messages),
        getTodos: () => Promise.resolve([]),
        create: () => ok({ id: 3, ...sessions[0] }),
        delete: () => ok({ shadowRemoved: false }),
        update: () => ok(),
        fork: () => ok({ id: 3 }),
      }),
      message: makeNs({
        list: () => Promise.resolve(messages),
        listBySession: () => Promise.resolve(messages),
      }),
      provider: makeNs({
        list: () => Promise.resolve(providers),
        listModels: () => Promise.resolve(models),
      }),
      model: makeNs({
        list: () => Promise.resolve(models),
        listAll: () => Promise.resolve(models),
      }),
      arena: makeNs({
        scores: () => Promise.resolve([]),
        history: () => Promise.resolve([]),
        list: () => Promise.resolve([]),
      }),
      background: makeNs({
        get: () => Promise.resolve(null),
        set: () => ok(),
        clear: () => ok(),
      }),
      chat: makeNs({
        onStreamChunk: noop,
        onThinkingStart: noop,
        onThinkingChunk: noop,
        onThinkingEnd: noop,
        onStatus: noop,
        onMemoryHits: noop,
        onToolCall: noop,
        onToolResult: noop,
        onPlanStep: noop,
        onPlanSnapshot: noop,
        onSubagentEvent: noop,
        onHabitProposed: noop,
        onHabitSuggestion: noop,
        onDistillableWorkflow: noop,
        listPendingApprovals: () => Promise.resolve([]),
      }),
      agent: makeNs({
        getWorkspace: () => Promise.resolve('D:\\\\Aether'),
        hasProjectInstructions: () => Promise.resolve({ has: true, fileName: 'AGENTS.md' }),
        listSubagents: () => Promise.resolve(subagents),
        listActiveSubagents: () => Promise.resolve([]),
        getSubagentTranscript: () => Promise.resolve({ messages: [], toolCalls: [], streamEvents: [] }),
        listSessions: () => Promise.resolve(sessions),
      }),
      git: makeNs({
        status: () => Promise.resolve({ ok: true, isGitRepo: true, hasRepo: true, branch: 'master', isClean: true, files: [], changes: [], added: 0, removed: 0 }),
        diff: () => Promise.resolve({ ok: true, isGitRepo: true, diff: '', files: [], totalAdded: 0, totalRemoved: 0 }),
        diffFiles: () => Promise.resolve({ ok: true, isGitRepo: true, files: [], totalAdded: 0, totalRemoved: 0 }),
        prs: () => Promise.resolve({ ok: true, available: true, prs }),
      }),
      subagent: makeNs({
        list: () => Promise.resolve(subagents),
        listActive: () => Promise.resolve([]),
        listBySession: () => Promise.resolve(subagents),
        getTranscript: () => Promise.resolve({ messages: [], toolCalls: [], streamEvents: [] }),
        onStream: noop,
        onTool: noop,
        onProgress: noop,
      }),
      task: makeNs({
        list: () => Promise.resolve([]),
        listCron: () => Promise.resolve([]),
        onUpdate: noop,
        onProgress: noop,
      }),
      workspace: makeNs({
        listFiles: () => Promise.resolve({ ok: true, files: [], entries: [] }),
        listArtifacts: () => Promise.resolve({ ok: true, artifacts: [] }),
        recentCwds: () => Promise.resolve(['D:\\\\Aether']),
        favoriteCwds: () => Promise.resolve(['D:\\\\Aether']),
      }),
      system: makeNs({
        getPlatform: () => Promise.resolve('win32'),
        getVersion: () => Promise.resolve('1.2.1'),
        clipboardWrite: () => ok(),
        openExternal: () => ok(),
      }),
      memory: makeNs({
        list: () => Promise.resolve([]),
        stats: () => Promise.resolve({ total: 0 }),
      }),
      skills: makeNs({
        list: () => Promise.resolve([]),
      }),
      mcp: makeNs({
        list: () => Promise.resolve([]),
        listServers: () => Promise.resolve([]),
      }),
      usage: makeNs({
        getSummary: () => Promise.resolve({ totalTokens: 684, totalCost: 0.0012 }),
        getSessionUsage: () => Promise.resolve({ inputTokens: 420, outputTokens: 264, cacheReadTokens: 180, cacheWriteTokens: 0, cost: 0.0012 }),
      }),
    }, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        return makeNs();
      },
    });

    try {
      localStorage.setItem('theme', THEME);
      localStorage.setItem('aether_theme', THEME);
      localStorage.setItem('aether.workspaceRail.open', '1');
      localStorage.setItem('aether.workspaceRail.tab', 'overview');
      localStorage.setItem('aether.workspaceRail.width', '400');
    } catch {}
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.setAttribute('data-theme', THEME);
    });
  })();
  `
}

async function captureScenario(cdp, url, scenario) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  const pageErrors = []

  cdp.on('Runtime.exceptionThrown', (params, sid) => {
    if (sid !== sessionId) return
    const desc = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Unknown exception'
    pageErrors.push(String(desc))
  })

  try {
    await cdp.send('Page.enable', {}, sessionId)
    await cdp.send('Runtime.enable', {}, sessionId)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: scenario.width,
      height: scenario.height,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId)
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: buildMockPreloadScript(scenario.theme),
    }, sessionId)

    await cdp.send('Page.navigate', { url }, sessionId)
    await new Promise((r) => setTimeout(r, 1800))

    // Enforce target theme / direction attributes and let styles settle
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(scenario.theme)});
        document.documentElement.setAttribute('dir', ${JSON.stringify(scenario.dir || 'ltr')});
        return document.documentElement.getAttribute('data-theme');
      })()`,
    }, sessionId)
    await new Promise((r) => setTimeout(r, 400))

    if (scenario.clickTab) {
      await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
          const target = tabs.find(el => (el.getAttribute('aria-label') || el.getAttribute('title') || '').includes(${JSON.stringify(scenario.clickTab)})) || tabs[0];
          target?.click();
          return Boolean(target);
        })()`,
      }, sessionId)
      await new Promise((r) => setTimeout(r, 500))
    }

    if (scenario.clickButtonText) {
      await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const btns = Array.from(document.querySelectorAll('button'));
          const target = btns.find(el => (el.textContent || '').trim().includes(${JSON.stringify(scenario.clickButtonText)}));
          target?.click();
          return Boolean(target);
        })()`,
      }, sessionId)
      await new Promise((r) => setTimeout(r, 700))
    }

    const probeRes = await cdp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const root = document.getElementById('root');
        const rect = root ? root.getBoundingClientRect() : { width: 0, height: 0 };
        const text = root ? (root.innerText || '').trim() : '';
        const errorBoundary = text.includes('出错了') || text.includes('Something went wrong');
        const scrollWidth = document.documentElement.scrollWidth;
        const innerWidth = window.innerWidth;
        const theme = document.documentElement.getAttribute('data-theme');
        const bg = getComputedStyle(document.body).backgroundColor;
        const hasCustomBg = Boolean(document.querySelector('img[src*="object Object"], [data-custom-bg="true"]'));
        let clippedCount = 0;
        const checkEls = document.querySelectorAll('section[aria-label] > button, [role="tablist"]');
        for (const el of checkEls) {
          const style = getComputedStyle(el);
          if ((style.overflowX === 'hidden' || style.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1) {
            clippedCount++;
          }
        }
        return { width: rect.width, height: rect.height, textLen: text.length, errorBoundary, scrollWidth, innerWidth, theme, bg, hasCustomBg, clippedCount };
      })()`,
    }, sessionId)

    const metrics = probeRes?.result?.value || {}
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId)
    const outPath = path.join(OUT_DIR, scenario.file)
    fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'))

    const ok = pageErrors.length === 0
      && !metrics.errorBoundary
      && !metrics.hasCustomBg
      && metrics.clippedCount === 0
      && metrics.textLen > 20
      && metrics.height > 0
      && metrics.scrollWidth <= metrics.innerWidth
    return { scenario: scenario.file, outPath, ok, metrics, pageErrors }
  } finally {
    try { await cdp.send('Target.closeTarget', { targetId }) } catch {}
  }
}

async function waitForChildExit(proc, timeoutMs = 3000) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch {}
      resolve()
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    proc.once('exit', () => { clearTimeout(timer); resolve() })
  })
}

async function main() {
  const allowSkip = process.argv.includes('--allow-skip')
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    console.log('[audit:ui] SKIP: app/dist/index.html not found. Run `npx vite build` first.')
    process.exit(allowSkip ? 0 : 2)
  }
  const chromeBin = findChromeBinary()
  if (!chromeBin) {
    console.log('[audit:ui] SKIP: No Chrome/Chromium/Edge binary found (set CHROME_BIN to override).')
    process.exit(allowSkip ? 0 : 2)
  }

  let userDataDir = null
  let server = null
  let chromeProc = null
  let cdp = null

  try {
    fs.mkdirSync(OUT_DIR, { recursive: true })
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ui-audit-'))
    const srv = await startStaticServer(DIST_DIR)
    server = srv.server
    const url = srv.url

    chromeProc = spawn(chromeBin, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] })

    const wsUrl = await waitForDevToolsWs(chromeProc)
    cdp = new CdpClient(wsUrl)
    await cdp.ready

    const scenarios = [
      { file: '01-atelier-light-1440x900.png', theme: 'light', width: 1440, height: 900 },
      { file: '02-foundry-dark-1440x900.png', theme: 'dark', width: 1440, height: 900 },
      { file: '03-drafting-postdigital-1440x900.png', theme: 'postdigital', width: 1440, height: 900 },
      { file: '04-atelier-narrow-1024x720.png', theme: 'light', width: 1024, height: 720 },
      { file: '05-overview-open-1440x900.png', theme: 'light', width: 1440, height: 900, clickTab: 'Overview' },
      { file: '06-settings-1440x900.png', theme: 'light', width: 1440, height: 900, clickButtonText: '设置' },
      { file: '07-arena-1440x900.png', theme: 'light', width: 1440, height: 900, clickButtonText: '竞技场' },
      { file: '08-rtl-1440x900.png', theme: 'light', width: 1440, height: 900, dir: 'rtl' },
    ]

    const results = []
    for (const s of scenarios) {
      results.push(await captureScenario(cdp, url, s))
    }

    console.log(JSON.stringify({ outDir: OUT_DIR, results }, null, 2))
    const failed = results.filter((r) => !r.ok)
    if (failed.length > 0) {
      console.error(`[audit:ui] FAIL: ${failed.length}/${results.length} scenario(s) failed assertions.`)
      process.exitCode = 1
    } else {
      console.log(`[audit:ui] OK: ${results.length}/${results.length} screenshots captured cleanly in ${OUT_DIR}`)
    }
  } finally {
    cdp?.close()
    if (chromeProc && chromeProc.exitCode === null && chromeProc.signalCode === null) {
      try { chromeProc.kill('SIGTERM') } catch {}
      await waitForChildExit(chromeProc, 3000)
    }
    try { server?.close() } catch {}
    if (userDataDir) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }) } catch {}
    }
  }
}

main().catch((err) => {
  console.error('[audit:ui] ERROR:', err)
  process.exit(1)
})
