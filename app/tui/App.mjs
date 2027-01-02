// ─────────────────────────────────────────────────────────────────────────────
// App.mjs — TUI 根组件（todo 1）+ 权限审批面板 + diff/回滚（todo 4）
// createElement 风格、无 JSX：Node v24 无法加载 .jsx（ISSUE-01 实证），且引入
// 加载器会违反「新依赖仅限纯 JS」护栏——故组件一律用 react.createElement 手写。
// ─────────────────────────────────────────────────────────────────────────────
import { createElement as h, useEffect, useReducer, useRef, useCallback, useState, useMemo } from 'react'
import { createRequire } from 'node:module'
import { readFileSync, existsSync, writeFileSync, appendFileSync, rmSync } from 'node:fs'
import { execFile } from 'node:child_process' // W3-t19: !shell 执行 / W3-t23: git diff
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Box, Text, useInput, useApp, useStdout } from 'ink'
import { tuiReducer, initialTuiState } from './reducer.js'
import { T, GLYPHS, SPINNER, truncateMid, estimateMessageRows } from './theme.js'
import { HeaderBar, WelcomeView, MessageBlock, ToolRow, TurnReceipt, ThinkingRow, DiffView, Composer, StatusLine, ModalShell } from './components.js'

const cjsRequire = createRequire(import.meta.url)
import { runSession, createTuiPermissionHandler, decidePermission, toolToSnapshotPath, injectSteering, resolveSessionResources } from './runSession.js'
import { createAllowRulesStore, decideTuiPermission } from './allowRules.js'
import { mergeRules, filterRules } from './permDialog.js' // W4-t25: /permissions 对话框纯逻辑
import { buildDiff, rollbackChange } from './rollback.js'
import { parseSessionCommand, SLASH_COMMANDS } from './sessionCommands.js'
import { openSessionDb, listSessions, forkSession, getTimeline } from './sessionTree.js'
import { loadSessionMessages, loadSessionTitle, findMostRecentSession } from './sessionLoad.js'
import { taskDbAdapter } from '../electron/llm/taskDbAdapter.js'
import { resolveProviderModel, runAgent } from '../electron/llm/agentCore.js'
import { buildCompactPlan, rebuildMessages, syncCompactToDb, userAssistantIndexOf, userAssistantCount, COMPRESS_KEEP_LAST } from './compact.js'
import { estimateMessagesTokens, buildContextLine } from './contextInfo.js'
import { findUndoBoundary, syncUndoToDb } from './undo.js'
import { buildRecapFallback, truncateRecap, resolveRecapKey, buildRecapMessages, RECAP_INSTRUCTION } from './recap.js'
import { searchMemory } from './memorySearch.js'
import { TOOL_STATUS, summarizeArgs } from './toolCards.js'
import { listModels } from './models.js'
import { dispatchKey, resolveMode } from './keyHandlers.js'
import { wheelDelta } from './wheel.js'
import { resolveFileRefs, globCandidates } from './fileRef.js' // W3-t18: @文件引用
import { parseShellLine, formatShellContext, truncateOutput, formatRecentShellContext, isBlockedShellCommand, SHELL_CONTEXT_MAX } from './shellExec.js' // W3-t19: !shell
import { resolveEditorCommand, editorTempPath, readEditorResult, spawnEditor } from './editor.js' // W3-t20: 外部编辑器
import { favoriteKey, toggleFavorite, recordRecent, cycleRecent } from './favorites.js' // W3-t22: 模型收藏
import { parseDiffStat, splitDiffFiles, diffToViewLines } from './diffParse.js' // W3-t23: /diff 查看器
import { loadKeybindings } from './keybindings.js'
import { loadAuthKeys, saveAuthKey } from './authStore.js'
import { isLegacyConsole } from './terminal.js'
import { SidebarPanel, SubagentOverlay, computeSidebarLayout, createSubagentOverlayState } from './sidebar.js'

// Semantic palette alias backed by theme.js (single source of truth).
const C = {
  primary: T.accent,
  user: T.green,
  assistant: T.text,
  tool: T.amber,
  sys: T.muted,
  error: T.red,
  dim: T.muted,
  subtle: T.subtle,
  bgHighlight: T.surfaceActive,
  warning: T.amber,
  success: T.green,
}

// 通用列表行（opencode DialogSelect 行样式）：选中高亮 primary + bgHighlight
function SelectRow({ label, idx, i, marker = GLYPHS.selected }) {
  return h(Text, {
    color: i === idx ? C.primary : T.textSoft,
    backgroundColor: i === idx ? C.bgHighlight : undefined,
    bold: i === idx,
  }, `${i === idx ? `${marker} ` : '  '}${label}`)
}

// 会话标题显示截断（纯展示层, 不改 DB）: DB 存完整首条消息(上限 200 字),
// 列表/时间线只显示前 60 字——终端面板宽度有限, 防长标题撑爆布局。
function displayTitle(title) {
  return truncateMid(title || '(untitled)', 60)
}

// 消息区窗口化常量: 最多渲染最近 MSG_WINDOW 条(其余靠 PgUp/PgDn 翻页)
const MSG_WINDOW = 40
// 工具行默认窗口化数量（防多轮工具调用把终端撑爆引发重绘卡顿）
const TOOL_WINDOW = 10

// 权限审批面板（OpenCode 风格）：←→ 选择四档（once/session/always/reject），Enter 确认。
function PermissionDetail({ perm }) {
  const a = perm.args || {}
  if ((perm.name === 'bash' || perm.name === 'run_command') && a.command) return h(Text, { color: T.amber }, `$ ${a.command}`)
  if ((perm.name === 'edit' || perm.name === 'write' || perm.name === 'edit_file' || perm.name === 'write_file') && (a.filePath || a.path)) return h(Text, { color: T.cyan }, `file: ${a.filePath || a.path}`)
  if ((perm.name === 'read' || perm.name === 'read_file' || perm.name === 'list' || perm.name === 'glob') && (a.path || a.pattern)) return h(Text, { color: T.cyan }, `path: ${a.path || a.pattern}`)
  if (perm.name === 'grep' && (a.pattern || a.path)) return h(Text, { color: T.cyan }, `pattern: ${a.pattern}${a.path ? ` in ${a.path}` : ''}`)
  return null
}

function PermissionPanel({ perm, permIdx, width }) {
  const options = [
    { key: 'y', label: 'Allow once', color: T.green, icon: GLYPHS.check },
    { key: 's', label: 'Allow session', color: T.cyan, icon: '◎' },
    { key: 'a', label: 'Allow always', color: T.amber, icon: '★' },
    { key: 'n', label: 'Reject', color: T.red, icon: GLYPHS.toolErr },
  ]
  return h(ModalShell, {
    title: `${GLYPHS.warn} Permission · ${perm.name}`,
    hint: `risk: ${perm.risk}`,
    borderColor: C.warning,
    width,
  },
    h(PermissionDetail, { perm }),
    h(Text, { color: T.muted, wrap: 'wrap' }, String(summarizeArgs(perm.args) || '').slice(0, 120)),
    perm.reason ? h(Text, { color: T.muted }, `policy: ${perm.reason}`) : null,
    h(Box, { flexDirection: 'column', marginTop: 1, flexShrink: 0 },
      options.map((opt, i) => {
        const active = i === permIdx
        return h(Box, {
          key: opt.key,
          flexDirection: 'row',
          flexShrink: 0,
          backgroundColor: active ? C.bgHighlight : undefined,
        },
          h(Text, { color: active ? opt.color : T.muted, bold: active }, active ? `${GLYPHS.selected} ` : '  '),
          h(Text, { color: active ? opt.color : T.muted }, `${opt.icon} `),
          h(Text, { color: active ? T.textStrong : T.textSoft, bold: active }, opt.label),
          h(Text, { color: T.muted }, `  [${opt.key}]`),
        )
      })),
    h(Text, { color: T.muted }, '↑↓ / ←→ select · Enter confirm · Esc deny'),
  )
}

export function App({ dbPath, modelName, apiKey, apiUrl, apiFormat, statusLineCmd, stdin: stdinProp, tuiLog, resumeContinue, resumeSessionId, resumeFork }) {
  const { stdin, stdout, exit } = useApp()
  const { stdout: inkStdout } = useStdout()
  const activeStdout = inkStdout || stdout || process.stdout
  const [termSize, setTermSize] = useState(() => ({
    columns: activeStdout && Number.isFinite(activeStdout.columns) && activeStdout.columns > 0 ? activeStdout.columns : 80,
    rows: activeStdout && Number.isFinite(activeStdout.rows) && activeStdout.rows > 0 ? activeStdout.rows : 24,
  }))
  const termCols = termSize.columns
  const termRows = termSize.rows
  const termColsRef = useRef(termCols)
  termColsRef.current = termCols
  useEffect(() => {
    if (!activeStdout || typeof activeStdout.on !== 'function') return
    const onResize = () => {
      const columns = Number.isFinite(activeStdout.columns) && activeStdout.columns > 0 ? activeStdout.columns : 80
      const rows = Number.isFinite(activeStdout.rows) && activeStdout.rows > 0 ? activeStdout.rows : 24
      setTermSize((prev) => (prev.columns === columns && prev.rows === rows ? prev : { columns, rows }))
    }
    activeStdout.on('resize', onResize)
    return () => {
      if (typeof activeStdout.off === 'function') activeStdout.off('resize', onResize)
      else if (typeof activeStdout.removeListener === 'function') activeStdout.removeListener('resize', onResize)
    }
  }, [activeStdout])
  const [state, realDispatch] = useReducer(tuiReducer, initialTuiState)
  // 诊断日志(--tui-log <path>): 记录所有 dispatch 动作与时间戳, 排查无输出问题
  const dispatch = useCallback((a) => {
    if (tuiLog) {
      try {
        const p = tuiLog === true ? join(homedir(), '.aether-tui.log') : tuiLog
        appendFileSync(p, JSON.stringify({ t: Date.now(), type: a.type, text: a.text, delta: a.delta, name: a.name }) + '\n')
      } catch {}
    }
    realDispatch(a)
  }, [tuiLog])
  const hasRunningSubagent = Array.isArray(state.subagents) && state.subagents.some((s) => s && s.status === 'running')
  const runningSubagentCount = Array.isArray(state.subagents) ? state.subagents.filter((s) => s && s.status === 'running').length : 0
  const abortRef = useRef(null)
  useEffect(() => () => { try { abortRef.current?.abort() } catch {} }, [])
  // Resolve primary model once on mount for display only; don't overwrite state.modelName
  // so colliding model names across enabled providers never redirect the first prompt.
  const [defaultModelLabel, setDefaultModelLabel] = useState(null)
  useEffect(() => {
    if (state.modelName || modelName) return
    let db = null
    try {
      db = openSessionDb(dbPath)
      if (!db) return
      const resolved = resolveProviderModel(db, {})
      if (resolved && resolved.model && resolved.model.model_name) {
        setDefaultModelLabel(resolved.model.model_name)
      }
    } catch {} finally {
      try { db?.close() } catch {}
    }
  }, [dbPath, modelName, state.modelName])
  // 模型 context_window 缓存（供右侧侧边栏上下文百分比条复用）
  const [contextLimit, setContextLimit] = useState(null)
  useEffect(() => {
    let db = null
    try {
      db = openSessionDb(dbPath)
      if (!db) { setContextLimit(null); return }
      const resolved = resolveProviderModel(db, { modelName: state.modelName || modelName })
      if (resolved && resolved.model && resolved.model.id != null) {
        const row = db.prepare('SELECT context_window FROM model WHERE id = ?').get(resolved.model.id)
        setContextLimit(row && Number(row.context_window) > 0 ? Number(row.context_window) : null)
      } else {
        setContextLimit(null)
      }
    } catch {
      setContextLimit(null)
    } finally {
      try { db?.close() } catch {}
    }
  }, [dbPath, state.modelName, modelName])
  const sessionBusyRef = useRef(false)
  // W2-t16: /delete 两步确认——pendingDeleteRef 持有待确认删除的 dbSessionId;
  // 任何其他命令/普通输入都会清除（见 handleCommand 入口与 startSession）。
  const pendingDeleteRef = useRef(null)
  // /handoff 两步预览/编辑/确认——持有 { parentSessionId, title, prompt, source }
  const pendingHandoffRef = useRef(null)
  const handoffEpochRef = useRef(0)
  const handoffInFlightRef = useRef(false)
  const allowRulesRef = useRef(null)
  // W4-t24: 三态规则存储（allow/deny/ask）。创建时从 settings 表载入持久化规则
  // （loadPersistedRules 已复制进内存 Map, db 连接用完即关——不跨渲染持有连接）。
  // 无库/不可读 → 降级为仅内存规则（不抛错）。
  if (!allowRulesRef.current) {
    let db = null
    try { db = openSessionDb(dbPath) } catch {}
    allowRulesRef.current = createAllowRulesStore({ db })
    try { db?.close() } catch {}
  }
  const resolveRef = useRef(null)
  const workspaceRef = useRef(process.cwd())
  // W3-t19: !shell 上下文缓冲（最近 ≤5 条; 下次提交时前置注入模型; 内存态）
  const shellContextRef = useRef([])
  // W3-t22: 最近使用模型（内存列表, 最前 = 最近, 上限 5; F2 循环）
  const recentModelsRef = useRef([])
  // 命令历史(↑↓ 回填, 上限 100 条, 去重)
  const historyRef = useRef([])
  const historyIdxRef = useRef(-1)
  // W1（t10-t14）: 命令 handler 内部读取的最新状态（避免 useCallback 闭包过期;
  // 每渲染刷新, handleCommand 依赖数组保持 [dbPath, state.currentSessionId] 不变）
  const latestState = useRef(state)
  latestState.current = state
  // 斜杠补全 / Ctrl+P 面板 / 模型选择器 / leader key（UI 本地状态，不进核心状态机）
  const [slashIdx, setSlashIdx] = useState(0)
  useEffect(() => { setSlashIdx(0) }, [state.input])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(false)
  const [paletteIdx, setPaletteIdx] = useState(0)
  const [paletteFilter, setPaletteFilter] = useState('')
  // W1-t9: todo 清单面板（Claude Code Ctrl+T 同款; App 本地状态, 不进核心状态机）
  const [todoOpen, setTodoOpen] = useState(false)
  // /subagents 子代理检视器浮层: null=关闭, { idx, selectedId, scrollOffset }=打开
  const [subagentOverlay, setSubagentOverlay] = useState(null)
  // 侧边栏或子代理检视器可见且有运行中子代理时，每秒刷新 elapsed 计时
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [spinnerIdx, setSpinnerIdx] = useState(0)
  useEffect(() => {
    if (!hasRunningSubagent || (!state.sidebarOpen && !subagentOverlay)) return
    setNowMs(Date.now())
    const t = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(t)
  }, [hasRunningSubagent, state.sidebarOpen, subagentOverlay])
  useEffect(() => {
    if ((!state.running && !hasRunningSubagent) || (!state.sidebarOpen && !subagentOverlay)) return
    const t = setInterval(() => setSpinnerIdx((i) => (i + 1) % SPINNER.length), 140)
    return () => clearInterval(t)
  }, [state.running, hasRunningSubagent, state.sidebarOpen, subagentOverlay])
  // 模型选择器: null=关闭, { models, idx, filter }=打开（opencode DialogSelect 风格）
  const [modelPicker, setModelPicker] = useState(null)
  // W3-t18: @文件候选面板: null=关闭, { items, idx, tokenStart, partial }=打开
  // （App 本地状态, 不进核心状态机; resolveMode 中 filePick 优先于 base）
  const [filePick, setFilePick] = useState(null)
  // W3-t23: /diff 聚合查看器: null=关闭, { files: [{path, added, removed, lines}], idx, mode: 'file'|'all' }
  const [diffView, setDiffView] = useState(null)
  // 会话时间线(leader g): null=关闭, { sessions, idx }=祖先链
  const [timeline, setTimeline] = useState(null)
  // 帮助屏(lazygit '?' 式): 快捷键表
  const [helpOpen, setHelpOpen] = useState(false)
  // rewind 检查点面板(Esc Esc): { points, idx } — 带快照的工具卡(最新在前)
  const [rewindOpen, setRewindOpen] = useState(false)
  const [rewindIdx, setRewindIdx] = useState(0)
  const [rewindPoints, setRewindPoints] = useState([])
  // plan 模式完成后的三选项高亮(自动接受/手动接受/继续规划)
  const [planChoice, setPlanChoice] = useState(0)
  // 分层 Esc: 空输入第一次 Esc 待命(1.5s 超时), 再按打开 rewind
  const escArmedRef = useRef(false)
  // 自定义状态栏输出(statusLineCmd 脚本 stdout)
  const [statusBarExtra, setStatusBarExtra] = useState('')
  // 用户键位重绑(热加载一次; keybindings.json 修改需重启)
  const keybindings = useMemo(() => loadKeybindings(), [])
  // 权限选项高亮(opencode: Allow once / Always / Reject)
  const [permIdx, setPermIdx] = useState(0)
  // W4-t25: /permissions 交互对话框（App 本地状态, 不进核心状态机）:
  // { rules: [{key,name,ruleKey,decision,source}], idx, filter } — 打开时快照合并列表,
  // 增删后重建（session/persisted 合并, 来源标注）
  const [permDialog, setPermDialog] = useState(null)
  // leader key（opencode ctrl+x 风格）: 按下后 1.2s 内等待第二个键
  const [leaderArmed, setLeaderArmed] = useState(false)
  // 消息区滚动偏移（0 = 跟随最新）
  const [scrollOffset, setScrollOffset] = useState(0)
  const PALETTE_ITEMS = ['New chat', 'Model', 'Sidebar', 'Subagents', 'History (sessions)', 'Timeline', 'Export JSONL', 'Help', 'Quit']

  // 右侧工作台侧边栏开关（Ctrl+B / /sidebar / 命令面板共用）
  const toggleSidebar = useCallback((explicitOpen) => {
    const nextOpen = typeof explicitOpen === 'boolean' ? explicitOpen : !latestState.current.sidebarOpen
    dispatch({ type: 'SIDEBAR_SET', open: nextOpen })
    const layout = computeSidebarLayout({ sidebarOpen: nextOpen, columns: termColsRef.current })
    if (layout.autoHidden) {
      dispatch({ type: 'STATUS', text: layout.hint })
    } else {
      dispatch({ type: 'STATUS', text: nextOpen ? 'sidebar: 已展开 (Ctrl+B 切换)' : 'sidebar: 已收起 (Ctrl+B 切换)' })
    }
  }, [dispatch])

  // 打开 /subagents 子代理检视器浮层
  const openSubagents = useCallback((subagentId = null) => {
    const list = latestState.current.subagents || []
    setNowMs(Date.now())
    setSubagentOverlay(createSubagentOverlayState(subagentId, list))
    dispatch({
      type: 'STATUS',
      text: list.length
        ? `subagents: ${list.length} 个 — ↑↓ 选择 · Enter 详情 · Esc 关闭`
        : 'subagents: 暂无子代理记录 (Esc 关闭)',
    })
  }, [dispatch])

  // todo 4：TUI 键盘应答权限回调（B2 接线 a 方案 → agentCore.runAgent 透传）。
  // 审批模式包装(opencode 离散预设): manual=询问 / auto-edits=edit·write 自动放行 /
  // plan=写工具直接拒绝(只读规划) / dontask=仅 allow 规则放行（W4-t26）。
  // W4-t24 决策顺序（写死语义）: deny 规则 > 只读自动放行 > 审批模式 > allow 规则 > 询问。
  // 保留 takeSnapshot 挂载。
  // 权限规则作用域 id: 跟随当前 DB 会话派生——SESSION_USE/RESET 切换会话后,
  // 会话级审批不再跨会话生效（CodeRabbit #48 复审意见）。持久化层不带会话
  // 维度, 'always' 的双写副本仍全局有效。
  const permScope = `tui:${state.dbSessionId ?? 'anon'}`

  // 首轮审批落在 tui:anon（DB 会话行尚未建立）; 会话行建好后把孤儿规则迁移
  // 到正式作用域, 保证「本会话免问」跨轮次持续生效（CodeRabbit #48 复审 R2）。
  useEffect(() => {
    if (!state.dbSessionId) return
    const store = allowRulesRef.current
    const orphan = store.list('tui:anon')
    if (!orphan.length) return
    for (const r of orphan) store.setSessionRule(`tui:${state.dbSessionId}`, r.key, r.decision)
    store.clear('tui:anon')
  }, [state.dbSessionId])

  const basePermission = useMemo(
    () => createTuiPermissionHandler({ dispatch, allowRules: allowRulesRef.current, sessionId: permScope, resolveRef }),
    [dispatch, permScope],
  )
  const approvalModeOverrideRef = useRef(null)
  const tuiPermission = useCallback((perm) => {
    // W4-t24/26: 决策核心收敛到纯函数 decideTuiPermission（allowRules.js, 可单测）:
    // deny 规则 > 只读自动放行 > 审批模式 > dontask(仅 allow) > allow 规则 > 询问;
    // 返回 null 表示 ask/无规则 → 走 basePermission 询问面板（弹窗）。
    const d = allowRulesRef.current.decision(permScope, perm.name, perm.args)
    const activeApprovalMode = approvalModeOverrideRef.current || latestState.current.approvalMode
    const r = decideTuiPermission({ decision: d, name: perm.name, approvalMode: activeApprovalMode })
    if (r == null) return basePermission(perm)
    return Promise.resolve(r)
  }, [basePermission, permScope])
  tuiPermission.takeSnapshot = basePermission.takeSnapshot

  // ask_user 工具应答: 结构化提问面板(↑↓ 选择 / Enter 确认 / Esc 取消)
  const askUserResolveRef = useRef(null)
  const tuiAskUser = useCallback((questions) => {
    return new Promise((resolve) => {
      askUserResolveRef.current = resolve
      dispatch({ type: 'ASK_USER_SET', questions })
    })
  }, [dispatch])

  const startSession = useCallback(async (promptText) => {
    if (sessionBusyRef.current) return
    pendingDeleteRef.current = null // W2-t16: 普通输入取消待确认的删除
    pendingHandoffRef.current = null
    handoffInFlightRef.current = false
    handoffEpochRef.current += 1
    sessionBusyRef.current = true
    try {
      // W3-t18: @文件引用注入（≤50KB 内容块 / 超限截断标注 / 缺失原样保留）
      // W3-t19: 最近 !shell 上下文块前置注入（模型可见上次命令输出）
      const fileRefResult = resolveFileRefs(promptText, workspaceRef.current)
      const filePrompt = fileRefResult.prompt
      const shellCtx = formatRecentShellContext(shellContextRef.current)
      const finalPrompt = shellCtx ? `${shellCtx}\n\n${filePrompt}` : filePrompt
      // LP1: 模型可见的注入上下文随 turn 落库（模型可见 ⟺ 日志可重建）——
      // (a) 成功解析的 @文件（r.token 含 '@' 前缀, 如 '@a.txt'）;
      // (b) 最近 !shell 缓冲（与 formatRecentShellContext 同集合: 尾部
      //     SHELL_CONTEXT_MAX 条, 输出已在 runShell 截断 8KB）。
      // steering 注入运行中经 steering 模块直达循环, 不在此列（见 docs）。
      const injectedContext = [
        ...fileRefResult.refs.filter((r) => r.ok && r.content).map((r) => ({ kind: 'file', label: r.token, content: r.content })),
        ...shellContextRef.current.slice(-SHELL_CONTEXT_MAX).map((e) => ({ kind: 'shell', label: `!${e.command}`, content: e.output })),
      ]
      // 新一轮且尚无 DB 会话 = 上一次尝试未走到 SESSION_ID_SET（失败/中断）:
      // 清掉其遗留在临时作用域 tui:anon 的审批, 不让后续尝试继承
      // （CodeRabbit #48 复审 R3; 成功尝试的规则已迁移走, 这里只清孤儿）。
      if (!state.dbSessionId && allowRulesRef.current.list('tui:anon').length) {
        allowRulesRef.current.clear('tui:anon')
      }
      const ac = new AbortController()
      abortRef.current = ac
      const result = await runSession({
        dbPath,
        modelName: state.modelName || modelName,   // /model 优先于 CLI 参数
        apiKey,
        apiUrl,
        apiFormat,
        prompt: finalPrompt,
        agentMode: state.mode,
        personaId: state.currentPersonaId,
        dbSessionId: state.dbSessionId,  // W0-t3: 复用 /use /fork 的 DB 会话行；null → runSession 新建
        injectedContext,                 // LP1: @文件 / !shell 注入上下文落库
        signal: ac.signal,
        dispatch,
        requestPermission: tuiPermission,
        onAskUser: tuiAskUser,
      })
      // W0-t3: 回填实际使用的 DB 会话 id（首轮创建 / 既有会话复用）
      if (result && result.dbSessionId != null) {
        dispatch({ type: 'SESSION_ID_SET', sessionId: result.dbSessionId })
      }
    } catch (err) {
      // 错误以 [sys] 消息可见呈现（仅改状态栏会被 AGENT_END 重置吞掉）。
      // 超时/中止转友好文案(adapter 60s 请求超时)
      const raw = err && err.message ? err.message : String(err)
      const friendly = /abort|timeout/i.test(raw) && !/HTTP/.test(raw)
        ? 'API 请求超时(60s) — 请检查网络或 provider 配置'
        : raw
      dispatch({ type: 'APPEND_SYSTEM', text: `error: ${friendly}` })
      dispatch({ type: 'AGENT_END' })
    } finally {
      abortRef.current = null
      approvalModeOverrideRef.current = null
      sessionBusyRef.current = false
    }
  }, [dbPath, modelName, state.mode, state.modelName, state.dbSessionId, tuiPermission])

  // ── W3-t19: !shell 模式（'!' 开头且非 '!!' 转义 → 执行命令, 不跑 agent）────
  // Windows 执行: cmd.exe /d /s /c <line>（/d 忽略注册表 autorun, /s 保留引号语义）。
  // 安全: 必须过 isBlockedShellCommand（sandbox.js 破坏性 blocklist 镜像, 不裸奔）;
  // 输出 ≤8KB 截断 + 退出码; 结果以 [sys] 行显示 + 注入 user 消息（对话上下文）;
  // shellContextRef 缓冲供下次提交前置注入（模型可见）。
  const runShell = useCallback((text) => {
    const parsed = parseShellLine(text)
    if (!parsed) return
    pendingDeleteRef.current = null
    pendingHandoffRef.current = null
    handoffInFlightRef.current = false
    handoffEpochRef.current += 1
    // 与 enter 提交同款清理: 清输入 + 入历史（重复 push 由去重兜底）
    historyRef.current = [...historyRef.current.filter((x) => x !== text), text].slice(-100)
    historyIdxRef.current = -1
    dispatch({ type: 'INPUT', value: '' })
    dispatch({ type: 'STATUS', text: '!shell: 执行中…' })
    dispatch({ type: 'APPEND_SYSTEM', text: `$ !${parsed.line}` })
    const run = async () => {
      // ── W4 钩子: deny 规则接入点（!shell 与 run_command 同规则; 持久化 deny
      // 层命中即拒绝, 不执行不注入上下文——会话级规则目前只有 'a' 产生的 allow,
      // 故此处实际生效的是持久化 deny）──
      const deny = allowRulesRef.current.decision(permScope, 'run_command', { command: parsed.line })
      if (deny === 'deny') {
        const key = `${allowRulesRef.current.keyOf('run_command', { command: parsed.line })}`
        dispatch({ type: 'APPEND_SYSTEM', text: `!shell denied: run_command:${key} (permission rule)` })
        dispatch({ type: 'STATUS', text: `!shell denied by permission rule` })
        return
      }
      // 破坏性命令拦截（sandbox.js 同规则）; 拒绝则不执行、不注入上下文
      const gate = isBlockedShellCommand(parsed.line)
      if (!gate.ok) {
        dispatch({ type: 'APPEND_SYSTEM', text: `!shell blocked: ${gate.reason}` })
        dispatch({ type: 'STATUS', text: `!shell blocked: ${gate.reason}` })
        return
      }
      let output = ''
      let exitCode = 1
      try {
        const { stdout, stderr } = await new Promise((resolve, reject) => {
          execFile('cmd.exe', ['/d', '/s', '/c', parsed.line], {
            cwd: workspaceRef.current,
            timeout: 30000,             // 30s 超时
            maxBuffer: 8 * 1024 * 1024, // 防大输出爆内存
            windowsHide: true,
          }, (err, so, se) => {
            if (err) reject(Object.assign(err, { stdout: so, stderr: se }))
            else resolve({ stdout: so, stderr: se })
          })
        })
        output = String(stdout || '') + (stderr ? (stdout ? '\n' : '') + String(stderr) : '')
        exitCode = 0
      } catch (err) {
        output = String(err.stdout || '') + (err.stderr ? (err.stdout ? '\n' : '') + String(err.stderr) : '')
        exitCode = err.code != null ? err.code : 1
      }
      const truncated = truncateOutput(output, 8000)
      // 显示: 命令 + 输出以 [sys] 行呈现（用户立即看到执行了什么）
      dispatch({ type: 'APPEND_SYSTEM', text: `[exit ${exitCode}] ${truncated}`.trim() })
      // 注入: user 消息带 [shell: !cmd] 上下文块（对话内载体）+ 缓冲（下次提交前置）
      const block = formatShellContext(parsed.line, truncated, exitCode)
      shellContextRef.current = [...shellContextRef.current, { command: parsed.line, output: truncated, exitCode }].slice(-5)
      dispatch({ type: 'APPEND_USER', text: `!${parsed.line}${block}`, ephemeral: true })
      dispatch({ type: 'STATUS', text: `!shell: exit ${exitCode}` })
    }
    run()
  }, [dispatch, permScope])

  // ── W3-t20: 外部编辑器（Ctrl+X e; $EDITOR/$VISUAL, 回退 notepad.exe）──────
  // 流程: 当前输入写入临时文件 → 生成编辑器（detached, TUI 保持响应）→
  // 等待进程关闭（实测直接 spawn 的 notepad 在 Windows 上 close 即用户关闭）→
  // 读回内容 replace 输入框; 空文件 → 取消保留原输入; 临时文件删除。
  // 快速退出且内容未变 → 短轮询防御兜底（其他机器 notepad 立即返回的场景）。
  const openEditor = useCallback(async () => {
    const file = editorTempPath()
    const original = latestState.current.input
    try {
      writeFileSync(file, original, 'utf8')
    } catch (err) {
      dispatch({ type: 'STATUS', text: `editor: 无法创建临时文件 (${err && err.message ? err.message : String(err)})` })
      return
    }
    const editorCmd = resolveEditorCommand()
    dispatch({ type: 'STATUS', text: 'editor: 打开中… (保存并关闭编辑器返回)' })
    const { child, wait } = spawnEditor(editorCmd, file)
    // 5 分钟看门狗: 超时终止, 不悬挂
    const watchdog = setTimeout(() => {
      try { child.kill() } catch {}
      dispatch({ type: 'STATUS', text: 'editor: 超时(5分钟), 已终止编辑器' })
    }, 5 * 60 * 1000)
    const t0 = Date.now()
    await wait
    clearTimeout(watchdog)
    // 快速退出(<800ms) → 可能 GUI 编辑器立即返回: 短轮询等文件写入（防御）
    if (Date.now() - t0 < 800) {
      const until = Date.now() + 10000
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 400))
        const probe = readEditorResult(file)
        if (probe != null && probe !== original) break
      }
    }
    const content = readEditorResult(file)
    try { rmSync(file, { force: true }) } catch {}
    if (content == null || content.trim() === '') {
      dispatch({ type: 'STATUS', text: 'editor: 取消（空文件）' })
      return
    }
    if (content === original) {
      dispatch({ type: 'STATUS', text: 'editor: 未修改（无变化）' })
      return
    }
    dispatch({ type: 'INPUT', value: content, replace: true })
    dispatch({ type: 'STATUS', text: `editor: 已回填 ${content.length} 字符` })
  }, [dispatch])

  // 打开模型选择器(读 DB 启用模型; /model、Ctrl+P Model、leader m 共用)
  const openModelPicker = useCallback(() => {
    const db = openSessionDb(dbPath)
    let models = []
    let favorites = new Set()
    try { models = listModels(db) } catch {}
    // W3-t22: 读取收藏（settings 表 model.favorite.<name>）→ Set, 选择器标星
    try {
      const adapter = taskDbAdapter(db)
      for (const m of models) {
        if (adapter.getSetting(favoriteKey(m.model_name)) === '1') favorites.add(m.model_name)
      }
    } catch {}
    try { db?.close() } catch {}
    if (models.length) setModelPicker({ models, idx: 0, filter: '', favorites })
    else dispatch({ type: 'STATUS', text: '未配置模型 — 运行 /provider add 配置提供方' })
  }, [dbPath])

  // ── W3-t22: Ctrl+F 收藏/取消当前模型（settings 表持久化, 重启仍在）──────
  const toggleModelFavorite = useCallback(() => {
    const name = latestState.current.modelName
    if (!name) { dispatch({ type: 'STATUS', text: '暂无当前模型 — 先 /model 或 Ctrl+X m 选择' }); return }
    const db = openSessionDb(dbPath)
    try {
      const adapter = taskDbAdapter(db)
      const next = toggleFavorite(adapter.getSetting(favoriteKey(name)))
      adapter.setSetting(favoriteKey(name), next)
      dispatch({ type: 'STATUS', text: next === '1' ? `★ 已收藏: ${name}` : `已取消收藏: ${name}` })
    } catch (err) {
      dispatch({ type: 'STATUS', text: `收藏失败: ${err && err.message ? err.message : String(err)}` })
    } finally {
      try { db?.close() } catch {}
    }
  }, [dbPath, dispatch])

  // ── W3-t22: F2 循环最近使用模型（内存列表, 状态栏显示）──────────────────
  const cycleRecentModel = useCallback(() => {
    const next = cycleRecent(recentModelsRef.current, latestState.current.modelName)
    if (!next) {
      dispatch({ type: 'STATUS', text: '暂无最近模型 — 使用过的模型会记录在此 (F2 循环)' })
      return
    }
    dispatch({ type: 'MODEL_SET', name: next })
    dispatch({ type: 'STATUS', text: `model: ${next} (最近循环)` })
  }, [dispatch])

  // 模型切换后记录到最近列表（覆盖 /model、选择器、F2 全部路径）
  useEffect(() => {
    if (state.modelName) {
      recentModelsRef.current = recordRecent(recentModelsRef.current, state.modelName)
    }
  }, [state.modelName])

  // ── W3-t18: @文件候选面板（词首 @ → glob 候选; 打字/退格同步; 无 @ → 关闭）──
  const syncFilePick = useCallback(() => {
    const s = latestState.current
    const input = s.input
    // 运行中 / 斜杠命令 / 无输入 → 关闭（Tab 等键不被候选面板抢占）
    if (s.running || !input || input.startsWith('/')) { setFilePick(null); return }
    // 词首 @ token: 行首或紧跟空白的 @（词中 @ 不触发）
    const m = input.match(/(?:^|\s)@([^\s@"']*)$/)
    if (!m) { setFilePick(null); return }
    const partial = m[1]
    const tokenStart = m.index + (m[0][0] === ' ' ? 1 : 0)
    const items = globCandidates(partial, workspaceRef.current, 30)
    // 保持 idx 在范围内（候选变化后不越界）
    setFilePick((prev) => ({ items, idx: Math.min(prev ? prev.idx : 0, Math.max(0, items.length - 1)), tokenStart, partial }))
  }, [])

  // 候选态 Enter: 用完整 @path 替换部分 token（继续编辑, 不提交）
  const acceptFilePick = useCallback(() => {
    const fp = filePick
    setFilePick(null)
    if (!fp) return
    const item = fp.items[fp.idx]
    if (!item) return
    const token = `@${item.path}`
    const s = latestState.current
    const tokenEnd = fp.tokenStart + 1 + fp.partial.length
    dispatch({ type: 'INPUT', value: s.input.slice(0, fp.tokenStart) + token + s.input.slice(tokenEnd), replace: true })
  }, [filePick, dispatch])

  // 会话列表(Ctrl+P History / leader l / /sessions 共用)
  const openSessions = useCallback(() => {
    const db = openSessionDb(dbPath)
    let rows = []
    try { rows = listSessions(db) || [] } catch {}
    try { db?.close() } catch {}
    dispatch({ type: 'SESSIONS_SET', sessions: rows })
    if (rows.length > 0) setSessionsOpen(true)
    else dispatch({ type: 'STATUS', text: 'no saved sessions' })
  }, [dbPath])

  // 会话时间线(leader g / 未来命令): 当前会话的父链
  const openTimeline = useCallback(() => {
    const db = openSessionDb(dbPath)
    let chain = []
    try { chain = getTimeline(db, state.currentSessionId) } catch {}
    try { db?.close() } catch {}
    if (chain.length > 1) setTimeline({ sessions: chain, idx: 0 })
    else dispatch({ type: 'STATUS', text: 'timeline: 当前会话无父链(仅自身)' })
  }, [dbPath, state.currentSessionId])

  // rewind 检查点: 列出带快照的工具卡(最新在前), Esc Esc 打开
  const openRewind = useCallback(() => {
    const points = state.toolCalls
      .map((c, i) => ({ i, card: c }))
      .filter((x) => x.card.snapshot)
      .reverse()
    if (!points.length) { dispatch({ type: 'STATUS', text: 'rewind: 暂无检查点(尚无带快照的工具调用)' }); return }
    setRewindPoints(points)
    setRewindIdx(0)
    setRewindOpen(true)
  }, [state.toolCalls])

  // 执行 rewind: 恢复选中检查点的快照 + 截断对话/工具卡到该点之前
  const doRewind = useCallback(async () => {
    const pt = rewindPoints[rewindIdx]
    if (!pt) return
    const card = pt.card
    try {
      const filePath = toolToSnapshotPath(card.name, card.args) || (card.snapshot ? card.snapshot.path : null)
      await rollbackChange({ snapshot: card.snapshot, filePath, cwd: workspaceRef.current })
      dispatch({ type: 'TRUNCATE', messages: state.messages.slice(0, pt.i + 1), toolCalls: state.toolCalls.slice(0, pt.i) })
      dispatch({ type: 'STATUS', text: `rewound to ${card.name} checkpoint` })
    } catch (err) {
      dispatch({ type: 'STATUS', text: `rewind failed: ${err && err.message ? err.message : String(err)}` })
    }
  }, [rewindPoints, rewindIdx, state.messages, state.toolCalls])

  // plan 模式完成后用户选择"实施" → 提交实施指令（同步传入新审批模式避开旧闭包）
  const startPlan = useCallback((nextApprovalMode) => {
    if (nextApprovalMode) approvalModeOverrideRef.current = nextApprovalMode
    const msg = '请实施上述计划。'
    dispatch({ type: 'SUBMIT', text: msg })
    startSession(msg)
  }, [dispatch, startSession])

  // plan 边沿检测: running true→false 且 approvalMode==='plan' → 弹三选项
  const prevRunningRef = useRef(false)
  useEffect(() => {
    if (prevRunningRef.current && !state.running && state.approvalMode === 'plan' && !state.planDone) {
      dispatch({ type: 'PLAN_DONE', on: true })
    }
    prevRunningRef.current = state.running
  }, [state.running, state.approvalMode, state.planDone])

  // 终端检测: cmd/ConHost 下 ink 渲染会残留/抽搐/错位(用户实测),
  // 启动时提示一次建议 Windows Terminal(不刷屏)。
  useEffect(() => {
    if (isLegacyConsole()) {
      dispatch({ type: 'STATUS', text: '终端: cmd/ConHost — 建议使用 Windows Terminal(渲染更稳定)' })
    }
  }, [])

  // ── W2-t15: 启动 resume（--continue / --session <id> / --fork）──────────
  // 挂载时一次性加载历史: --session <id> → 该会话; --continue → 最近会话;
  // --fork 叠加 → 先派生新行（parent_session_id 指向目标）再进入空会话。
  // 无 flag → 保持 fresh-start（不触碰 DB）。
  // 后续 turn 复用 dbSessionId（SESSION_USE/SESSION_FORK 已置）→ runSession 追加
  // 到该行（W0-t3 行为，已验证）。
  const resumeDoneRef = useRef(false)
  useEffect(() => {
    if (resumeDoneRef.current) return
    resumeDoneRef.current = true
    const want = resumeContinue || resumeSessionId != null || resumeFork
    if (!want) return
    const db = openSessionDb(dbPath)
    try {
      if (!db) {
        dispatch({ type: 'STATUS', text: 'resume: 未找到数据库（--db 路径不存在或不可读）' })
        return
      }
      // 目标会话: --session <id> 优先, 否则 --continue 取最近
      let targetId = null
      let targetTitle = null
      if (resumeSessionId != null) {
        targetId = Number(resumeSessionId)
        targetTitle = loadSessionTitle(db, targetId)
        if (targetTitle == null && !db.prepare('SELECT id FROM session WHERE id = ?').get(targetId)) {
          dispatch({ type: 'STATUS', text: `会话不存在: #${targetId}` })
          return
        }
      } else {
        const recent = findMostRecentSession(db)
        if (!recent) {
          dispatch({ type: 'STATUS', text: 'resume: 无历史会话 — 开始全新会话' })
          return
        }
        targetId = recent.id
        targetTitle = recent.title
      }
      if (resumeFork) {
        // 派生: 新行 parent_session_id → 目标会话; 载入空会话（fork 后从空白继续）
        const r = forkSession(db, { title: null, parentSessionId: targetId })
        const forkedId = Number(r.lastInsertRowid)
        dispatch({ type: 'SESSION_FORK', sessionId: forkedId, parentId: targetId, title: 'fork' })
        dispatch({ type: 'SESSIONS_SET', sessions: listSessions(db) })
        dispatch({ type: 'STATUS', text: `forked from #${targetId} → 新会话 #${forkedId}` })
      } else {
        const messages = loadSessionMessages(db, targetId)
        dispatch({ type: 'MESSAGES_LOAD', messages })
        dispatch({ type: 'SESSIONS_SET', sessions: listSessions(db) })
        dispatch({ type: 'SESSION_USE', sessionId: targetId })
        dispatch({ type: 'STATUS', text: `resumed session #${targetId}${targetTitle ? ` ${targetTitle}` : ''}` })
      }
    } catch (err) {
      dispatch({ type: 'STATUS', text: `resume failed: ${err && err.message ? err.message : String(err)}` })
    } finally {
      try { db?.close() } catch {}
    }
  }, [])

  // 分层 Esc 超时解除（修复 ref.current 在 deps 里永不触发的 bug）
  const escTimerRef = useRef(null)
  useEffect(() => () => { if (escTimerRef.current) clearTimeout(escTimerRef.current) }, [])

  // 自定义状态栏(Claude statusLine 模式): 执行脚本, stdout 显示在状态栏
  useEffect(() => {
    if (!statusLineCmd) return
    let cancelled = false
    let timer = null
    const run = async () => {
      try {
        const { execFile } = await import('node:child_process')
        const { promisify } = await import('node:util')
        const out = await promisify(execFile)(statusLineCmd, [], { timeout: 3000, windowsHide: true })
        if (!cancelled) setStatusBarExtra(String(out.stdout || '').trim().slice(0, 60))
      } catch { /* 脚本失败不打扰 */ }
    }
    run()
    timer = setInterval(run, 5000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [statusLineCmd])

  // 鼠标滚轮支持(SGR 1006): 滚轮滚动消息区(与 PgUp/PgDn 同语义, 逐行 ±1)。
  // 事件由 index 的剥离层 consume 后 emit 'mouse'(不经过 ink parser)。
  // 开启 1000(按下事件)+1006(SGR 编码); 退出时恢复, 不影响终端选择复制(Shift 拖选)。
  // W0-t8 门控: 非 base 态(模态打开/权限/diff/steering/askUser/planDone)与
  // 输入非空、运行中一律忽略——与 keyHandlers resolveMode 同条件, 滚轮不与
  // 输入框/模态打架。ctxRef 每次渲染刷新, 监听器无需重订阅。
  useEffect(() => {
    if (!stdin || !stdout) return
    if (!stdin.isTTY) return
    stdout.write('\x1b[?1000h\x1b[?1006h')
    const onMouse = (btn) => {
      const ctx = ctxRef.current
      if (!ctx || resolveMode(ctx) !== 'base') return // 模态/面板打开 → 不滚动
      if (ctx.state.running || ctx.state.input) return
      const d = wheelDelta(btn)
      if (d === 0) return
      setScrollOffset((o) => {
        // Match keyboard/viewport clamp so wheel scrolling reaches older messages even with < MSG_WINDOW rows.
        const max = Math.max(0, ctx.state.messages.length - 1)
        return Math.min(max, Math.max(0, o + d))
      })
    }
    stdin.on('mouse', onMouse)
    return () => {
      stdout.write('\x1b[?1000l\x1b[?1006l')
      stdin.removeListener('mouse', onMouse)
    }
  }, [stdin, stdout])

  // leader key 待命超时: 3s（原 1.2s 太短——Ctrl+X 后稍犹豫 m 就变普通打字,
  // 表现为"模型选择器打不开/选择不了"）
  const LEADER_TIMEOUT_MS = 3000
  useEffect(() => {
    if (!leaderArmed) return
    const t = setTimeout(() => setLeaderArmed(false), LEADER_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [leaderArmed])

  // ── W4-t25: /permissions 对话框 ──────────────────────────────────────────
  // 打开: 合并 会话级 + 持久化 规则（来源标注 session/persisted）
  const openPermDialog = useCallback(() => {
    setPermDialog({
      rules: mergeRules(allowRulesRef.current.list(permScope), allowRulesRef.current.listPersisted()),
      idx: 0, filter: '',
    })
  }, [permScope])

  // 重建对话框规则列表（增删后调用; 保持 filter, idx 钳制在界内）
  const refreshPermDialog = useCallback(() => {
    setPermDialog((prev) => {
      if (!prev) return prev
      const rules = mergeRules(allowRulesRef.current.list(permScope), allowRulesRef.current.listPersisted())
      return { ...prev, rules, idx: Math.min(prev.idx, Math.max(0, rules.length - 1)) }
    })
  }, [permScope])

  // 'd' 删除选中规则: session → remove; persisted → removePersisted（DB + 内存同步）
  const permDialogDelete = useCallback(() => {
    if (!permDialog) return
    const filtered = filterRules(permDialog.rules, permDialog.filter)
    const rule = filtered[permDialog.idx]
    if (!rule) {
      dispatch({ type: 'STATUS', text: 'permissions: 无选中规则' })
      return
    }
    try {
      if (rule.source === 'session') {
        allowRulesRef.current.remove(permScope, rule.key)
      } else {
        // persisted 行: key 形如 'run_command:git_status' → 按 name/ruleKey 落库删除
        const db = openSessionDb(dbPath)
        try { allowRulesRef.current.removePersisted(db, rule.name, rule.ruleKey) }
        finally { try { db?.close() } catch {} }
      }
    } catch (err) {
      dispatch({ type: 'STATUS', text: `rule delete failed: ${err && err.message ? err.message : String(err)}` })
      return
    }
    dispatch({ type: 'STATUS', text: `rule deleted: ${rule.key} (${rule.source})` })
    refreshPermDialog()
  }, [permDialog, dbPath, dispatch, refreshPermDialog, permScope])

  // ── W4-t24 #4: 权限面板 'a'（always allow）→ 会话规则 + 持久化规则双写 ──
  // 在 decidePermission 消费 pending 之前调用（keyHandlers permDecide 顺序保证）;
  // 持久化副本保证重启存活; 会话副本维持既有"本会话免问"语义。
  const persistPendingAllow = useCallback(() => {
    const pending = resolveRef.current
    if (!pending) return
    const key = allowRulesRef.current.keyOf(pending.name, pending.args)
    try {
      const db = openSessionDb(dbPath)
      try { allowRulesRef.current.persist(db, pending.name, key, 'allow') }
      finally { try { db?.close() } catch {} }
    } catch (err) {
      dispatch({ type: 'STATUS', text: `rule persist failed: ${err && err.message ? err.message : String(err)}` })
    }
  }, [dbPath, dispatch])

  // 会话树/记忆/技能命令（todo 5/8/13/20）：解析 → 单次打开 DB → 处理后关闭，
  // 避免每次命令累积 better-sqlite3 连接（长会话内存泄漏）。
  const handleCommand = useCallback(async (text) => {
    const cmd = parseSessionCommand(text)
    if (!cmd) return
    // W2-t16: 除 /delete 自身外，任何命令都取消待确认的删除（两步确认取消路径）
    if (cmd.type !== 'delete') pendingDeleteRef.current = null
    if (cmd.type !== 'handoff') {
      pendingHandoffRef.current = null
      handoffInFlightRef.current = false
      handoffEpochRef.current += 1
    }
    const db = openSessionDb(dbPath)
    try {
      if (cmd.type === 'sessions') {
        const rows = listSessions(db) || []
        dispatch({ type: 'SESSIONS_SET', sessions: rows })
        if (rows.length > 0) setSessionsOpen(true)
        else dispatch({ type: 'STATUS', text: 'no saved sessions' })
      } else if (cmd.type === 'use') {
        dispatch({ type: 'SESSION_USE', sessionId: cmd.sessionId })
        setSessionsOpen(false)
      } else if (cmd.type === 'fork') {
        const r = forkSession(db, { title: cmd.title, parentSessionId: state.currentSessionId })
        dispatch({ type: 'SESSION_FORK', sessionId: r.lastInsertRowid, parentId: state.currentSessionId, title: cmd.title || 'fork' })
        setSessionsOpen(false)
      } else if (cmd.type === 'handoff') {
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'handoff: 请等待当前回合结束' })
        } else if (st.dbSessionId == null) {
          dispatch({ type: 'STATUS', text: 'handoff: 当前无持久化会话 — 请先发送一条消息' })
        } else {
          try {
            const sub = String(cmd.goal || '').trim().toLowerCase()
            const pending = pendingHandoffRef.current
            if (sub === 'cancel') {
              const hadDraftOrInFlight = Boolean(
                (pending && pending.parentSessionId === st.dbSessionId) || handoffInFlightRef.current
              )
              pendingHandoffRef.current = null
              handoffInFlightRef.current = false
              handoffEpochRef.current += 1
              dispatch({
                type: 'STATUS',
                text: hadDraftOrInFlight
                  ? 'handoff: 已取消草稿'
                  : 'handoff: 当前没有待确认草稿 — 请先执行 /handoff [goal]',
              })
            } else if (pending && pending.parentSessionId === st.dbSessionId && sub === 'edit') {
              const editEpoch = ++handoffEpochRef.current
              try { db?.close() } catch {}
              const file = editorTempPath()
              try {
                writeFileSync(file, pending.prompt, 'utf8')
                const editorCmd = resolveEditorCommand()
                dispatch({ type: 'STATUS', text: 'handoff: 已打开编辑器，保存并关闭后返回…' })
                const { child, wait } = spawnEditor(editorCmd, file)
                const watchdog = setTimeout(() => { try { child.kill() } catch {} }, 5 * 60 * 1000)
                const t0 = Date.now()
                await wait
                clearTimeout(watchdog)
                if (Date.now() - t0 < 800) {
                  const until = Date.now() + 10000
                  while (Date.now() < until) {
                    await new Promise((r) => setTimeout(r, 400))
                    const probe = readEditorResult(file)
                    if (probe != null && probe !== pending.prompt) break
                  }
                }
                if (handoffEpochRef.current !== editEpoch || latestState.current.dbSessionId !== pending.parentSessionId) {
                  return
                }
                const edited = readEditorResult(file)
                if (edited != null && edited.trim()) {
                  pendingHandoffRef.current = { ...pending, prompt: edited.trim() }
                  dispatch({ type: 'APPEND_USER', text: `[Handoff Draft Updated — ${pending.title}]\n${edited.trim()}`, ephemeral: true })
                  dispatch({ type: 'STATUS', text: 'handoff: 草稿已更新 — 输入 /handoff confirm (或 /handoff) 创建新会话，/handoff cancel 取消' })
                } else {
                  dispatch({ type: 'STATUS', text: 'handoff: 编辑为空或取消，保留原草稿（/handoff confirm 提交）' })
                }
              } finally {
                try { rmSync(file, { force: true }) } catch {}
              }
            } else if (pending && pending.parentSessionId === st.dbSessionId && (!sub || sub === 'confirm')) {
              const cjs = await import('../electron/llm/handoff.js')
              const handoff = cjs.commitHandoff ? cjs : (cjs.default || {})
              const created = handoff.commitHandoff({
                db,
                parentSessionId: pending.parentSessionId,
                prompt: pending.prompt,
                title: pending.title,
              })
              pendingHandoffRef.current = null
              handoffInFlightRef.current = false
              handoffEpochRef.current += 1
              dispatch({ type: 'RESET' })
              dispatch({ type: 'SESSION_ID_SET', sessionId: created.sessionId })
              dispatch({ type: 'SESSIONS_SET', sessions: listSessions(db) })
              dispatch({ type: 'MESSAGES_LOAD', messages: loadSessionMessages(db, created.sessionId) })
              dispatch({ type: 'STATUS', text: `handoff: 已交接至新会话 #${created.sessionId} (${pending.source})` })
            } else if (sub === 'confirm' || sub === 'edit') {
              dispatch({ type: 'STATUS', text: 'handoff: 当前没有待确认草稿 — 请先执行 /handoff [goal]' })
            } else {
              const draftEpoch = ++handoffEpochRef.current
              handoffInFlightRef.current = true
              dispatch({ type: 'STATUS', text: 'handoff: 正在提炼上下文...' })
              try {
                const cjs = await import('../electron/llm/handoff.js')
                const handoff = cjs.generateHandoffDraft ? cjs : (cjs.default || {})
                const draft = await handoff.generateHandoffDraft({
                  db,
                  sessionId: st.dbSessionId,
                  goal: cmd.goal || '',
                })
                if (handoffEpochRef.current !== draftEpoch || latestState.current.dbSessionId !== st.dbSessionId) {
                  return
                }
                pendingHandoffRef.current = {
                  parentSessionId: st.dbSessionId,
                  title: draft.title,
                  prompt: draft.draftPrompt,
                  source: draft.source,
                }
                dispatch({ type: 'APPEND_USER', text: `[Handoff Draft Preview (${draft.source}) — ${draft.title}]\n\n${draft.draftPrompt}`, ephemeral: true })
                dispatch({ type: 'STATUS', text: 'handoff: 草稿已预览 — 输入 /handoff confirm (或 /handoff) 创建，/handoff edit 编辑，/handoff cancel 取消' })
              } finally {
                if (handoffEpochRef.current === draftEpoch) {
                  handoffInFlightRef.current = false
                }
              }
            }
          } catch (err) {
            dispatch({ type: 'STATUS', text: `handoff failed: ${err && err.message ? err.message : String(err)}` })
          }
        }
      } else if (cmd.type === 'memory') {
        // todo 8：/memory <关键词> → autoMemory.search（keyword 兜底）→ 卡片
        const { results } = searchMemory(dbPath, cmd.query || '')
        dispatch({ type: 'MEMORY_SET', results })
        dispatch({ type: 'STATUS', text: `memory: ${results.length} hit(s)` })
      } else if (cmd.type === 'persona') {
        // todo 13：/persona <id> → 切换人设（runSession 注入）
        dispatch({ type: 'PERSONA_SET', personaId: cmd.personaId })
        dispatch({ type: 'STATUS', text: cmd.personaId == null ? 'persona: none' : `persona: #${cmd.personaId}` })
    } else if (cmd.type === 'skills' || cmd.type === 'skill-accept' || cmd.type === 'skill-dismiss') {
        // todo 20：habitLearner → 技能提案闭环展示 / 接受 / 忽略
        const habitLearner = cjsRequire('../electron/llm/habitLearner')
        if (cmd.type === 'skills') {
          const habits = habitLearner.listHabits(db)
          dispatch({ type: 'SKILLS_SET', skills: habits.map((h) => ({
            key: h.key, imperative: h.imperative, reason: h.reason || '', occurrences: Number(h.occurrences) || 0,
          })) })
          dispatch({ type: 'STATUS', text: `skills: ${habits.length} proposal(s)` })
        } else if (cmd.type === 'skill-accept') {
          habitLearner.confirmHabit(db, cmd.key)
          dispatch({ type: 'STATUS', text: `skill accepted: ${cmd.key}` })
        } else {
          habitLearner.dismissHabit(db, cmd.key)
          dispatch({ type: 'STATUS', text: `skill dismissed: ${cmd.key}` })
        }
      } else if (cmd.type === 'mode') {
        // /mode <ask|plan|auto>：切换运行模式
        if (!['ask', 'plan', 'auto'].includes(cmd.mode)) {
          dispatch({ type: 'STATUS', text: 'usage: /mode <ask|plan|auto>' })
        } else {
          dispatch({ type: 'MODE_SET', mode: cmd.mode })
          dispatch({ type: 'STATUS', text: `mode: ${cmd.mode}` })
        }
      } else if (cmd.type === 'model') {
        if (!cmd.name) {
          // /model 无参数 → 打开模型选择器(↑↓ 选择, 不手输防打错)
          openModelPicker()
        } else {
          dispatch({ type: 'MODEL_SET', name: cmd.name })
          dispatch({ type: 'STATUS', text: `model: ${cmd.name}` })
        }
      } else if (cmd.type === 'effort') {        // /effort <low|medium|high>：thinking 力度（reasoning_effort）
        if (!['low', 'medium', 'high'].includes(cmd.level)) {
          dispatch({ type: 'STATUS', text: 'usage: /effort <low|medium|high>' })
        } else {
          dispatch({ type: 'EFFORT_SET', level: cmd.level })
          dispatch({ type: 'STATUS', text: `effort: ${cmd.level}` })
        }
      } else if (cmd.type === 'quit') {
        dispatch({ type: 'QUIT_INTENT' })
      } else if (cmd.type === 'status') {
        // /status: 终端/环境/会话信息(诊断)
        const env = {
          platform: process.platform, node: process.version,
          term: process.env.TERM || '(none)', colorterm: process.env.COLORTERM || '(none)',
          db: dbPath || '(default)', model: state.modelName || '(auto)', approval: state.approvalMode,
          mode: state.mode, session: state.currentSessionId ?? '(new)',
        }
        dispatch({ type: 'APPEND_SYSTEM', text: `status: ${JSON.stringify(env)}` })
      } else if (cmd.type === 'export') {
        // /export [path]: 会话导出 JSONL(Claude transcript 风格)
        const target = cmd.path || 'aether-session.jsonl'
        const lines = [
          ...state.messages.map((m) => JSON.stringify({ type: 'message', role: m.role, text: m.text, ts: new Date().toISOString() })),
          ...state.toolCalls.map((c) => JSON.stringify({ type: 'tool_call', name: c.name, status: c.status, summary: c.summary, ts: new Date().toISOString() })),
        ]
        try {
          writeFileSync(target, lines.join('\n') + '\n', 'utf8')
          dispatch({ type: 'STATUS', text: `exported ${lines.length} events → ${target}` })
        } catch (err) {
          dispatch({ type: 'STATUS', text: `export failed: ${err && err.message ? err.message : String(err)}` })
        }
      } else if (cmd.type === 'permissions') {
        // W4-t25: /permissions 打开交互对话框（会话级 + 持久化规则合并; ↑↓ 导航,
        // d 删除, 字符过滤, Esc 关闭）; 空规则表由面板渲染空态提示
        openPermDialog()
        dispatch({ type: 'STATUS', text: 'permissions: ↑↓ 选择 · d 删除 · 字符过滤 · Esc 关闭' })
      } else if (cmd.type === 'permissions-add') {
        // W4-t25: /permissions add <name> <ruleKey> <allow|deny|ask> — 行内添加,
        // 落持久化层（settings 表, 重启存活）; 非法参数由 parse 给 usage
        if (cmd.usage) {
          dispatch({ type: 'STATUS', text: cmd.usage })
        } else {
          try {
            allowRulesRef.current.persist(db, cmd.name, cmd.ruleKey, cmd.decision)
            dispatch({ type: 'STATUS', text: `rule ${cmd.decision}: ${cmd.name}:${cmd.ruleKey} (persisted)` })
            refreshPermDialog() // 对话框打开中 → 同步新规则
          } catch (err) {
            dispatch({ type: 'STATUS', text: `rule add failed: ${err && err.message ? err.message : String(err)}` })
          }
        }
      } else if (cmd.type === 'approval-mode') {
        // W4-t26: /approval-mode [mode] — 无参查当前; 参数 ∈ manual|auto-edits|plan|dontask
        // （latestState 防闭包过期: handleCommand 依赖数组不含 approvalMode）
        const st = latestState.current
        if (cmd.usage) {
          dispatch({ type: 'STATUS', text: cmd.usage })
        } else if (!cmd.mode) {
          dispatch({ type: 'STATUS', text: `approval: ${st.approvalMode} — /approval-mode <manual|auto-edits|plan|dontask>` })
        } else {
          approvalModeOverrideRef.current = null
          dispatch({ type: 'APPROVAL_MODE_SET', mode: cmd.mode })
          dispatch({ type: 'STATUS', text: `approval: ${cmd.mode}${cmd.mode === 'dontask' ? ' — 仅 allow 规则放行' : ''}` })
        }
      } else if (cmd.type === 'provider-usage') {
        // 裸 /provider / 未知子命令 → usage（parse 已拒绝，不落库）
        dispatch({ type: 'STATUS', text: cmd.usage })
      } else if (cmd.type === 'provider-add') {
        // /provider add <name> <base-url> [api-format]（W0-t6）
        if (cmd.usage) {
          dispatch({ type: 'STATUS', text: cmd.usage })
        } else {
          taskDbAdapter(db).upsertProvider({
            name: cmd.name,
            api_url: cmd.url,
            api_format: cmd.apiFormat || 'openai',
            enabled: 1,
          })
          dispatch({ type: 'STATUS', text: `provider added: ${cmd.name} — 现在可用 /apikey ${cmd.name} <key> 存密钥` })
        }
      } else if (cmd.type === 'provider-list') {
        // /provider list（W0-t6）：只展示 id/name/api_url/api_format/enabled，绝不输出密钥
        const rows = taskDbAdapter(db).listProviders()
        if (!rows.length) {
          dispatch({ type: 'STATUS', text: 'providers: (none) — 用法: /provider add <name> <base-url> [api-format]' })
        } else {
          dispatch({ type: 'APPEND_SYSTEM', text: rows.map((p) =>
            `provider: ${p.name} · ${p.api_url} · format: ${p.api_format} · ${p.enabled ? 'enabled' : 'disabled'}`).join('\n') })
        }
      } else if (cmd.type === 'apikey') {
        // /apikey <key> 存全局 | /apikey <provider> <key> | /apikey 查看
        if (!cmd.key) {
          const keys = loadAuthKeys() || {}
          const names = Object.keys(keys)
          dispatch({ type: 'APPEND_SYSTEM', text: names.length
            ? `saved keys: ${names.map((n) => (n === '*' ? '(global)' : n)).join(' · ')} (已保存, 打码不显示)`
            : 'no saved keys — 用法: /apikey <key> 全局 或 /apikey <provider> <key>' })
        } else {
          saveAuthKey(cmd.provider || '*', cmd.key)
          dispatch({ type: 'STATUS', text: `API key saved for "${cmd.provider || '(global)'}" → auth.json (0600)` })
        }
      } else if (cmd.type === 'help') {
        dispatch({ type: 'APPEND_SYSTEM', text: `commands: ${SLASH_COMMANDS.join(' ')} | 快捷键: Ctrl+B 侧边栏 / Alt+m 模式 / Alt+v diff / ↑↓ 历史 / Tab 补全 / Ctrl+P 面板 / Ctrl+C 退出` })
      } else if (cmd.type === 'compact' || cmd.type === 'compress-fast') {
        // ── W1-t10: /compact（AI 摘要, 复用桌面 compaction 引擎）+/compress-fast（纯裁剪）──
        // 审计结论见 compact.js 文件头：compaction.js 传递闭包 Electron-free →
        // 直接 require/import 复用 maybeCompact（不抽 RPC 封装）。
        // 摘要替换历史 + DB 同步（被压缩行删除不留孤儿, 摘要行追加）; 引擎抛错
        // 或未达阈值 → 状态栏呈现, 原消息不丢。
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'compact: 请等待当前回合结束' })
        } else {
          const uaCount = st.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length
          if (uaCount < 2) {
            dispatch({ type: 'STATUS', text: 'compact: 无可压缩（消息不足 2 条）' })
          } else if (cmd.type === 'compress-fast') {
            // 无 AI 纯裁剪：保留窗口内原样, 更早消息以 [compacted] 标记替换
            const plan = buildCompactPlan(st.messages, COMPRESS_KEEP_LAST)
            if (!plan.canCompact) {
              dispatch({ type: 'STATUS', text: 'compact: 消息未超过保留窗口, 无需裁剪' })
            } else {
              syncCompactToDb(db, st.dbSessionId, { droppedUa: userAssistantCount(plan.older), summaryText: plan.marker.text })
              dispatch({ type: 'TRUNCATE', messages: plan.messages, toolCalls: [] })
              dispatch({ type: 'STATUS', text: `compact: 已裁剪 ${plan.older.length} 条旧消息, 保留最近 ${plan.kept.length} 条` })
            }
          } else {
            // /compact — maybeCompact 路径（摘要成功 → 摘要+保留窗口; 摘要失败 →
            // 引擎内部降级为纯裁剪; 估算未达阈值 → 原样返回）
            try {
              const resolved = resolveProviderModel(db, { modelName: st.modelName || modelName })
              if (!resolved) {
                dispatch({ type: 'STATUS', text: 'compact: 未配置模型 — 可用 /compress-fast 做纯裁剪' })
              } else {
                let budget = null
                try {
                  const row = db.prepare('SELECT context_window FROM model WHERE id = ?').get(resolved.model.id)
                  budget = row && row.context_window ? Number(row.context_window) : null
                } catch {}
                // 模型行无 context_window → 用保守默认预算（文档写明; 0 = 禁用压缩）
                const budgetToken = budget && budget > 0 ? budget : 32000
                const cjs = await import('../electron/llm/compaction.js')
                const compaction = cjs.maybeCompact ? cjs : (cjs.default || {})
                const mapped = st.messages.map((m) => ({ role: m.role, content: String(m.text || '') }))
                const result = await compaction.maybeCompact({
                  provider: resolved.provider,
                  model: resolved.model,
                  messages: mapped,
                  budget: budgetToken,
                  sessionId: `tui:${st.dbSessionId ?? 'anon'}`,
                })
                const rebuilt = rebuildMessages(result, st.messages)
                // 判定是否真的发生了压缩：有旧消息被摘除或有摘要生成
                // （result 等长不代表未压缩——smart retention 会把旧 user 消息
                // 全部保留, 摘要行替代的是 assistant 文本, 长度可能不变）
                const compacted = rebuilt.droppedUa > 0 || (rebuilt.summaryText && rebuilt.summaryText.length > 0)
                if (!result || result === mapped || !compacted) {
                  dispatch({ type: 'STATUS', text: `compact: 无需压缩（估算 ${budgetToken} 预算内）` })
                } else {
                  syncCompactToDb(db, st.dbSessionId, { droppedUa: rebuilt.droppedUa, summaryText: `[compacted] ${rebuilt.summaryText}`.trim() })
                  dispatch({ type: 'TRUNCATE', messages: rebuilt.messages, toolCalls: [] })
                  dispatch({ type: 'STATUS', text: `compact: 已压缩 ${rebuilt.droppedUa} 条旧消息（保留 ${rebuilt.keptUa} 条）` })
                }
              }
            } catch (err) {
              dispatch({ type: 'STATUS', text: `compact failed: ${err && err.message ? err.message : String(err)}（原消息未改动）` })
            }
          }
        }
      } else if (cmd.type === 'context') {
        // ── W1-t11: /context 上下文占用 ──────────────────────────────────
        // 估算复用 compaction 的 ./tokenizer（contextInfo.js, 防两套估算器漂移）;
        // 模型上限取 model.context_window（resolveProviderModel 不返回该字段,
        // 直接查 model 表; 缺失 → '—'）。
        const st = latestState.current
        const ua = st.messages.filter((m) => m.role === 'user' || m.role === 'assistant')
        let contextLimit = null
        try {
          const resolved = resolveProviderModel(db, { modelName: st.modelName || modelName })
          if (resolved) {
            const row = db.prepare('SELECT context_window FROM model WHERE id = ?').get(resolved.model.id)
            if (row && row.context_window) contextLimit = Number(row.context_window)
          }
        } catch {}
        const est = estimateMessagesTokens(ua)
        dispatch({ type: 'APPEND_SYSTEM', text: buildContextLine({
          messageCount: ua.length,
          estTokens: est,
          contextLimit,
          usage: st.usage,
          modelName: st.modelName || null,
        }) })
      } else if (cmd.type === 'clear') {
        // ── W1-t12: /clear 新会话语义 ────────────────────────────────────
        // RESET（reducer 已有）→ 全新上下文 + dbSessionId=null → 下一条消息
        // 在 runSession 建新会话行; 旧会话留在 DB（/sessions 可见）。
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'clear: 请等待当前回合结束' })
        } else {
          dispatch({ type: 'RESET' })
          dispatch({ type: 'STATUS', text: '新会话已开始 — 旧会话保留在 /sessions' })
        }
      } else if (cmd.type === 'rename') {
        // ── W2-t16: /rename <title> ─────────────────────────────────────
        // 改 sessions.title + 刷新列表（/sessions 面板可见）; 无 DB 会话 → 提示。
        if (cmd.usage) {
          dispatch({ type: 'STATUS', text: cmd.usage })
        } else {
          const st = latestState.current
          if (st.dbSessionId == null) {
            dispatch({ type: 'STATUS', text: '当前无会话 — 无法重命名' })
          } else {
            taskDbAdapter(db).renameSession(st.dbSessionId, cmd.title)
            dispatch({ type: 'SESSIONS_SET', sessions: listSessions(db) })
            dispatch({ type: 'STATUS', text: `renamed: ${cmd.title}` })
          }
        }
      } else if (cmd.type === 'delete') {
        // ── W2-t16: /delete（两步确认）──────────────────────────────────
        // 确认方案选择：两步重输 '/delete' 而非 'y' 确认——无模态、不占键位、
        // 与斜杠命令流一致；任何其他命令/普通输入清除 pendingDeleteRef。
        // 运行中拒绝; 无 DB 会话 → 提示; 删除当前会话 → RESET 回全新态
        // （dbSessionId=null → 下一条消息在 runSession 建新行）。
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'delete: 请等待当前回合结束' })
        } else if (st.dbSessionId == null) {
          dispatch({ type: 'STATUS', text: '当前无会话 — 没有可删除的会话' })
        } else if (pendingDeleteRef.current !== st.dbSessionId) {
          pendingDeleteRef.current = st.dbSessionId
          dispatch({ type: 'STATUS', text: '再次输入 /delete 确认删除当前会话（其他输入取消）' })
        } else {
          pendingDeleteRef.current = null
          taskDbAdapter(db).deleteSession(st.dbSessionId)
          dispatch({ type: 'RESET' })
          dispatch({ type: 'SESSIONS_SET', sessions: listSessions(db) })
          dispatch({ type: 'STATUS', text: '会话已删除 — 新消息将创建新会话' })
        }
      } else if (cmd.type === 'undo') {
        // ── W1-t13: /undo 消息级撤销 ────────────────────────────────────
        // 三步: (a) 写文件快照回滚 (b) DB 删最后一轮 user+assistant 行
        // (c) 界面 TRUNCATE 到最后一轮 user 之前。
        // 快照↔消息的跨数组映射无时间戳可依（toolCalls 无 turn 归属）——
        // 采用保守规则: 回滚全部带快照的卡（文档写明; 单轮场景即等价于
        // 回滚最后一轮, 多轮场景多还原早前轮次写文件是取舍代价）。
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'undo: 请等待当前回合结束' })
        } else {
          const boundary = findUndoBoundary(st.messages)
          if (!boundary) {
            dispatch({ type: 'STATUS', text: '无可撤销 — 会话中还没有 user 消息' })
          } else {
            let restored = 0
            let failed = 0
            for (const card of st.toolCalls) {
              if (!card || !card.snapshot) continue
              try {
                const filePath = toolToSnapshotPath(card.name, card.args) || (card.snapshot.path || null)
                const r = await rollbackChange({ snapshot: card.snapshot, filePath, cwd: workspaceRef.current })
                if (r && r.ok) restored++
                else failed++
              } catch { failed++ }
            }
            let dbNote = ''
            if (st.dbSessionId != null) {
              try {
                const r = syncUndoToDb(db, st.dbSessionId, st.messages, boundary)
                if (!r.ok) dbNote = ` (${r.note || 'DB 删除跳过'})`
              } catch (err) {
                dbNote = ` (DB 删除失败: ${err && err.message ? err.message : String(err)})`
              }
            } else {
              dbNote = ' (无持久化会话, 仅界面回退)'
            }
            // 快照已全部回滚 → 工具卡一并清空, 避免残留 "done" 卡与实际文件状态不符
            dispatch({ type: 'TRUNCATE', messages: st.messages.slice(0, boundary.lastUserIndex), toolCalls: [], clearInlineTools: true })
            dispatch({ type: 'STATUS', text: `已撤销最后一轮 (文件还原 ${restored}${failed ? `, ${failed} 失败` : ''})${dbNote}` })
          }
        }
      } else if (cmd.type === 'recap') {
        // ── W1-t14: /recap 一行摘要（单发 runAgent, 低 token; 不写 DB/历史）──
        // 非阻塞 UX: 先 STATUS 提示, 完成后替换; 失败/无模型 → 本地拼接回退。
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'recap: 请等待当前回合结束' })
        } else if (!st.messages.some((m) => m.role === 'user' || m.role === 'assistant')) {
          dispatch({ type: 'STATUS', text: 'recap: 会话为空' })
        } else {
          const fallback = () => {
            const fb = buildRecapFallback(st.messages, 5)
            dispatch({ type: 'STATUS', text: fb ? `recap: ${truncateRecap(fb)}` : 'recap: 会话为空' })
          }
          dispatch({ type: 'STATUS', text: '正在生成摘要…' })
          try {
            const { provider, model, db: rdb } = resolveSessionResources(dbPath, st.modelName || modelName)
            try {
              const key = resolveRecapKey(provider)
              if (!key) throw new Error('未找到可用 API key')
              const summary = await runAgent({
                prompt: RECAP_INSTRUCTION,
                provider: { ...provider, api_key: key },
                model,
                db: rdb,
                messages: buildRecapMessages(st.messages, 10),
                maxIterations: 1,
                agentMode: 'auto',
              })
              // 注意: 不传 sessionId → toolLoop 的 DB 绑定路径（checkpoint/
              // trajectory/auto-commit）全部跳过, 本命令零 DB 写入
              const text = summary && summary.text ? String(summary.text).trim() : ''
              if (text) {
                dispatch({ type: 'STATUS', text: `recap: ${truncateRecap(text)}` })
              } else {
                fallback()
                dispatch({ type: 'APPEND_SYSTEM', text: 'recap: 模型返回空摘要, 已回退本地拼接' })
              }
            } finally {
              try { rdb?.close() } catch {}
            }
          } catch (err) {
            fallback()
            dispatch({ type: 'APPEND_SYSTEM', text: `recap: 模型不可用, 已回退本地拼接 (${err && err.message ? err.message : String(err)})` })
          }
        }
      } else if (cmd.type === 'diff') {
        // ── W3-t23: /diff 未提交变更查看器 ──────────────────────────────
        // 范围写死（计划）: git diff（--stat 文件列表 + 行级 diff）;
        // 非 git 目录 → 既有 per-tool 写前快照对比; 无变更 → 提示。
        const st = latestState.current
        if (st.running) {
          dispatch({ type: 'STATUS', text: 'diff: 请等待当前回合结束' })
        } else {
          const ws = workspaceRef.current
          const git = (args) => new Promise((resolve, reject) => {
            execFile('git', ['-C', ws, ...args], { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
              (err, so) => (err ? reject(err) : resolve(String(so || ''))))
          })
          let statOut = null
          let diffOut = null
          try {
            statOut = await git(['diff', '--stat'])
            diffOut = await git(['diff'])
          } catch {
            // 非 git 目录 / git 缺失 → 快照回退
          }
          if (statOut != null && diffOut != null) {
            const stats = parseDiffStat(statOut)
            if (!stats.length) {
              dispatch({ type: 'STATUS', text: '无未提交变更' })
              return
            }
            const byPath = new Map(splitDiffFiles(diffOut).map((s) => [s.path, s.content]))
            const files = stats.map((s) => ({
              path: s.path, added: s.added, removed: s.removed,
              lines: diffToViewLines(byPath.get(s.path) || ''),
            }))
            setDiffView({ files, idx: 0, mode: 'file' })
            dispatch({ type: 'STATUS', text: `diff: ${files.length} 个文件未提交变更 (↑↓ 切文件 · ←→ 视图 · Esc 关闭)` })
            return
          }
          // 快照回退（非 git）: 复用 per-tool 写前快照对比（rollback.js buildDiff）
          const snapFiles = st.toolCalls
            .filter((c) => c && c.snapshot && c.status === 'done')
            .map((c) => {
              const filePath = toolToSnapshotPath(c.name, c.args) || (c.snapshot.path || null)
              const current = filePath && existsSync(filePath) ? (readFileSync(filePath, 'utf8') || '') : ''
              return { path: filePath || `${c.name} snapshot`, added: null, removed: null, lines: buildDiff(c.snapshot.content ?? '', current) }
            })
          if (!snapFiles.length) {
            dispatch({ type: 'STATUS', text: '无未提交变更（非 git 目录且无工具快照）' })
            return
          }
          setDiffView({ files: snapFiles, idx: 0, mode: 'file' })
          dispatch({ type: 'STATUS', text: `diff: ${snapFiles.length} 个快照文件 (↑↓ 切文件 · ←→ 视图 · Esc 关闭)` })
        }
      } else if (cmd.type === 'sidebar') {
        toggleSidebar(typeof cmd.open === 'boolean' ? cmd.open : undefined)
      } else if (cmd.type === 'subagents') {
        openSubagents(cmd.subagentId || null)
      }
    } catch (err) {
      dispatch({ type: 'STATUS', text: `error: ${err && err.message ? err.message : String(err)}` })
    } finally {
      try { db?.close() } catch {}
    }
  }, [dbPath, state.currentSessionId, toggleSidebar, openSubagents])

  // 展开 diff 视图：读当前文件内容 + 快照 → buildDiff → 挂到卡。
  const expandDiff = useCallback((index) => {
    dispatch({ type: 'TOOL_EXPAND', index })
    const card = state.toolCalls[index]
    if (!card || !card.snapshot) return
    const current = existsSync(card.snapshot.path) ? (readFileSync(card.snapshot.path, 'utf8') || '') : ''
    const diff = buildDiff(card.snapshot.content ?? '', current)
    dispatch({ type: 'TOOL_DIFF_SET', index, diff })
  }, [state.toolCalls])

  // 回滚（M2 双路径）：快照还原优先，缺失时 git restore 兜底（仅 git 仓库）。
  const doRollback = useCallback(async () => {
    const index = state.expandedTool
    if (index == null) return
    const card = state.toolCalls[index]
    if (!card) return
    const filePath = toolToSnapshotPath(card.name, card.args) || (card.snapshot ? card.snapshot.path : null)
    const result = await rollbackChange({ snapshot: card.snapshot, filePath, cwd: workspaceRef.current })
    dispatch({ type: 'TOOL_ROLLBACK', index, result })
  }, [state.expandedTool, state.toolCalls])

  // opencode 风格键盘调度: 全部逻辑在 keyHandlers.js(模式表 + 按键归一, 纯函数可测)。
  // ctx 每次渲染刷新, useInput 只做一行转发——新增模态只需加 handler 表, 不再堆 if/else。
  const ctxRef = useRef(null)
  const activeDiffCap = Math.max(8, Math.min(200, termRows - 10))
  const activeDiffLineCount = diffView
    ? (diffView.mode === 'all'
      ? diffView.files.reduce((sum, f) => sum + 1 + (Array.isArray(f.lines) ? f.lines.length : 0), 0)
      : (Array.isArray(diffView.files[diffView.idx]?.lines) ? diffView.files[diffView.idx].lines.length : 0))
    : 0
  const diffMaxScroll = Math.max(0, activeDiffLineCount - activeDiffCap)
  ctxRef.current = {
    state, dispatch,
    modelPicker, setModelPicker,
    filePick, setFilePick, syncFilePick, acceptFilePick, // W3-t18: @候选面板
    diffView, setDiffView, diffMaxScroll, // W3-t23: /diff 查看器
    clearApprovalModeOverride: () => { approvalModeOverrideRef.current = null },
    timeline, setTimeline,
    paletteOpen, setPaletteOpen, paletteIdx, setPaletteIdx, paletteFilter, setPaletteFilter,
    sessionsOpen, setSessionsOpen,
    todoOpen, setTodoOpen,
    subagentOverlay, setSubagentOverlay, // /subagents 子代理检视器浮层
    toggleSidebar, openSubagents,
    abortRef,
    permIdx, setPermIdx,
    permDialog, setPermDialog, // W4-t25: /permissions 对话框（keyHandlers permDialog 模态）
    permDialogDelete, persistPendingAllow, // W4-t25 删除 / W4-t24 #4 'a' 持久化
    leaderArmed, setLeaderArmed,
    scrollOffset, setScrollOffset,
    slashIdx, setSlashIdx,
    slashPageSize: Math.max(4, Math.min(10, Math.max(10, termRows - 1) - 12)),
    helpOpen, setHelpOpen,
    rewindOpen, setRewindOpen, rewindIdx, setRewindIdx, rewindPoints,
    planChoice, setPlanChoice,
    escArmedRef,
    escTimerRef,
    keybindings,
    PALETTE_ITEMS,
    historyRef, historyIdxRef,
    openModelPicker, openSessions, openTimeline, openRewind, doRewind, startPlan,
    askUserResolveRef,
    startSession, handleCommand, expandDiff, doRollback,
    runShell, // W3-t19: !shell 模式（base enter '!' 分支）
    openEditor, // W3-t20: 外部编辑器（leader 'e'）
    toggleModelFavorite, cycleRecentModel, // W3-t22: Ctrl+F 收藏 / F2 循环
    decidePermission, allowRulesRef, resolveRef, injectSteering,
    permScope, // 权限作用域 id（keyHandlers permDecide 会话隔离用）
  }
  useInput((input, key) => {
    // 鼠标/未知转义序列(如 CSI <...M)不作为字符输入, 直接忽略(鼠标事件走专用 data 监听)
    if (input && input.includes('\x1b')) return
    dispatchKey(ctxRef.current, input, key)
  })

  useEffect(() => {
    if (state.quitRequested) {
      try { abortRef.current?.abort() } catch {}
      exit()
    }
  }, [state.quitRequested, exit])

  // ── 渲染层：严格行预算裁剪 + 避开 Ink 7 Windows 全屏清屏陷阱 ──────────────
  // On win32, Ink 7 calls full terminal clear whenever output height >= stdout.rows.
  // Keeping frameHeight = termRows - 1 unlocks genuine zero-flicker incrementalRendering.
  const frameHeight = Math.max(10, termRows - 1)
  const detailMode = state.detailMode || 'compact'
  const sidebarLayout = computeSidebarLayout({ sidebarOpen: state.sidebarOpen, columns: termCols })
  const mainWidth = sidebarLayout.visible ? sidebarLayout.mainWidth : termCols
  const msgTotal = state.messages.length
  const msgOffset = Math.min(scrollOffset, Math.max(0, msgTotal - 1))
  const windowEnd = msgTotal - msgOffset
  const displayModelName = state.modelName || modelName || defaultModelLabel

  // Find latest assistant message index so we know if thinking/tools are already inline.
  let lastAssistantIdx = -1
  for (let i = state.messages.length - 1; i >= 0; i--) {
    if (state.messages[i].role === 'assistant') { lastAssistantIdx = i; break }
  }
  const hasInlineToolsOnAnyMsg = state.messages.some((m) => Array.isArray(m.toolCalls) && m.toolCalls.length > 0)
  const hasInlineThinkingOnAnyMsg = state.messages.some((m) => typeof m.thinking === 'string' && m.thinking.length > 0)
  const showOrphanTools = !hasInlineToolsOnAnyMsg && state.toolCalls.length > 0
  const showOrphanThinking = !hasInlineThinkingOnAnyMsg && Boolean(state.thinking && state.thinking.text)
  const expandedToolCard = state.expandedTool != null ? (state.toolCalls[state.expandedTool] || null) : null

  const toolTotal = state.toolCalls.length
  const toolStartIdx = Math.max(0, toolTotal - 6)
  const visibleTools = showOrphanTools
    ? state.toolCalls
      .map((card, idx) => ({ card, idx }))
      .filter(({ idx }) => idx >= toolStartIdx || idx === state.expandedTool)
    : []
  const hiddenEarlierTools = showOrphanTools ? Math.max(0, toolTotal - visibleTools.length) : 0

  const headerRows = 2
  const composerRows = Math.min(8, Math.max(3, String(state.input || '').split('\n').length + 2))
  const statusRows = 1 + (sidebarLayout.autoHidden ? 1 : 0)
  const thinkRows = showOrphanThinking
    ? (state.thinking.open ? Math.min(6, state.thinking.text.replace(/\r\n/g, '\n').split('\n').length + 1) : 1)
    : 0
  const toolRowsEst = visibleTools.length
    ? (hiddenEarlierTools > 0 ? 1 : 0) + 1 + visibleTools.reduce((acc, { card, idx }) => (
      acc + 1 + (state.expandedTool === idx ? Math.min(14, (card.diff?.length || 0) + 1) : (card.summary ? 1 : 0))
    ), 0)
    : 0
  const blockingModal = Boolean(state.pendingPermission || state.askUser)
  const hasSlashPanel = !blockingModal && state.input.startsWith('/')
  const modalCount = (
    (state.pendingPermission ? 1 : 0) +
    (state.askUser ? 1 : 0) +
    (state.memoryResults.length ? 1 : 0) +
    (state.skills.length ? 1 : 0) +
    (sessionsOpen && state.sessions.length ? 1 : 0) +
    (hasSlashPanel ? 1 : 0) +
    (filePick && !blockingModal ? 1 : 0) +
    (paletteOpen ? 1 : 0) +
    (modelPicker ? 1 : 0) +
    (timeline ? 1 : 0) +
    (diffView ? 1 : 0) +
    (state.planDone ? 1 : 0) +
    (helpOpen ? 1 : 0) +
    (rewindOpen ? 1 : 0) +
    (todoOpen ? 1 : 0) +
    (subagentOverlay ? 1 : 0) +
    (permDialog ? 1 : 0)
  )
  const modalReserve = modalCount > 0 ? Math.min(Math.max(10, modalCount * 8), Math.floor(frameHeight * 0.6)) : 0
  const availMsgRows = Math.max(3, frameHeight - headerRows - composerRows - statusRows - thinkRows - toolRowsEst - modalReserve - 1)

  const visibleMessages = []
  let usedRows = 0
  for (let i = windowEnd - 1; i >= 0 && visibleMessages.length < MSG_WINDOW; i--) {
    const m = state.messages[i]
    const r = estimateMessageRows(m, mainWidth, detailMode, state.expandedMessage === m.id)
    if (visibleMessages.length > 0 && usedRows + r > availMsgRows) break
    visibleMessages.unshift({ msg: m, idx: i })
    usedRows += r
  }
  const hiddenEarlierMsgs = Math.max(0, windowEnd - visibleMessages.length)
  // Keep Alt+Up/Down selection scrolled inside the visible message window.
  useEffect(() => {
    const sel = state.selectedMessage
    if (sel == null || sel < 0 || sel >= msgTotal) return
    if (!visibleMessages.length) return
    const firstVis = visibleMessages[0].idx
    const lastVis = visibleMessages[visibleMessages.length - 1].idx
    if (sel < firstVis) {
      setScrollOffset(Math.max(0, msgTotal - 1 - sel))
    } else if (sel > lastVis) {
      setScrollOffset(Math.max(0, msgTotal - 1 - sel))
    }
  }, [state.selectedMessage, msgTotal])

  // 上下文估算(复用 contextInfo.js 估算器供侧边栏与底部状态条共用)
  const inputCursor = Math.max(0, Math.min(state.inputCursor || 0, state.input.length))
  const estTokens = useMemo(() => estimateMessagesTokens(state.messages), [state.messages])
  const activeSessionId = state.dbSessionId ?? state.currentSessionId ?? null
  const activeSessionRow = activeSessionId != null && Array.isArray(state.sessions)
    ? state.sessions.find((s) => s && s.id === activeSessionId)
    : null
  const activeTitle = activeSessionRow ? activeSessionRow.title : ''
  const hasTranscript = state.messages.length > 0 || state.toolCalls.length > 0 || showOrphanThinking
  const tickChar = (state.running || hasRunningSubagent) ? SPINNER[spinnerIdx % SPINNER.length] : null

  // 帮助屏内容(快捷键表)
  const HELP_ROWS = [
    ['Shift+Tab', '审批模式: manual → auto-edits → plan'],
    ['Ctrl+O', '详情折叠循环: compact → expanded → hidden (全部回合思考与工具)'],
    ['Ctrl+B', '开关右侧边栏 (需 ≥100 列)'],
    ['Alt+m / Alt+v', '切模式 ask/plan/auto · 展开最新工具 diff'],
    ['Ctrl+X m/n/l/g/r/e/q', '模型 · 新会话 · 列表 · 时间线 · rewind · 编辑器 · 退出'],
    ['Ctrl+P / x', '命令面板'],
    ['Ctrl+T / Ctrl+F / F2', 'todo 清单 · 收藏模型 · 循环最近模型'],
    ['@文件 / !cmd', '引用文件 · 执行 shell'],
    ['Shift+Enter / Enter', '换行 · 发送 (运行中 Enter 排队)'],
    ['↑↓ / PgUp·PgDn / 滚轮', '历史/补全 · 消息区滚动'],
    ['Alt+↑↓ / Enter', '选消息并展开 · 折叠/展开思考'],
    ['y / s / a / n', '权限: 单次 · 会话 · 总是 · 拒绝'],
    ['Esc×2 / Ctrl+C', '退出 · 运行中打断进入 follow-up'],
    ['/compact /context /undo /diff', '压缩 · 上下文 · 撤销 · 变更'],
    ['/sidebar /subagents /recap', '侧边栏 · 子代理 · 摘要'],
  ]

  const mainPane = h(Box, {
    flexDirection: 'column',
    flexGrow: 1,
    width: mainWidth,
    height: frameHeight,
  },
    h(HeaderBar, {
      title: activeTitle,
      cwd: workspaceRef.current,
      running: state.running,
      subagentRunning: runningSubagentCount,
      sessionId: activeSessionId,
      width: mainWidth,
    }),

    // 中央对话区（已按行预算裁剪；flexShrink: 0 保证绝不挤压重叠）
    h(Box, {
      flexDirection: 'column',
      flexGrow: 1,
      flexShrink: 1,
      justifyContent: (hasTranscript && usedRows <= availMsgRows) ? 'flex-end' : 'flex-start',
      overflowY: 'hidden',
      paddingBottom: hasTranscript ? 1 : 0,
    },
      !hasTranscript
        ? h(WelcomeView, {
          modelName: displayModelName,
          mode: state.mode,
          cwd: workspaceRef.current,
          width: mainWidth,
        })
        : [
          hiddenEarlierMsgs > 0
            ? h(Text, { key: '__older_msgs', color: T.muted }, `  ${GLYPHS.dot} ${hiddenEarlierMsgs} earlier message${hiddenEarlierMsgs > 1 ? 's' : ''} (PgUp / scroll)`)
            : null,
          ...visibleMessages.map(({ msg: m, idx }) => h(MessageBlock, {
            key: m.id,
            msg: m,
            selected: state.selectedMessage === idx,
            expanded: state.expandedMessage === m.id,
            width: mainWidth,
            detailMode,
            isStreaming: Boolean(state.running && idx === lastAssistantIdx),
            isLatest: idx === lastAssistantIdx,
            thinkingOpen: Boolean(state.thinking && state.thinking.open),
            expandedToolCard,
          })),
          visibleTools.length > 0
            ? h(Box, { key: '__tools_wrap', flexDirection: 'column', flexShrink: 0, marginTop: 1 },
              hiddenEarlierTools > 0
                ? h(Text, { key: '__older_tools', color: T.muted }, `  ${GLYPHS.dot} ${hiddenEarlierTools} earlier tool call${hiddenEarlierTools > 1 ? 's' : ''}`)
                : null,
              ...visibleTools.map(({ card, idx }, vi) => h(ToolRow, {
                key: card.callId || `${card.name}-${idx}`,
                card,
                expanded: state.expandedTool === idx,
                isLast: vi === visibleTools.length - 1,
              })),
            )
            : null,
          (!state.running && showOrphanTools && state.toolCalls.length > 0)
            ? h(TurnReceipt, {
              key: '__turn_receipt',
              toolCount: state.toolCalls.length,
              totalMs: state.toolCalls.reduce((sum, c) => sum + (Number.isFinite(c?.latencyMs) ? c.latencyMs : 0), 0),
              usage: state.usage,
            })
            : null,
          // Keep any orphan thinking row ABOVE docked modals (Commands / Palette / etc.)
          // so live thinking or streaming output never renders beneath an open panel.
          showOrphanThinking ? h(ThinkingRow, { key: '__orphan_think', thinking: state.thinking, running: state.running }) : null,
        ],
    ),

    // 停靠面板区（仅打开时出现，全部复用统一 ModalShell 圆角浮层样式）
    h(Box, { flexDirection: 'column', flexShrink: 0 },
    state.pendingPermission ? h(PermissionPanel, { perm: state.pendingPermission, permIdx, width: mainWidth }) : null,
    state.askUser
      ? (() => {
        const au = state.askUser
        const q = au.questions[au.qIdx]
        return h(ModalShell, {
          title: `? ${q.header || 'Question'}`,
          hint: `${au.qIdx + 1}/${au.questions.length}`,
          borderColor: C.primary,
          width: mainWidth,
        },
          q.question ? h(Box, { marginBottom: 1 }, h(Text, { color: T.text, wrap: 'wrap' }, q.question)) : null,
          q.options.map((o, i) => h(SelectRow, {
            key: i,
            label: `${o.label}${o.description ? ` — ${o.description}` : ''}`,
            idx: au.idx, i,
          })),
          h(Text, { color: T.muted }, '↑↓ select · Enter confirm · Esc cancel'))
      })()
      : null,
    state.memoryResults.length && !blockingModal
      ? h(ModalShell, { title: `Memory`, hint: `${state.memoryResults.length} hit(s)`, borderColor: C.tool, width: mainWidth },
        state.memoryResults.slice(0, 20).map((m) => h(Text, { key: m.id ?? m.content, color: T.textSoft },
          `[${m.type || 'fact'}${m.createdAt ? ` · ${String(m.createdAt).slice(0, 16)}` : ''}] ${truncateMid(m.content, Math.max(24, mainWidth - 28))}`)),
        state.memoryResults.length > 20 ? h(Text, { color: T.muted }, `  … ${state.memoryResults.length - 20} more`) : null)
      : null,
    state.skills.length && !blockingModal
      ? h(ModalShell, { title: 'Skills', hint: `${state.skills.length}`, borderColor: C.primary, width: mainWidth },
        state.skills.slice(0, 20).map((s) => h(Text, { key: s.key, color: T.textSoft },
          `[${s.key}] ${s.imperative}${s.occurrences > 1 ? ` (×${s.occurrences})` : ''}`)),
        state.skills.length > 20 ? h(Text, { color: T.muted }, `  … ${state.skills.length - 20} more`) : null)
      : null,
    sessionsOpen && state.sessions.length && !blockingModal && !paletteOpen && !modelPicker && !timeline
      ? h(ModalShell, { title: 'Sessions', hint: `/use <id> · /fork · Esc close`, borderColor: C.primary, width: mainWidth },
        state.sessions.slice(0, 10).map((s) => h(Text, { key: s.id, color: T.textSoft },
          `#${s.id}  ${displayTitle(s.title)}${s.parentId ? ` ← #${s.parentId}` : ''}`)),
        state.sessions.length > 10 ? h(Text, { color: T.muted }, `  … ${state.sessions.length} total`) : null)
      : null,
    state.steeringQueue.length && !blockingModal
      ? h(Box, { paddingLeft: 2, flexDirection: 'column' },
        state.steeringQueue.map((q, i) => h(Text, { key: i, color: T.cyan }, `⤷ queued: ${truncateMid(q, Math.max(20, mainWidth - 16))}`)))
      : null,
    (hasSlashPanel
      ? (() => {
        const m = SLASH_COMMANDS.filter((c) => c.startsWith(state.input))
        if (m.length === 0) return null
        // Adaptive page size with page-aligned windowing so p2 shows rows 11–20.
        const W = Math.max(4, Math.min(10, frameHeight - 12))
        const safeIdx = Math.max(0, Math.min(slashIdx, m.length - 1))
        const pageIdx = Math.floor(safeIdx / W)
        const start = pageIdx * W
        const visible = m.slice(start, start + W)
        const page = pageIdx + 1
        const pages = Math.ceil(m.length / W)
        const hint = pages > 1
          ? `${safeIdx + 1}/${m.length} · p${page}/${pages} · ↑↓/PgUp·PgDn · Tab/Enter`
          : `${safeIdx + 1}/${m.length} · Tab/Enter`
        return h(ModalShell, { title: 'Commands', hint, borderColor: T.subtle, width: mainWidth },
          visible.map((c, vi) => h(SelectRow, { key: c, label: c, idx: safeIdx, i: start + vi })),
          m.length > W
            ? h(Text, { color: T.muted }, `  ${start + 1}-${start + visible.length} of ${m.length}`)
            : null)
      })()
      : null),
    filePick && !blockingModal
      ? (() => {
        const fp = filePick
        const W = 10
        const safeIdx = Math.max(0, Math.min(fp.idx, Math.max(0, fp.items.length - 1)))
        const start = Math.max(0, Math.min(safeIdx - Math.floor(W / 2), Math.max(0, fp.items.length - W)))
        const visible = fp.items.slice(start, start + W)
        return h(ModalShell, {
          title: `@${fp.partial || 'files'}`,
          hint: '↑↓/Tab · Enter insert · Esc',
          borderColor: C.primary,
          width: mainWidth,
        },
          visible.length === 0
            ? h(Text, { color: T.muted }, '  no matches')
            : visible.map((it, vi) => h(SelectRow, {
              key: it.path,
              label: `${it.path}${it.isDir ? '/' : ''}`,
              idx: safeIdx, i: start + vi,
            })),
          fp.items.length > W ? h(Text, { color: T.muted }, `  ${start + 1}-${start + visible.length} of ${fp.items.length}`) : null)
      })()
      : null,
    paletteOpen
      ? h(ModalShell, { title: 'Command Palette', hint: '↑↓ · Enter · Esc', borderColor: C.primary, width: mainWidth },
        h(Text, { color: T.muted }, `filter: ${paletteFilter || '(all)'}`),
        PALETTE_ITEMS.filter((i) => i.toLowerCase().includes(paletteFilter)).map((item, i) => h(SelectRow, {
          key: item, label: item, idx: paletteIdx, i,
        })))
      : null,
    modelPicker
      ? (() => {
        const filter = (modelPicker.filter || '').toLowerCase()
        const flat = modelPicker.models.filter((m) =>
          !filter || `${m.provider_name} ${m.model_name}`.toLowerCase().includes(filter))
        const W = 10
        const safeIdx = Math.min(modelPicker.idx, Math.max(0, flat.length - 1))
        const start = Math.max(0, Math.min(safeIdx - Math.floor(W / 2), Math.max(0, flat.length - W)))
        const visible = flat.slice(start, start + W)
        const current = flat[safeIdx]
        const rows = visible.map((m, vi) => {
          const isCurrent = displayModelName === m.model_name
          const starred = modelPicker.favorites && modelPicker.favorites.has(m.model_name)
          return h(SelectRow, {
            key: `${m.provider_id}-${m.id}`,
            label: `${m.model_name}${m.is_primary ? ' (primary)' : ''}${starred ? ' ★' : ''}${isCurrent ? ' ●' : ''}`,
            idx: modelPicker.idx, i: start + vi,
          })
        })
        return h(ModalShell, {
          title: `Model · ${current ? `${current.provider_name} / ${current.model_name}` : 'no match'}`,
          hint: `${flat.length} models · Esc`,
          borderColor: C.primary,
          width: mainWidth,
        },
          h(Text, { color: T.muted }, `filter: ${modelPicker.filter || '(all)'}`),
          rows,
          flat.length > W ? h(Text, { color: T.muted }, `  … ${start + 1}-${start + visible.length} of ${flat.length}`) : null)
      })()
      : null,
    timeline
      ? h(ModalShell, { title: 'Session Timeline', hint: '↑↓ · Enter switch · Esc', borderColor: C.primary, width: mainWidth },
        timeline.sessions.map((s, i) => h(SelectRow, {
          key: s.id,
          label: `#${s.id} ${displayTitle(s.title)}${s.parentId ? ` ← #${s.parentId}` : ''}${s.createdAt ? ` · ${String(s.createdAt).slice(0, 16)}` : ''}`,
          idx: timeline.idx, i,
        })))
      : null,
    diffView
      ? (() => {
        const v = diffView
        const cur = v.files[v.idx]
        const all = v.mode === 'all'
        const lines = all
          ? v.files.flatMap((f) => [{ type: 'meta', line: `── ${f.path}${f.added != null ? ` (+${f.added}/-${f.removed})` : ''} ──` }, ...f.lines])
          : (cur ? cur.lines : [])
        const cap = Math.max(8, Math.min(200, termRows - 10))
        const maxScroll = Math.max(0, lines.length - cap)
        const scroll = Math.max(0, Math.min(v.scroll || 0, maxScroll))
        const sliced = lines.slice(scroll, scroll + cap)
        const rangeHint = lines.length > cap ? ` · ${scroll + 1}-${scroll + sliced.length}/${lines.length}` : ''
        return h(ModalShell, {
          title: all ? `/diff · ${v.files.length} files` : `/diff · ${cur ? cur.path : 'none'}${cur && cur.added != null ? ` (+${cur.added}/-${cur.removed})` : ''}`,
          hint: `↑↓ file · PgUp/PgDn scroll · ←→ view · Esc${rangeHint}`,
          borderColor: C.tool,
          width: mainWidth,
        },
          lines.length === 0
            ? h(Text, { color: T.muted }, '  (no line diff)')
            : h(DiffView, { diff: sliced, maxLines: cap }))
      })()
      : null,
    state.planDone
      ? (() => {
        const opts = ['Auto-accept edits and implement', 'Manual approval and implement', 'Continue planning']
        return h(ModalShell, { title: 'Plan Complete', hint: '↑↓ · Enter · Esc', borderColor: C.primary, width: mainWidth },
          opts.map((o, i) => h(SelectRow, { key: o, label: o, idx: planChoice, i })))
      })()
      : null,
    helpOpen
      ? h(ModalShell, { title: 'Keyboard Shortcuts', hint: 'any key to close', borderColor: T.subtle, width: mainWidth },
        HELP_ROWS.map(([k, d], i) => h(Box, { key: i, flexDirection: 'row' },
          h(Text, { color: T.textSoft, bold: true }, `  ${k.padEnd(28)}`),
          h(Text, { color: T.muted }, d))))
      : null,
    rewindOpen
      ? h(ModalShell, { title: 'Rewind Checkpoint', hint: '↑↓ · Enter restore · Esc', borderColor: C.warning, width: mainWidth },
        rewindPoints.map((pt, i) => h(SelectRow, {
          key: `${pt.card.name}-${pt.i}`,
          label: `[${pt.i}] ${pt.card.name} ${truncateMid(pt.card.summary || '', 44)}`,
          idx: rewindIdx, i,
        })))
      : null,
    todoOpen
      ? h(ModalShell, { title: `Tasks (${state.todos.length})`, hint: 'Ctrl+T / any key', borderColor: T.subtle, width: mainWidth },
        state.todos.length === 0
          ? h(Text, { color: T.muted }, '  no tasks yet')
          : state.todos.map((t, i) => {
            const status = ['pending', 'in_progress', 'completed'].includes(t.status) ? t.status : 'pending'
            const mark = { pending: GLYPHS.wait, in_progress: GLYPHS.active, completed: GLYPHS.check }[status]
            const color = status === 'completed' ? C.success : status === 'in_progress' ? C.primary : T.muted
            return h(Text, { key: i, color }, `  ${mark} ${String(t.content || '(untitled)')}`)
          }))
      : null,
    subagentOverlay
      ? h(SubagentOverlay, {
        subagents: state.subagents,
        overlay: subagentOverlay,
        now: nowMs,
        tick: tickChar,
      })
      : null,
    permDialog
      ? (() => {
        const filtered = filterRules(permDialog.rules, permDialog.filter)
        return h(ModalShell, { title: 'Permission Rules', hint: '↑↓ · d delete · Esc', borderColor: T.subtle, width: mainWidth },
          h(Text, { color: T.muted }, `filter: ${permDialog.filter || '(all)'}${filtered.length ? ` · ${filtered.length}` : ''}`),
          filtered.length === 0
            ? h(Text, { color: T.muted }, '  no rules — /permissions add <name> <key> <allow|deny|ask>')
            : filtered.map((r, i) => h(SelectRow, {
              key: `${r.source}:${r.key}`,
              label: `${r.name}:${r.ruleKey} · ${r.decision} · ${r.source}`,
              idx: permDialog.idx, i,
            })))
      })()
      : null,
    ),

    // 底部固定：简洁圆角输入框 → 单行无框状态条（Commands 等面板紧贴输入框上方）
    h(Composer, {
      input: state.input,
      inputCursor,
      running: state.running,
      leaderArmed,
      steeringMode: state.steeringMode,
      width: mainWidth,
    }),
    sidebarLayout.autoHidden ? h(Text, { color: C.warning }, `  ${GLYPHS.warn} ${sidebarLayout.hint}`) : null,
    h(StatusLine, {
      mode: state.mode,
      approvalMode: state.approvalMode,
      modelName: displayModelName,
      effort: state.effort,
      running: state.running,
      currentTool: state.currentTool,
      todoCount: state.todos.length,
      subagentCount: state.subagents.length,
      subagentRunning: runningSubagentCount,
      estTokens,
      contextLimit,
      usage: state.usage,
      statusLine: state.statusLine,
      extra: statusBarExtra,
      leaderArmed,
      detailMode,
      width: mainWidth,
    }),
  )

  return h(Box, { flexDirection: 'row', alignItems: 'stretch', width: termCols, height: frameHeight },
    mainPane,
    sidebarLayout.visible
      ? h(SidebarPanel, {
        state,
        columns: termCols,
        contextLimit,
        estTokens,
        cwd: workspaceRef.current,
        tick: tickChar,
        now: nowMs,
      })
      : null,
  )
}



