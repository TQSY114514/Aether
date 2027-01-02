// ─────────────────────────────────────────────────────────────────────────────
// index.mjs — TUI 入口（todo 1）。cli.js `aether tui` 动态 import 本模块并调 main()。
// 职责：Node>=22 自检（Ink 7 要求）、--smoke 无 TTY 冒烟、TTY 交互渲染、退出码。
// ─────────────────────────────────────────────────────────────────────────────
import { createElement as h } from 'react'
import { render } from 'ink'
import { PassThrough } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { App } from './App.mjs'
import { tuiReducer, initialTuiState, summarizeState } from './reducer.js'
import { keyToAction } from './keymap.js'

const MIN_NODE_MAJOR = 22

// Alternate Screen Buffer exit fallback (Ink 7 handles normal enter/exit via alternateScreen: true).
const ALT_EXIT = '\x1b[?1049l\x1b[0m'

export async function main(argv = []) {
  const major = Number(process.versions.node.split('.')[0])
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    console.error(`error: aether tui requires Node >= ${MIN_NODE_MAJOR} (current: ${process.versions.node})`)
    return 1
  }
  if (argv.includes('--smoke')) return runSmoke()
  if (!process.stdin.isTTY) {
    console.error('error: aether tui requires a TTY. Run it from a real terminal, or use `aether tui --smoke` for a headless smoke.')
    return 1
  }
  return runInteractive(argv)
}

// TTY 交互模式：接管 alt screen → 渲染全屏 TUI → 退出时恢复。
// 从 argv 提取 --db/--model/--api-key/--api-url/--api-format 传给 App（与 CLI 同语义）。
export function parseTuiOpts(argv = []) {
  const opts = { dbPath: undefined, modelName: undefined, apiKey: undefined, apiUrl: undefined, apiFormat: undefined }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--db') { opts.dbPath = argv[i + 1]; i++; continue }
    if (a === '--model') { opts.modelName = argv[i + 1]; i++; continue }
    if (a === '--api-key') { opts.apiKey = argv[i + 1]; i++; continue }
    if (a === '--status-line') { opts.statusLineCmd = argv[i + 1]; i++; continue }
    if (a === '--tui-log') { opts.tuiLog = argv[i + 1] !== 'false' ? (argv[i + 1] || true) : false; i++; continue }
    if (a === '--api-url') { opts.apiUrl = argv[i + 1]; i++; continue }
    if (a === '--api-format') { opts.apiFormat = argv[i + 1]; i++; continue }
    // ── W2-t15: 启动 resume（--continue 最近会话 / --session <id> / --fork 派生）──
    // --session 值必须为数字；非法值（--session abc / 末尾缺值）静默忽略（不崩溃）。
    if (a === '--continue') { opts.resumeContinue = true; continue }
    if (a === '--session') {
      const v = Number(argv[i + 1])
      if (Number.isFinite(v)) opts.resumeSessionId = v
      i++; continue
    }
    if (a === '--fork') { opts.resumeFork = true; continue }
    if (a.startsWith('--db=')) { opts.dbPath = a.slice(5); continue }
    if (a.startsWith('--model=')) { opts.modelName = a.slice(8); continue }
    if (a.startsWith('--api-key=')) { opts.apiKey = a.slice(10); continue }
    if (a.startsWith('--api-url=')) { opts.apiUrl = a.slice(10); continue }
    if (a.startsWith('--api-format=')) { opts.apiFormat = a.slice(13); continue }
    if (a.startsWith('--session=')) {
      const v = Number(a.slice(10))
      if (Number.isFinite(v)) opts.resumeSessionId = v
      continue
    }
  }
  return opts
}

// 鼠标序列剥离层: SGR 鼠标事件(CSI <b;x;y M)直接 consume 并 emit 'mouse' 事件,
// 不进入 ink 的键盘解析器——否则 CSI 序列会卡住流式 parser, 后续输入被吞。
// 非 TTY(--smoke/管道)直接用原始 stdin, 避免包装层在无 TTY 时阻塞。
export function createTuiStdin(real) {
  const pt = new PassThrough()
  const decoder = new StringDecoder('utf8')
  let pendingEsc = ''
  let flushTimer = null
  const clearFlush = () => { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null } }
  const flushPending = () => {
    clearFlush()
    if (pendingEsc) {
      const out = pendingEsc
      pendingEsc = ''
      pt.write(out)
    }
  }
  pt.isTTY = !!real.isTTY
  pt.setRawMode = (m) => { if (real.setRawMode) real.setRawMode(m); return pt }
  pt.setEncoding = (e) => { if (real.setEncoding) real.setEncoding(e); return pt }
  pt.ref = () => { if (real.ref) real.ref(); return pt }
  pt.unref = () => { if (real.unref) real.unref(); return pt }
  const onData = (chunk) => {
    clearFlush()
    const decoded = typeof chunk === 'string' ? chunk : decoder.write(chunk || Buffer.alloc(0))
    if (!decoded) return
    let s = pendingEsc + decoded
    pendingEsc = ''
    // Strip complete SGR mouse sequences (CSI <b;x;yM or m) and emit 'mouse' events.
    s = s.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_m, btn) => {
      pt.emit('mouse', Number(btn))
      return ''
    })
    // Hold an incomplete SGR mouse prefix at chunk tail until the next chunk arrives.
    const partialMatch = s.match(/\x1b(?:\[(?:<[\d;]*)?)?$/)
    if (partialMatch && partialMatch[0].length < 24) {
      const tail = partialMatch[0]
      if (tail.startsWith('\x1b[<') || tail === '\x1b[' || tail === '\x1b') {
        pendingEsc = tail
        s = s.slice(0, s.length - tail.length)
        if (tail === '\x1b' || tail === '\x1b[') {
          flushTimer = setTimeout(flushPending, 25)
          if (typeof flushTimer.unref === 'function') flushTimer.unref()
        }
      }
    }
    if (s) pt.write(s)
  }
  real.on('data', onData)
  if (typeof real.resume === 'function') real.resume()
  pt._cleanup = () => {
    clearFlush()
    real.removeListener('data', onData)
    flushPending()
    const rest = decoder.end()
    if (rest) pt.write(rest)
  }
  return pt
}

function runInteractive(argv) {
  const { dbPath, modelName, apiKey, apiUrl, apiFormat, statusLineCmd, tuiLog, resumeContinue, resumeSessionId, resumeFork } = parseTuiOpts(argv)
  const tuiStdin = process.stdin.isTTY ? createTuiStdin(process.stdin) : process.stdin
  // Fallback exit cleanup in case of hard exit; Ink 7 alternateScreen handles normal teardown.
  const restoreScreen = () => {
    try { process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?25h' + ALT_EXIT) } catch {}
  }
  process.on('exit', restoreScreen)
  return new Promise((resolve) => {
    const { unmount, waitUntilExit } = render(
      h(App, { dbPath, modelName, apiKey, apiUrl, apiFormat, statusLineCmd, tuiLog, resumeContinue, resumeSessionId, resumeFork, stdin: tuiStdin }),
      {
        stdin: tuiStdin,
        stdout: process.stdout,
        alternateScreen: true,
        incrementalRendering: true,
        maxFps: 30,
        exitOnCtrlC: false,
      },
    )
    const cleanup = (exitCode, err) => {
      try { tuiStdin._cleanup?.() } catch {}
      process.removeListener('exit', restoreScreen)
      try { unmount() } catch {}
      restoreScreen()
      if (err) console.error(`error: TUI exited with error: ${err?.message || String(err)}`)
      resolve(exitCode)
    }
    waitUntilExit().then(
      () => cleanup(0),
      (err) => cleanup(1, err),
    )
  })
}

// --smoke：无 TTY 下驱动预设键序（与真实 UI 共用同一 reducer + keymap 路径），
// 逐步打印状态机 JSON 序列，退出码 0（F3 冒烟依赖此开关）。
function runSmoke() {
  const steps = [
    { chars: 'abc' },                           // INPUT 在光标处插入 + 光标后移
    { key: { leftArrow: true } },               // INPUT_LEFT 光标 ←
    { key: { name: 'backspace' } },             // INPUT_BACKSPACE 删光标前字符 → 'ac'
    { key: { name: 'return', shift: true } },   // Shift+Enter 换行 → 'ac\n'
    { chars: 'x' },                              // 续行输入 → 'ac\nx'
    { key: { name: 'return' } },                // SUBMIT → user 消息 'ac\nx'(多行保留)
    // W0-t7: 长消息注入 → 展开/折叠/未知 id（消息 id 稳定, 与截断无耦合）
    { action: { type: 'AGENT_END' } },          // 结束首轮运行(SUBMIT 置 running, 需复位)
    { chars: 'x'.repeat(5000) },                // 5000 字输入
    { key: { name: 'return' } },                // SUBMIT → user 消息(5000 字, id=1)
    { action: { type: 'TOGGLE_EXPAND', messageId: 1 } },   // 展开 → expandedMessage=1
    { action: { type: 'TOGGLE_EXPAND', messageId: 1 } },   // 再按折叠 → null
    { action: { type: 'TOGGLE_EXPAND', messageId: 999 } }, // 未知 id → no-op
    { key: { name: 'm' } },                     // MODE_CYCLE ask→plan
    { key: { name: 'm' } },                     // MODE_CYCLE plan→auto
    { key: { name: 'backspace' } },             // INPUT_BACKSPACE（空输入下无副作用）
    // W1-t9: todo 清单（TODO_SET 设置 → 计数; 非数组忽略; RESET 清空）
    { action: { type: 'TODO_SET', todos: [{ id: 1, title: 'x', status: 'pending' }] } },
    { action: { type: 'TODO_SET', todos: 'not-an-array' } },
    // W3-t21: 思考过程块（START 开块清空; DELTA 累积 → thinkingLen; RESET 清除）
    { action: { type: 'THINKING_START' } },
    { action: { type: 'THINKING_DELTA', delta: 'abc' } },
    { action: { type: 'THINKING_END' } },
    { action: { type: 'RESET' } },
    { key: { ctrl: true, name: 'c' } },         // QUIT_INTENT
  ]
  let state = initialTuiState
  const snapshots = []
  for (const step of steps) {
    // chars 走与交互输入一致的语义: 在光标处插入(而非整串替换拼接)
    if (step.chars) state = tuiReducer(state, { type: 'INPUT', value: step.chars })
    if (step.action) state = tuiReducer(state, step.action)
    if (step.key) {
      const action = keyToAction(step.key)
      if (action) state = tuiReducer(state, action)
    }
    snapshots.push(summarizeState(state))
  }
  console.log(JSON.stringify(snapshots, null, 2))
  return 0
}
