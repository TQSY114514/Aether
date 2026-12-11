import { useState, useEffect, useMemo, useRef } from 'react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { Search, MessageSquare, Cpu, Settings as SettingsIcon, Brain, Shield, Zap, FlaskConical, PanelLeft, PanelRight, Blocks } from 'lucide-react'

// ───────────────────────────────────────────────────────────────────────────
// Global command palette (Ctrl+K). Fuzzy-search across sessions, models,
// pages, skills, and agent modes. Enter runs the selected command; arrow keys
// navigate. Claude-Code-style fast switcher.
// ───────────────────────────────────────────────────────────────────────────

type Cmd = {
  id: string
  label: string
  hint?: string
  icon: typeof Search
  group: string
  run: () => void
}

// Simple subsequence fuzzy match with a preference for contiguous/prefix matches.
// Returns a score (higher = better) or -1 if no match. q is lowercased.
function fuzzy(label: string, q: string): number {
  if (!q) return 1
  const l = label.toLowerCase()
  if (l.includes(q)) return 100 - l.indexOf(q) // contiguous match, prefer early
  let qi = 0, score = 0, last = -1
  for (let i = 0; i < l.length && qi < q.length; i++) {
    if (l[i] === q[qi]) {
      score += (i - last === 1) ? 5 : 1 // reward contiguous
      last = i
      qi++
    }
  }
  return qi === q.length ? score : -1
}

type FtsHit = {
  id: number
  session_id: number
  role: string
  content: string
  session_title?: string
}

function buildSnippet(content: string, query: string): string {
  const flat = (content || '').replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  const idx = flat.toLowerCase().indexOf(query.toLowerCase())
  if (idx < 0) return flat.slice(0, 80) + (flat.length > 80 ? '...' : '')
  const start = Math.max(0, idx - 24)
  const end = Math.min(flat.length, idx + query.length + 56)
  return (start > 0 ? '...' : '') + flat.slice(start, end) + (end < flat.length ? '...' : '')
}

/** Render and filter the application command palette. */
export default function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [ftsHits, setFtsHits] = useState<FtsHit[]>([])
  const [ftsQuery, setFtsQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const sessions = useStore((s) => s.sessions)
  const language = useStore((s) => s.language)
  const selectSession = useStore((s) => s.selectSession)
  const allModels = useStore((s) => s.allModels)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const saveSessionConfig = useStore((s) => s.saveSessionConfig)
  const setCurrentView = useStore((s) => s.setCurrentView)
  const setAgentMode = useStore((s) => s.setAgentMode)
  const setEffortLevel = useStore((s) => s.setEffortLevel)
  const setThinkingEnabled = useStore((s) => s.setThinkingEnabled)
  const effortLevel = useStore((s) => s.effortLevel)
  const toggleSidebar = useStore((s) => s.toggleSidebar)

  useEffect(() => {
    if (open) {
      setQ('')
      setSel(0)
      setFtsHits([])
      setFtsQuery('')
      setSearching(false)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  // Debounced global FTS5 message search across all sessions
  useEffect(() => {
    const trimmed = q.trim()
    if (!open || trimmed.length < 2) {
      setFtsHits([])
      setFtsQuery('')
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const searchApi = window.electronAPI?.search
        if (searchApi?.unified) {
          const res = await searchApi.unified(trimmed, { limit: 12 })
          if (!cancelled) {
            setFtsHits(Array.isArray(res?.messages) ? res.messages : [])
            setFtsQuery(trimmed)
          }
        } else if (searchApi?.messages) {
          const msgs = await searchApi.messages(trimmed)
          if (!cancelled) {
            setFtsHits(Array.isArray(msgs) ? msgs.slice(0, 12) : [])
            setFtsQuery(trimmed)
          }
        }
      } catch {
        if (!cancelled) {
          setFtsHits([])
          setFtsQuery(trimmed)
        }
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, q])

  const commands = useMemo<Cmd[]>(() => {
    const cmds: Cmd[] = []
    // Pages (3 primary workbench views + direct settings domains)
    const pages: [string, string, typeof Search][] = [
      ['chat', t('sidebar.nav.chat', '对话'), MessageSquare],
      ['arena', t('sidebar.nav.arena', '竞技场'), FlaskConical],
      ['models', t('sidebar.nav.models', '模型'), Cpu],
      ['memory', t('sidebar.nav.memory', '记忆'), Brain],
      ['skills', t('settings.tools.skills', '技能与扩展'), Blocks],
      ['settings', t('sidebar.nav.settings', '设置'), SettingsIcon],
    ]
    pages.forEach(([view, label, icon]) => {
      cmds.push({ id: `page-${view}`, label, group: t('cmd.group.navigate'), icon, run: () => { setCurrentView(view as any); onClose() } })
    })
    cmds.push({
      id: 'toggle-sidebar',
      label: t('sidebar.nav.toggle', '切换侧边栏'),
      hint: 'Ctrl+B',
      group: t('cmd.group.navigate'),
      icon: PanelLeft,
      run: () => { toggleSidebar(); onClose() },
    })
    cmds.push({
      id: 'toggle-inspector',
      label: t('inspector.toggle', '切换工作台面板'),
      hint: 'Ctrl+Shift+B',
      group: t('cmd.group.navigate'),
      icon: PanelRight,
      run: () => { setCurrentView('chat'); useStore.getState().toggleInspector(); onClose() },
    })
    // Agent modes (Plan / Act / YOLO)
    const modes: [string, string, typeof Brain][] = [
      ['plan', t('agent.mode.plan', 'Plan (只读规划)'), Shield],
      ['act', t('agent.mode.act', 'Act (自动执行)'), Zap],
      ['yolo', t('agent.mode.yolo', 'YOLO (全自动执行)'), Zap],
    ]
    modes.forEach(([mode, label, icon]) => {
      cmds.push({ id: `mode-${mode}`, label: `${t('cmd.set_mode')} ${label}`, group: t('cmd.group.agent'), icon, run: () => { setAgentMode(mode as any); onClose() } })
    })
    // Effort levels
    const efforts: [string, string][] = [
      ['low', t('effort.low')],
      ['medium', t('effort.medium')],
      ['high', t('effort.high')],
    ]
    efforts.forEach(([level, label]) => {
      cmds.push({ id: `effort-${level}`, label: `${t('cmd.set_effort')} ${label}`, group: t('cmd.group.effort'), icon: Zap, run: () => { setThinkingEnabled(true); setEffortLevel(level as any); onClose() } })
    })
    // Thinking toggle
    cmds.push({ id: `thinking-off`, label: `${t('cmd.set_effort')} ${t('effort.off')}`, group: t('cmd.group.effort'), icon: Zap, run: () => { setThinkingEnabled(false); onClose() } })
    // Recent sessions (last 5)
    sessions.slice(0, 5).forEach((s) => {
      cmds.push({ id: `sess-${s.id}`, label: s.title || t('chat.new'), hint: t('cmd.switch_session'), group: t('cmd.group.recent_sessions'), icon: MessageSquare, run: () => { selectSession(s.id); setCurrentView('chat'); onClose() } })
    })
    // Sessions (all)
    sessions.slice(5, 30).forEach((s) => {
      cmds.push({ id: `sess-all-${s.id}`, label: s.title || t('chat.new'), hint: t('cmd.switch_session'), group: t('cmd.group.sessions'), icon: MessageSquare, run: () => { selectSession(s.id); setCurrentView('chat'); onClose() } })
    })
    // Models (apply to current session)
    allModels.slice(0, 40).forEach((m) => {
      cmds.push({ id: `model-${m.id}`, label: m.display_name || m.model_name, hint: t('cmd.use_model'), group: t('cmd.group.models'), icon: Cpu, run: () => {
        if (currentSessionId) saveSessionConfig(currentSessionId, { providerId: m.provider_id, modelId: m.id })
        onClose()
      } })
    })
    return cmds
  }, [sessions, allModels, setCurrentView, setAgentMode, setEffortLevel, selectSession, saveSessionConfig, currentSessionId, onClose, language])

  const filtered = useMemo(() => {
    const trimmed = q.trim()
    const base = !trimmed
      ? commands
      : commands
          .map(c => ({ c, s: Math.max(fuzzy(c.label, trimmed.toLowerCase()), fuzzy(c.group, trimmed.toLowerCase())) }))
          .filter(x => x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map(x => x.c)

    if (trimmed.length < 2 || ftsHits.length === 0 || ftsQuery !== trimmed) return base
    const hitCmds: Cmd[] = ftsHits.map((m) => ({
      id: `fts-msg-${m.session_id}-${m.id}`,
      label: buildSnippet(m.content, trimmed) || `#${m.id}`,
      hint: m.session_title || `#${m.session_id}`,
      group: t('cmd.group.messages', '消息历史'),
      icon: MessageSquare,
      run: async () => {
        onClose()
        useStore.getState().setMessageSearchQuery(trimmed)
        useStore.getState().setPendingJumpTarget({ sessionId: m.session_id, messageId: m.id, query: trimmed })
        await selectSession(m.session_id)
        useStore.getState().setCurrentView('chat')
        window.dispatchEvent(
          new CustomEvent('aether:jump-to-message', {
            detail: { sessionId: m.session_id, messageId: m.id, query: trimmed },
          })
        )
      },
    }))
    return [...base, ...hitCmds]
  }, [q, commands, ftsHits, ftsQuery, selectSession, onClose])

  useEffect(() => { setSel(0) }, [q])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel(i => Math.min(i + 1, filtered.length - 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(i => Math.max(i - 1, 0)) }
      else if (e.key === 'Enter') { e.preventDefault(); filtered[sel]?.run() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, filtered, sel, onClose])

  if (!open) return null

  // Group filtered results for display.
  const groups: { name: string; cmds: Cmd[] }[] = []
  filtered.forEach(c => {
    let g = groups.find(x => x.name === c.group)
    if (!g) { g = { name: c.group, cmds: [] }; groups.push(g) }
    g.cmds.push(c)
  })
  let flatIdx = 0

  return (
    <div className="fixed inset-0 z-[110] flex items-start justify-center pt-[12vh] p-4">
      <div className="absolute inset-0 bg-black/40 modal-backdrop-fade" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-lg border shadow-xl overflow-hidden"
        style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <Search size={16} className="text-gray-400 shrink-0" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={t('cmd.placeholder')}
            className="flex-1 bg-transparent outline-none text-sm" style={{ color: 'var(--text-primary)' }} />
          <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>ESC</span>
        </div>
        <div className="max-h-[50vh] overflow-y-auto py-1">
          {filtered.length === 0 && (
            <div className="px-4 py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {searching ? t('cmd.searching', 'Searching message history...') : t('cmd.empty')}
            </div>
          )}
          {groups.map(g => (
            <div key={g.name}>
              <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{g.name}</div>
              {g.cmds.map(c => {
                const idx = flatIdx++
                const active = idx === sel
                const Icon = c.icon
                return (
                  <button key={c.id} onMouseEnter={() => setSel(idx)} onClick={() => c.run()}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors"
                    style={active ? { backgroundColor: 'var(--bg-secondary)' } : {}}>
                    <Icon size={14} className="shrink-0" style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }} />
                    <span className="flex-1 text-xs truncate" style={{ color: 'var(--text-primary)' }}>{c.label}</span>
                    {c.hint && <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{c.hint}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
