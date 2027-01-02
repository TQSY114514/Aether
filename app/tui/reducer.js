// ─────────────────────────────────────────────────────────────────────────────
// reducer.js — TUI 纯状态机（todo 1 测试目标）
// 纯函数：(state, action) => nextState。无 IO、无随机、无模块级可变状态。
// 事件流（todo 2 起）经 runSession 把 agent 事件翻译为下列 action 驱动本 reducer。
// 工具卡摘要格式化来自 ./toolCards.js（todo 3）。
// ─────────────────────────────────────────────────────────────────────────────
import { summarizeArgs, truncateLines } from './toolCards.js'

export const MODES = ['ask', 'plan', 'auto']

export const initialTuiState = Object.freeze({
  input: '',
  inputCursor: 0,          // todo 4: 光标位置，恒在 0..input.length（越界钳制）
  messages: [], // { id, role: 'user'|'assistant'|'system'|'tool', text }
  mode: 'ask',
  effort: 'medium',          // /effort：low|medium|high（reasoning_effort）
  running: false,
  statusLine: 'idle',
  toolCalls: [], // { name, args, status, summary, latencyMs, snapshot, diff, rollbackResult }
  currentTool: null,       // todo 6: 正在执行的工具名（状态栏显示）
  budget: { used: 0, max: 0 }, // todo 6: 迭代预算 used/max
  modelName: null,           // 最近会话实际使用的模型（AGENT_START 回填，右侧面板显示）
  selectedMessage: null,     // 导航：↑↓ 选中的消息索引（null = 未选择）
  expandedMessage: null,     // W0-t7: 展开的消息 id（null = 无展开; id 而非索引——截断后 id 稳定）
  steeringQueue: [],       // todo 6: 待注入 follow-up 队列
  steeringMode: false,     // todo 6: Ctrl+C 打断后的 follow-up 输入态
  pendingPermission: null, // { reqId, name, args, risk, snapshot } — awaitingPermission 态
  askUser: null,        // ask_user 工具: { questions: [{question, header, options}], idx } — 等待用户选择
  expandedTool: null,      // 展开的 diff 视图工具卡下标
  sessions: [],            // todo 5: [{ id, title, parentId, createdAt }]
  currentSessionId: null,  // todo 5: 活动会话 id（fork 父指针用）
  dbSessionId: null,       // W0-t3: DB 会话行 id（runAgent 的 'tui' steering 键 ↔ DB id 映射）
  currentPersonaId: null,  // todo 13: /persona 切换（runSession 注入用）
  memoryResults: [],       // todo 8: /memory 检索命中 [{ id, content, type, createdAt }]
  skills: [],              // todo 20: /skills 技能提案 [{ key, imperative, occurrences }]
  quitRequested: false,
  // ── 审批模式（Shift+Tab 循环; 对齐 Claude/Codex/Gemini 离散预设）──────
  // W4-t26: dontask 可 SET（/approval-mode dontask）但不在 Shift+Tab 环内
  approvalMode: 'manual',  // manual | auto-edits | plan | dontask(SET-only)
  planDone: false,         // plan 模式 agent 结束后等待用户选择（实施/继续）
  usage: { input: 0, output: 0 }, // 实时 token 用量(状态栏显示)
  todos: [], // W1-t9: agent todo 清单 [{content, status: 'pending'|'in_progress'|'completed', activeForm?}]（todo_write 流式更新）
  // ── W3-t21: 思考过程块（推理模型 onThinkingStart/Delta/End）───────────
  // open=true → 渲染实时思考（运行中）; END 后 open=false 块仍保留供 Enter 展开;
  // 下次 THINKING_START 或 RESET 才清除。
  thinking: { open: false, text: '' },
  // dsh-tui / Claude Code style detail visibility toggle (Ctrl+O):
  // 'compact' (collapsed 1-line thinking + tool tree) | 'expanded' | 'hidden'
  detailMode: 'compact',
  // ── 工作台右侧边栏与子代理状态（Ctrl+B / /sidebar / /subagents）────────
  sidebarOpen: false,
  subagents: [], // [{ id, name, role, task, status, currentTool, summary, output, error, startedAt, updatedAt, finishedAt, latencyMs, toolCount, childSessionId }]
})

// 审批模式预设（Shift+Tab 循环顺序）; 对齐行业: manual → acceptEdits → plan
// W4-t26: 'dontask' 不进循环（SET 单独接受, /approval-mode dontask）
export const APPROVAL_MODES = ['manual', 'auto-edits', 'plan']
// plan 模式只读工具集（自动放行; 写工具直接拒绝）
export const READ_ONLY_TOOLS = ['read', 'list', 'grep', 'glob', 'search', 'view']

function nextMessageId(state) {
  return state.messages.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1
}

// 光标钳制：任何输入/光标变更后 cursor 恒在 [0, input.length]（todo 4 越界防护）
function clampCursor(state, input = state.input) {
  const c = Number.isInteger(state.inputCursor) ? state.inputCursor : 0
  return Math.max(0, Math.min(input.length, c))
}

export function tuiReducer(state = initialTuiState, action) {
  switch (action.type) {
    // INPUT: 在光标处插入（todo 4）。兼容既有语义：
    //  - value === '' → 清空输入（enter/esc/tab/steering 清空路径）
    //  - replace === true → 整体替换（历史回填/斜杠补全），光标置尾
    case 'INPUT': {
      const value = String(action.value ?? '')
      if (action.replace === true) return { ...state, input: value, inputCursor: value.length }
      if (value === '') return { ...state, input: '', inputCursor: 0 }
      const cursor = clampCursor(state)
      return {
        ...state,
        input: state.input.slice(0, cursor) + value + state.input.slice(cursor),
        inputCursor: cursor + value.length,
      }
    }

    // 删除光标前一个字符（原语义为删末尾；现在光标感知，光标在末尾时行为不变）
    case 'INPUT_BACKSPACE': {
      const cursor = clampCursor(state)
      if (cursor === 0) return state
      return {
        ...state,
        input: state.input.slice(0, cursor - 1) + state.input.slice(cursor),
        inputCursor: cursor - 1,
      }
    }

    // ── 光标移动（todo 4）───────────────────────────────────────────────
    case 'INPUT_LEFT': {
      const cursor = clampCursor(state)
      return cursor === 0 ? state : { ...state, inputCursor: cursor - 1 }
    }

    case 'INPUT_RIGHT': {
      const cursor = clampCursor(state)
      return cursor >= state.input.length ? state : { ...state, inputCursor: cursor + 1 }
    }

    case 'INPUT_HOME':
    case 'INPUT_LINE_HOME': // Ctrl+A
      return { ...state, inputCursor: 0 }

    case 'INPUT_END':
    case 'INPUT_LINE_END': // Ctrl+E
      return { ...state, inputCursor: state.input.length }

    // Ctrl+W: 删除光标前一个词（先跳空格再跳词，行编辑标准语义）
    case 'INPUT_WORD_BACKWARD': {
      const cursor = clampCursor(state)
      let start = cursor
      while (start > 0 && state.input[start - 1] === ' ') start--
      while (start > 0 && state.input[start - 1] !== ' ') start--
      if (start === cursor) return state
      return {
        ...state,
        input: state.input.slice(0, start) + state.input.slice(cursor),
        inputCursor: start,
      }
    }

    // Ctrl+U: 删除从行首到光标
    case 'INPUT_CLEAR_LINE': {
      const cursor = clampCursor(state)
      if (cursor === 0) return state
      return { ...state, input: state.input.slice(cursor), inputCursor: 0 }
    }

    // Ctrl+K: 删除从光标到行尾
    case 'INPUT_TO_LINE_END': {
      const cursor = clampCursor(state)
      if (cursor >= state.input.length) return state
      return { ...state, input: state.input.slice(0, cursor) }
    }

    case 'SUBMIT': {
      const raw = typeof action.text === 'string' ? action.text : state.input
      const text = raw.trim()
      if (!text || state.running) return state
      return {
        ...state,
        input: '',
        inputCursor: 0,
        running: true,
        statusLine: 'running',
        messages: [
          ...state.messages,
          { id: nextMessageId(state), role: 'user', text },
          { id: nextMessageId(state) + 1, role: 'assistant', text: '' },
        ],
      }
    }

    case 'TEXT_DELTA': {
      if (!state.running) return state
      const messages = [...state.messages]
      let targetIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') { targetIdx = i; break }
        if (messages[i].role === 'user') break
      }
      if (targetIdx < 0) return state
      messages[targetIdx] = { ...messages[targetIdx], text: messages[targetIdx].text + String(action.delta ?? '') }
      return { ...state, messages }
    }

    // 系统消息（会话级错误等可见提示；渲染为 [sys] 行）
    case 'APPEND_SYSTEM': {
      const text = String(action.text || '').trim()
      if (!text) return state
      return {
        ...state,
        messages: [...state.messages, { id: nextMessageId(state), role: 'system', text }],
      }
    }

    // W3-t19: !shell 用户消息追加（非 agent 轮次, 不置 running 不建 assistant 行;
    // 文本 = 命令 + [shell: !cmd] 上下文块, 作为对话内注入的载体）
    case 'APPEND_USER': {
      const text = String(action.text || '').trim()
      if (!text) return state
      const msg = { id: nextMessageId(state), role: 'user', text }
      if (action.ephemeral) msg.ephemeral = true
      return {
        ...state,
        messages: [...state.messages, msg],
      }
    }

    case 'AGENT_END':
      return { ...state, running: false, statusLine: 'idle' }

    case 'STATUS':
      return { ...state, statusLine: String(action.text ?? action.status ?? '') }

    case 'MODE_SET': {
      if (!MODES.includes(action.mode)) return state
      return { ...state, mode: action.mode }
    }

    case 'MODE_CYCLE': {
      const i = MODES.indexOf(state.mode)
      return { ...state, mode: MODES[(i + 1) % MODES.length] }
    }

    // ── 审批模式（Shift+Tab 循环; manual → auto-edits → plan）────────────
    // W4-t26: 'dontask' 可 SET（/approval-mode dontask）但不在循环内——CYCLE 仍
    // 只走 APPROVAL_MODES 三态; 处于 dontask 时 CYCLE 的 indexOf=-1 → 回落 manual。
    case 'APPROVAL_MODE_SET': {
      if (!APPROVAL_MODES.includes(action.mode) && action.mode !== 'dontask') return state
      return { ...state, approvalMode: action.mode, planDone: false }
    }

    case 'APPROVAL_MODE_CYCLE': {
      const i = APPROVAL_MODES.indexOf(state.approvalMode)
      return { ...state, approvalMode: APPROVAL_MODES[(i + 1) % APPROVAL_MODES.length], planDone: false }
    }

    case 'PLAN_DONE':
      return { ...state, planDone: !!action.on }

    case 'USAGE': {
      const u = action.usage || {}
      return {
        ...state,
        usage: {
          input: Number.isFinite(u.input) ? u.input : state.usage.input,
          output: Number.isFinite(u.output) ? u.output : state.usage.output,
        },
      }
    }

    // rewind: 截断消息与工具卡到指定位置（配合快照恢复实现 checkpoint 回滚）
    case 'TRUNCATE': {
      const next = { ...state, planDone: false, expandedMessage: null }
      if (action.messages != null) next.messages = action.messages
      if (action.toolCalls != null) {
        next.toolCalls = action.toolCalls
        // Only wipe retained inline tool cards when explicitly requested (e.g. /undo),
        // not during /compress-fast or /compact which preserve recent turns.
        if (action.clearInlineTools === true && Array.isArray(action.toolCalls) && action.toolCalls.length === 0) {
          next.messages = next.messages.map((m) => (
            Array.isArray(m.toolCalls) && m.toolCalls.length > 0 ? { ...m, toolCalls: [] } : m
          ))
        }
      }
      return next
    }

    // ── W0-t7: 长消息展开/折叠（选中消息 Enter）────────────────────────
    // id 而非索引：消息被截断/重排后 id 仍稳定。未知 id 无副作用（no-op）。
    case 'TOGGLE_EXPAND': {
      const id = action.messageId
      if (!state.messages.some((m) => m.id === id)) return state
      return { ...state, expandedMessage: state.expandedMessage === id ? null : id }
    }

    // ── 模型 / effort 切换（/model /effort 命令）────────────────────────
    case 'MODEL_SET':
      return { ...state, modelName: action.name || null }

    case 'EFFORT_SET': {
      if (!['low', 'medium', 'high'].includes(action.level)) return state
      return { ...state, effort: action.level }
    }

    case 'DETAIL_MODE_CYCLE': {
      const order = ['compact', 'expanded', 'hidden']
      const i = order.indexOf(state.detailMode || 'compact')
      return { ...state, detailMode: order[(i + 1) % order.length] }
    }

    case 'DETAIL_MODE_SET': {
      if (!['compact', 'expanded', 'hidden'].includes(action.mode)) return state
      return { ...state, detailMode: action.mode }
    }

    case 'TOOL_START': {
      const entry = action.entry || {}
      const newCard = {
        callId: entry.callId || null,
        name: entry.name || 'tool',
        args: entry.args || {},
        status: 'running',
        summary: summarizeArgs(entry.args),
        latencyMs: null,
        snapshot: entry.snapshot || null,
        diff: null,
        rollbackResult: null,
      }
      const messages = [...state.messages]
      let targetIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') { targetIdx = i; break }
        if (messages[i].role === 'user') break
      }
      if (targetIdx >= 0) {
        const msg = messages[targetIdx]
        const nextTools = Array.isArray(msg.toolCalls) ? [...msg.toolCalls, newCard] : [newCard]
        messages[targetIdx] = { ...msg, toolCalls: nextTools }
      }
      return {
        ...state,
        messages,
        currentTool: entry.name || 'tool',
        toolCalls: [...state.toolCalls, newCard],
      }
    }

    case 'TOOL_END': {
      const entry = action.entry || {}
      const toolCalls = [...state.toolCalls]
      const name = entry.name || 'tool'
      const callId = entry.callId || null
      const findMatch = (list) => {
        if (callId) {
          for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].callId === callId) return i
          }
        }
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].name === name && list[i].status === 'running') return i
        }
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].name === name) return i
        }
        return -1
      }
      const idx = findMatch(toolCalls)
      const patch = {
        status: entry.error ? 'error' : 'done',
        summary: entry.error
          ? truncateLines(String(entry.error), 5)
          : truncateLines(entry.result, 80),
        latencyMs: typeof entry.latencyMs === 'number' ? entry.latencyMs : null,
      }
      if (idx >= 0) {
        toolCalls[idx] = { ...toolCalls[idx], ...patch }
      }
      // Mirror completion into the owning assistant message's inline toolCalls.
      const messages = [...state.messages]
      let targetIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') { targetIdx = i; break }
        if (messages[i].role === 'user') break
      }
      if (targetIdx >= 0 && Array.isArray(messages[targetIdx].toolCalls)) {
        const mt = [...messages[targetIdx].toolCalls]
        const mIdx = findMatch(mt)
        if (mIdx >= 0) {
          mt[mIdx] = { ...mt[mIdx], ...patch }
          messages[targetIdx] = { ...messages[targetIdx], toolCalls: mt }
        }
      }
      let nextCurrentTool = null
      for (let i = toolCalls.length - 1; i >= 0; i--) {
        if (toolCalls[i].status === 'running') { nextCurrentTool = toolCalls[i].name; break }
      }
      return { ...state, messages, toolCalls, currentTool: nextCurrentTool }
    }

    // ── 预算 / steering（todo 6）────────────────────────────────────────
    case 'AGENT_START': {
      const max = Number.isFinite(action.max) ? action.max : 0
      return {
        ...state,
        running: true,
        statusLine: 'running',
        budget: { used: 0, max },
        modelName: action.modelName ?? state.modelName,
        selectedMessage: null,
      }
    }

    case 'BUDGET': {
      const used = Number.isFinite(action.used) ? action.used : state.budget.used
      return { ...state, budget: { ...state.budget, used } }
    }

    case 'STEER_ENQUEUE': {
      const text = String(action.text || '').trim()
      if (!text) return state
      return { ...state, steeringQueue: [...state.steeringQueue, text] }
    }

    case 'STEER_DEQUEUE': {
      if (!state.steeringQueue.length) return state
      return { ...state, steeringQueue: state.steeringQueue.slice(1) }
    }

    case 'STEER_MODE':
      return { ...state, steeringMode: !!action.on }

    // ── 消息导航（↑↓ 选择）─────────────────────────────────────────────
    case 'MOVE_SELECT': {
      if (!state.messages.length) return { ...state, selectedMessage: null }
      const delta = action.dir > 0 ? 1 : -1
      // 未选择时首按直接落首/尾（不加 delta）
      if (state.selectedMessage == null) {
        return { ...state, selectedMessage: delta > 0 ? 0 : state.messages.length - 1 }
      }
      const next = Math.max(0, Math.min(state.messages.length - 1, state.selectedMessage + delta))
      return { ...state, selectedMessage: next }
    }

    // ── 权限审批（todo 4）──────────────────────────────────────────────
    case 'PERMISSION_REQUEST': {
      const p = action.payload || {}
      return {
        ...state,
        pendingPermission: {
          reqId: p.reqId || `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          name: p.name || 'tool',
          args: p.args || {},
          risk: p.risk || 'unknown',
          snapshot: p.snapshot || null,
        },
      }
    }

    case 'PERMISSION_DECIDE':
      return { ...state, pendingPermission: null }

    // ask_user 工具(Claude Code 式结构化提问): 面板打开/移动/下一问/关闭
    case 'ASK_USER_SET': {
      const qs = Array.isArray(action.questions) ? action.questions : []
      if (!qs.length) return state
      return { ...state, askUser: { questions: qs, qIdx: 0, idx: 0, answers: [] } }
    }
    case 'ASK_USER_MOVE': {
      if (!state.askUser) return state
      const q = state.askUser.questions[state.askUser.qIdx]
      const len = q && Array.isArray(q.options) ? q.options.length : 0
      if (!len) return state
      const idx = (state.askUser.idx + (action.dir > 0 ? 1 : -1) + len) % len
      return { ...state, askUser: { ...state.askUser, idx } }
    }
    case 'ASK_USER_NEXT': {
      // Enter: 记录当前答案, 进入下一问题(最后一问由 App 层 resolve 后 ASK_USER_DONE)
      const au = state.askUser
      if (!au) return state
      const q = au.questions[au.qIdx]
      const label = q && q.options[au.idx] ? q.options[au.idx].label : ''
      const answers = [...au.answers, label]
      if (au.qIdx + 1 >= au.questions.length) return { ...state, askUser: { ...au, answers } }
      return { ...state, askUser: { ...au, qIdx: au.qIdx + 1, idx: 0, answers } }
    }
    case 'ASK_USER_DONE':
      return { ...state, askUser: null }

    // ── diff 视图与回滚（todo 4）───────────────────────────────────────
    case 'TOOL_EXPAND': {
      const idx = Number(action.index)
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.toolCalls.length) return state
      const card = state.toolCalls[idx]
      // 展开时若快照存在，就地计算 diff（纯函数 buildDiff 由调用方注入结果或此处惰性计算）
      return { ...state, expandedTool: state.expandedTool === idx ? null : idx }
    }

    case 'TOOL_DIFF_SET': {
      // 把 buildDiff 结果挂到卡上（调用方已算好，reducer 只存）
      const idx = Number(action.index)
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.toolCalls.length) return state
      const toolCalls = [...state.toolCalls]
      const target = toolCalls[idx]
      toolCalls[idx] = { ...target, diff: action.diff || null }
      const messages = state.messages.map((m) => {
        if (!Array.isArray(m.toolCalls) || !m.toolCalls.length) return m
        let changed = false
        const mt = m.toolCalls.map((c) => {
          const same = target.callId ? c.callId === target.callId : (c.name === target.name && c.snapshot === target.snapshot && c.args === target.args)
          if (same) { changed = true; return { ...c, diff: action.diff || null } }
          return c
        })
        return changed ? { ...m, toolCalls: mt } : m
      })
      return { ...state, messages, toolCalls }
    }

    case 'TOOL_ROLLBACK': {
      const idx = Number(action.index)
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.toolCalls.length) return state
      const toolCalls = [...state.toolCalls]
      const target = toolCalls[idx]
      const res = action.result || { ok: false, error: 'unknown' }
      toolCalls[idx] = { ...target, rollbackResult: res }
      const messages = state.messages.map((m) => {
        if (!Array.isArray(m.toolCalls) || !m.toolCalls.length) return m
        let changed = false
        const mt = m.toolCalls.map((c) => {
          const same = target.callId ? c.callId === target.callId : (c.name === target.name && c.snapshot === target.snapshot && c.args === target.args)
          if (same) { changed = true; return { ...c, rollbackResult: res } }
          return c
        })
        return changed ? { ...m, toolCalls: mt } : m
      })
      return { ...state, messages, toolCalls, expandedTool: null }
    }

    case 'QUIT_INTENT':
      return { ...state, quitRequested: true }

    // ── 会话树（todo 5）────────────────────────────────────────────────
    case 'SESSIONS_SET':
      return { ...state, sessions: Array.isArray(action.sessions) ? action.sessions : [] }

    // ── W2-t15: 启动 resume 历史加载 ────────────────────────────────────
    // messages 原样载入（loadSessionMessages 已映射 {id, role, text}）；
    // 非数组忽略（防御）。清空选中/展开——历史刚载入时无选中消息。
    case 'MESSAGES_LOAD':
      if (!Array.isArray(action.messages)) return state
      return { ...state, messages: action.messages, selectedMessage: null, expandedMessage: null }

    // W0-t3: 回填实际使用的 DB 会话 id（startSession 从 runSession 结果分发）
    case 'SESSION_ID_SET':
      return { ...state, dbSessionId: action.sessionId ?? null }

    case 'SESSION_USE':
      // /use <id> 选中的就是 DB 会话行 → currentSessionId 与 dbSessionId 同值
      return { ...state, currentSessionId: action.sessionId ?? null, dbSessionId: action.sessionId ?? null }

    case 'SESSION_FORK': {
      const sessionId = action.sessionId
      const parentId = action.parentId ?? null
      const entry = {
        id: sessionId,
        title: action.title || 'fork',
        parentId,
        createdAt: action.createdAt || new Date().toISOString(),
      }
      return {
        ...state,
        sessions: [entry, ...state.sessions.filter((s) => s.id !== sessionId)],
        currentSessionId: sessionId,
        dbSessionId: sessionId, // W0-t3: fork 出的新会话行即活动 DB 行
      }
    }

    // ── 记忆检索（todo 8）──────────────────────────────────────────────
    case 'MEMORY_SET':
      return { ...state, memoryResults: Array.isArray(action.results) ? action.results : [] }

    // ── persona 切换（todo 13）─────────────────────────────────────────
    case 'PERSONA_SET':
      return { ...state, currentPersonaId: action.personaId ?? null }

    // ── 技能提案（todo 20）─────────────────────────────────────────────
    case 'SKILLS_SET':
      return { ...state, skills: Array.isArray(action.skills) ? action.skills : [] }

    // ── W1-t9: agent todo 清单（todo_write 全量替换语义, 非数组忽略）─────
    case 'TODO_SET':
      if (!Array.isArray(action.todos)) return state
      return { ...state, todos: action.todos }

    // ── W3-t21: 思考过程块（全局态保持兼容 + 同步写入当前 assistant 消息，历史永久保留）─
    case 'THINKING_START': {
      const now = Date.now()
      const messages = [...state.messages]
      let targetIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') { targetIdx = i; break }
        if (messages[i].role === 'user') break
      }
      if (targetIdx >= 0 && state.running) {
        const msg = messages[targetIdx]
        const prev = typeof msg.thinking === 'string' ? msg.thinking : ''
        // Multi-round thinking within the same turn is preserved (separated by blank line).
        messages[targetIdx] = {
          ...msg,
          thinking: prev ? `${prev}\n\n` : '',
          thinkingActive: true,
          thinkingStartAt: msg.thinkingStartAt || now,
        }
      }
      return { ...state, messages, thinking: { open: true, text: '' } }
    }

    case 'THINKING_DELTA': {
      const delta = action.delta
      if (typeof delta !== 'string') return state
      const text = state.thinking.text + delta
      // 缓冲上限 4000 字符, 保留尾部（头部截断——最新推理最相关）
      const capped = text.length > THINKING_BUFFER_LIMIT ? text.slice(text.length - THINKING_BUFFER_LIMIT) : text
      const messages = [...state.messages]
      let targetIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') { targetIdx = i; break }
        if (messages[i].role === 'user') break
      }
      if (targetIdx >= 0 && state.running) {
        const msg = messages[targetIdx]
        const nextMsgThink = (typeof msg.thinking === 'string' ? msg.thinking : '') + delta
        const cappedMsg = nextMsgThink.length > THINKING_BUFFER_LIMIT
          ? nextMsgThink.slice(nextMsgThink.length - THINKING_BUFFER_LIMIT)
          : nextMsgThink
        messages[targetIdx] = { ...msg, thinking: cappedMsg, thinkingActive: true }
      }
      return { ...state, messages, thinking: { open: state.thinking.open, text: capped } }
    }

    case 'THINKING_END': {
      const messages = [...state.messages]
      let targetIdx = -1
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant') { targetIdx = i; break }
        if (messages[i].role === 'user') break
      }
      if (targetIdx >= 0) {
        const msg = messages[targetIdx]
        const started = Number.isFinite(msg.thinkingStartAt) ? msg.thinkingStartAt : null
        const cleanThink = typeof msg.thinking === 'string' ? msg.thinking.trim() : ''
        messages[targetIdx] = {
          ...msg,
          thinking: cleanThink,
          thinkingActive: false,
          thinkingMs: started ? Math.max(0, Date.now() - started) : (msg.thinkingMs ?? null),
          thinkingStartAt: null,
        }
      }
      // 全局 thinking.open 保持 true（兼容既有 W3-t21 单测语义）
      return { ...state, messages, thinking: { ...state.thinking, open: true } }
    }

    case 'THINKING_TOGGLE':
      // 展示态切换（折叠 ⇄ 展开）; 无思考内容时 no-op（Enter 回落既有行为）
      if (!state.thinking.text) return state
      return { ...state, thinking: { ...state.thinking, open: !state.thinking.open } }

    // ── 工作台右侧边栏（Ctrl+B / /sidebar）─────────────────────────────
    case 'SIDEBAR_TOGGLE':
      return { ...state, sidebarOpen: !state.sidebarOpen }

    case 'SIDEBAR_SET':
      return { ...state, sidebarOpen: Boolean(action.open) }

    // ── 子代理实时进度与历史（SUBAGENT_UPDATE / SUBAGENT_CLEAR）───────────
    case 'SUBAGENT_UPDATE': {
      const evt = (action.event && typeof action.event === 'object')
        ? action.event
        : (action.subagent && typeof action.subagent === 'object' ? action.subagent : null)
      if (!evt) return state
      const rawId = evt.id ?? evt.subagentId ?? evt.taskId
      if (rawId == null || String(rawId).trim() === '') return state
      const id = String(rawId).trim()

      const existingIdx = state.subagents.findIndex((s) => s.id === id)
      const prev = existingIdx >= 0 ? state.subagents[existingIdx] : null
      const now = Number.isFinite(evt.updatedAt)
        ? evt.updatedAt
        : (Number.isFinite(evt.timestamp) ? evt.timestamp : Date.now())

      const evtType = String(evt.type || '').toLowerCase()
      const explicitStatus = evt.status ? String(evt.status).toLowerCase() : ''
      let status = prev ? prev.status : 'running'
      if (explicitStatus) {
        if (explicitStatus === 'completed' || explicitStatus === 'success') status = 'done'
        else if (explicitStatus === 'failed' || explicitStatus === 'timeout') status = 'error'
        else if (explicitStatus === 'canceled' || explicitStatus === 'aborted' || explicitStatus === 'stopped') status = 'cancelled'
        else if (['running', 'queued', 'done', 'error', 'cancelled'].includes(explicitStatus)) status = explicitStatus
      } else if (evtType === 'done' || evtType === 'complete' || evtType === 'completed') {
        status = 'done'
      } else if (evtType === 'error' || evtType === 'failed' || evtType === 'timeout') {
        status = 'error'
      } else if (evtType === 'cancelled' || evtType === 'canceled' || evtType === 'cancel') {
        status = 'cancelled'
      } else if (evtType === 'start') {
        status = 'running'
      }

      const isTerminal = status === 'done' || status === 'error' || status === 'cancelled'

      // 工具进度追踪
      let currentTool = prev ? prev.currentTool : null
      let toolCount = prev && Number.isFinite(prev.toolCount) ? prev.toolCount : 0
      if (evt.tool != null) {
        if (typeof evt.tool === 'string') {
          currentTool = evt.tool || null
        } else if (typeof evt.tool === 'object') {
          const toolName = evt.tool.name ? String(evt.tool.name) : null
          const finishedTool = evt.tool.result !== undefined || evt.tool.error !== undefined
          if (finishedTool) {
            if (!toolName || currentTool === toolName) currentTool = null
          } else if (toolName) {
            currentTool = toolName
            toolCount += 1
          }
        }
      } else if (evt.currentTool !== undefined) {
        currentTool = evt.currentTool ? String(evt.currentTool) : null
      }
      if (Number.isFinite(evt.toolCount)) toolCount = Math.max(0, Math.floor(evt.toolCount))
      if (isTerminal) currentTool = null

      // 输出累积（支持完整 output 或流式 text delta，尾部保留 20000 上限）
      let output = prev ? (prev.output || '') : ''
      if (typeof evt.output === 'string') {
        output = evt.output.length > SUBAGENT_OUTPUT_LIMIT
          ? evt.output.slice(evt.output.length - SUBAGENT_OUTPUT_LIMIT)
          : evt.output
      } else if ((evtType === 'text' || evtType === 'stream') && typeof evt.delta === 'string' && evt.delta) {
        const joined = output + evt.delta
        output = joined.length > SUBAGENT_OUTPUT_LIMIT
          ? joined.slice(joined.length - SUBAGENT_OUTPUT_LIMIT)
          : joined
      }

      const error = evt.error != null ? String(evt.error) : (prev ? prev.error : null)
      let summary = prev ? (prev.summary || '') : ''
      if (typeof evt.summary === 'string' && evt.summary.trim()) {
        summary = evt.summary.trim()
      } else if (evtType === 'status' && typeof evt.text === 'string' && evt.text.trim()) {
        summary = evt.text.trim()
      } else if (status === 'error' && error) {
        summary = error
      } else if (status === 'done' && output) {
        const firstLine = output.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || ''
        if (firstLine) summary = firstLine.slice(0, 120)
      }

      const role = evt.role != null ? String(evt.role) : (prev ? prev.role : null)
      const fallbackName = evt.index != null ? `subagent-#${Number(evt.index) + 1}` : id
      const name = evt.name != null && String(evt.name).trim()
        ? String(evt.name).trim()
        : (prev ? prev.name : (role || fallbackName))
      const task = evt.task != null ? String(evt.task) : (prev ? prev.task : '')
      const startedAt = prev && Number.isFinite(prev.startedAt)
        ? prev.startedAt
        : (Number.isFinite(evt.startedAt) ? evt.startedAt : now)
      const finishedAt = isTerminal
        ? (Number.isFinite(evt.finishedAt) ? evt.finishedAt : now)
        : (prev ? prev.finishedAt : null)
      const latencyMs = Number.isFinite(evt.latencyMs)
        ? evt.latencyMs
        : (isTerminal && finishedAt != null && startedAt != null
          ? Math.max(0, finishedAt - startedAt)
          : (prev ? prev.latencyMs : null))
      const childSessionId = evt.childSessionId != null
        ? evt.childSessionId
        : (prev ? prev.childSessionId : null)

      const record = {
        id,
        name,
        role,
        task,
        status,
        currentTool,
        summary,
        output,
        error,
        startedAt,
        updatedAt: now,
        finishedAt,
        latencyMs,
        toolCount,
        childSessionId,
      }

      const nextList = [...state.subagents]
      if (existingIdx >= 0) {
        nextList[existingIdx] = record
      } else {
        nextList.push(record)
        // 超过上限时优先保留运行中记录，淘汰最早的终态记录
        while (nextList.length > SUBAGENT_HISTORY_LIMIT) {
          const dropIdx = nextList.findIndex((s) => s.status !== 'running' && s.status !== 'queued')
          nextList.splice(dropIdx >= 0 ? dropIdx : 0, 1)
        }
      }
      return { ...state, subagents: nextList }
    }

    case 'SUBAGENT_CLEAR':
      return state.subagents.length ? { ...state, subagents: [] } : state

    case 'RESET':
      return { ...initialTuiState }

    default:
      return state
  }
}

// `aether tui --smoke` 与交互验收（todo 15）用的状态摘要（纯函数、可 JSON 序列化）
export function summarizeState(state) {
  return {
    mode: state.mode,
    running: state.running,
    statusLine: state.statusLine,
    input: state.input,
    inputCursor: state.inputCursor ?? 0,
    messageCount: state.messages.length,
    lastMessageText: state.messages[state.messages.length - 1]?.text ?? '',
    toolCalls: state.toolCalls.map((t) => ({ name: t.name, status: t.status })),
    pendingPermission: state.pendingPermission ? state.pendingPermission.name : null,
    expandedTool: state.expandedTool,
    expandedMessage: state.expandedMessage ?? null, // W0-t7: 展开消息 id（smoke 可断言）
    steeringQueue: state.steeringQueue.length,
    budget: { ...state.budget },
    quitRequested: state.quitRequested,
    todos: Array.isArray(state.todos) ? state.todos.length : 0, // W1-t9: 计数（smoke JSON 紧凑）
    thinkingLen: state.thinking ? state.thinking.text.length : 0, // W3-t21: 仅计数, 保持 smoke JSON 紧凑
    sidebarOpen: Boolean(state.sidebarOpen),
    subagents: Array.isArray(state.subagents) ? state.subagents.length : 0,
  }
}

// ── W3-t21: 思考缓冲上限（THINKING_DELTA 累积尾部保留）──────────────────
export const THINKING_BUFFER_LIMIT = 4000

// ── 子代理历史与输出缓冲上限 ─────────────────────────────────────────────
export const SUBAGENT_HISTORY_LIMIT = 50
export const SUBAGENT_OUTPUT_LIMIT = 20000

// ── W0-t7: 消息渲染文本（截断/展开纯函数, App.mjs MessageLine 共用）──────────
// expanded=true → 完整文本（无 4000 上限、无提示）;
// 否则 >limit 截断并附可见的展开提示（Enter 展开）。
export const MESSAGE_TRUNCATE_LIMIT = 4000

export function messageDisplay(text, expanded, limit = MESSAGE_TRUNCATE_LIMIT) {
  const s = String(text ?? '')
  if (expanded || s.length <= limit) return s
  return `${s.slice(0, limit)} … (truncated, Enter 展开)`
}
