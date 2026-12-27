import { useState, useEffect, useMemo, useRef } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { useMotionTransitions } from '@/utils/motion'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import {
  Search, MessageSquare, Cpu, Settings as SettingsIcon, Brain, Shield, Zap,
  FlaskConical, FileDiff, TerminalSquare, FolderOpen, Eye, Bot, PanelRight, FileCode,
} from 'lucide-react'

// ───────────────────────────────────────────────────────────────────────────
// Global Command Center (Ctrl+K). Category tabs (All | Actions | Sessions |
// Files), workspace quick actions, FTS5 message search, and live file search.
// ───────────────────────────────────────────────────────────────────────────

type PaletteTab = 'all' | 'actions' | 'sessions' | 'files'
type CmdCategory = 'actions' | 'sessions' | 'files'

type Cmd = {
  id: string
  label: string
  hint?: string
  icon: typeof Search
  group: string
  category: CmdCategory
  run: () => void
}

type FtsHit = {
  id: number
  session_id: number
  role: string
  content: string
  session_title?: string
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'target', 'release', '.next', 'coverage'])
const TABS: { id: PaletteTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'actions', label: 'Actions' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'files', label: 'Files' },
]

function fuzzy(label: string, q: string): number {
  if (!q) return 1
  const l = label.toLowerCase()
  if (l.includes(q)) return 100 - l.indexOf(q)
  let qi = 0, score = 0, last = -1
  for (let i = 0; i < l.length && qi < q.length; i++) {
    if (l[i] === q[qi]) {
      score += (i - last === 1) ? 5 : 1
      last = i
      qi++
    }
  }
  return qi === q.length ? score : -1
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

function joinPath(base: string, name: string): string {
  if (!base) return name
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return base.endsWith('/') || base.endsWith('\\') ? `${base}${name}` : `${base}${sep}${name}`
}

/** Render and filter the application Command Center. */
export default function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [activeTab, setActiveTab] = useState<PaletteTab>('all')
  const [ftsHits, setFtsHits] = useState<FtsHit[]>([])
  const [ftsQuery, setFtsQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [workspaceCwd, setWorkspaceCwd] = useState<string | null>(null)
  const [fileEntries, setFileEntries] = useState<{ rel: string; full: string }[]>([])
  const [filesLoading, setFilesLoading] = useState(false)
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

  const currentSessionCwd = useMemo(() => {
    const sess = sessions.find((s) => s.id === currentSessionId)
    return sess?.cwd || (currentSessionId ? sessionConfigs[currentSessionId]?.workspace : null) || null
  }, [sessions, currentSessionId, sessionConfigs])

  const activeCwd = currentSessionCwd || workspaceCwd

  useEffect(() => {
    if (!open) return
    setQ('')
    setSel(0)
    setActiveTab('all')
    setFtsHits([])
    setFtsQuery('')
    setSearching(false)
    setFileEntries([])
    setTimeout(() => inputRef.current?.focus(), 0)
    if (!currentSessionCwd) {
      let cancelled = false
      window.electronAPI?.agent?.getWorkspace?.(currentSessionId ?? undefined)
        .then((ws) => { if (!cancelled && ws) setWorkspaceCwd(ws) })
        .catch(() => {})
      return () => { cancelled = true }
    }
  }, [open, currentSessionCwd, currentSessionId])

  // Debounced global FTS5 message search across all sessions
  useEffect(() => {
    const trimmed = q.trim()
    if (!open || trimmed.length < 2 || activeTab === 'files' || activeTab === 'actions') {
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
          if (!cancelled) { setFtsHits(Array.isArray(res?.messages) ? res.messages : []); setFtsQuery(trimmed) }
        } else if (searchApi?.messages) {
          const msgs = await searchApi.messages(trimmed)
          if (!cancelled) { setFtsHits(Array.isArray(msgs) ? msgs.slice(0, 12) : []); setFtsQuery(trimmed) }
        }
      } catch {
        if (!cancelled) { setFtsHits([]); setFtsQuery(trimmed) }
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 180)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [open, q, activeTab])

  // Workspace file listing via fs:list-dir (when Files tab active or All with query >= 2)
  useEffect(() => {
    const shouldList = open && Boolean(activeCwd) && (activeTab === 'files' || (activeTab === 'all' && q.trim().length >= 2))
    if (!shouldList || !activeCwd || !window.electronAPI?.fs?.listDir) return
    let cancelled = false
    setFilesLoading(true)
    const listDir = window.electronAPI.fs.listDir
    ;(async () => {
      try {
        const found: { rel: string; full: string }[] = []
        const rootRes = await listDir(activeCwd, currentSessionId ?? undefined)
        const rootEntries = rootRes?.ok && Array.isArray(rootRes.entries) ? rootRes.entries : []
        const subDirs: string[] = []
        for (const entry of rootEntries) {
          if (entry.isDir) {
            if (!SKIP_DIRS.has(entry.name) && subDirs.length < 12) subDirs.push(entry.name)
          } else {
            found.push({ rel: entry.name, full: joinPath(activeCwd, entry.name) })
          }
        }
        await Promise.all(subDirs.map(async (dirName) => {
          try {
            const subRes = await listDir(joinPath(activeCwd, dirName), currentSessionId ?? undefined)
            if (!subRes?.ok || !Array.isArray(subRes.entries)) return
            for (const item of subRes.entries) {
              if (!item.isDir && found.length < 160) {
                const rel = `${dirName}/${item.name}`
                found.push({ rel, full: joinPath(joinPath(activeCwd, dirName), item.name) })
              }
            }
          } catch {}
        }))
        if (!cancelled) setFileEntries(found.slice(0, 160))
      } catch {
        if (!cancelled) setFileEntries([])
      } finally {
        if (!cancelled) setFilesLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [open, activeCwd, activeTab, q, currentSessionId])

  const commands = useMemo<Cmd[]>(() => {
    const dispatchWorkspace = (eventName: string, detail?: unknown) => {
      setCurrentView('chat')
      requestAnimationFrame(() => {
        window.dispatchEvent(detail !== undefined ? new CustomEvent(eventName, { detail }) : new CustomEvent(eventName))
      })
      onClose()
    }
    const cmds: Cmd[] = [
      // Workspace Quick Actions (ZCode-style)
      { id: 'ws-review', label: 'Open Code Review', group: 'Workspace', category: 'actions', icon: FileDiff, run: () => dispatchWorkspace('aether:open-review-panel') },
      { id: 'ws-terminal', label: 'Open Terminal', group: 'Workspace', category: 'actions', icon: TerminalSquare, run: () => dispatchWorkspace('aether:open-terminal') },
      { id: 'ws-files', label: 'Open Workspace Files', group: 'Workspace', category: 'actions', icon: FolderOpen, run: () => dispatchWorkspace('aether:browse-dir', activeCwd || undefined) },
      { id: 'ws-preview', label: 'Open Preview', group: 'Workspace', category: 'actions', icon: Eye, run: () => dispatchWorkspace('aether:preview-artifact', { kind: 'markdown', title: 'Preview' }) },
      { id: 'ws-tasks', label: 'Open Subagents & Tasks', group: 'Workspace', category: 'actions', icon: Bot, run: () => dispatchWorkspace('aether:open-tasks-panel') },
      { id: 'ws-toggle', label: 'Toggle Workspace Panel', group: 'Workspace', category: 'actions', icon: PanelRight, run: () => dispatchWorkspace('aether:toggle-workspace-rail') },
    ]
    // Primary views
    const pages: [string, string, typeof Search][] = [
      ['chat', t('sidebar.nav.chat', '对话'), MessageSquare],
      ['arena', t('sidebar.nav.arena', '竞技场'), FlaskConical],
      ['settings', t('sidebar.nav.settings', '设置'), SettingsIcon],
    ]
    pages.forEach(([view, label, icon]) => {
      cmds.push({ id: `page-${view}`, label, group: t('cmd.group.navigate'), category: 'actions', icon, run: () => { setCurrentView(view as any); onClose() } })
    })
    // Agent modes
    const modes: [string, string, typeof Brain][] = [
      ['plan', t('agent.mode.plan', 'Plan (只读规划)'), Shield],
      ['act', t('agent.mode.act', 'Act (自动执行)'), Zap],
      ['yolo', t('agent.mode.yolo', 'YOLO (全自动执行)'), Zap],
    ]
    modes.forEach(([mode, label, icon]) => {
      cmds.push({ id: `mode-${mode}`, label: `${t('cmd.set_mode')} ${label}`, group: t('cmd.group.agent'), category: 'actions', icon, run: () => { setAgentMode(mode as any); onClose() } })
    })
    // Effort levels
    const efforts: [string, string][] = [['low', t('effort.low')], ['medium', t('effort.medium')], ['high', t('effort.high')]]
    efforts.forEach(([level, label]) => {
      cmds.push({ id: `effort-${level}`, label: `${t('cmd.set_effort')} ${label}`, group: t('cmd.group.effort'), category: 'actions', icon: Zap, run: () => { setThinkingEnabled(true); setEffortLevel(level as any); onClose() } })
    })
    cmds.push({ id: 'thinking-off', label: `${t('cmd.set_effort')} ${t('effort.off')}`, group: t('cmd.group.effort'), category: 'actions', icon: Zap, run: () => { setThinkingEnabled(false); onClose() } })
    // Sessions
    sessions.slice(0, 5).forEach((s) => {
      cmds.push({ id: `sess-${s.id}`, label: s.title || t('chat.new'), hint: t('cmd.switch_session'), group: t('cmd.group.recent_sessions'), category: 'sessions', icon: MessageSquare, run: () => { selectSession(s.id); setCurrentView('chat'); onClose() } })
    })
    sessions.slice(5, 30).forEach((s) => {
      cmds.push({ id: `sess-all-${s.id}`, label: s.title || t('chat.new'), hint: t('cmd.switch_session'), group: t('cmd.group.sessions'), category: 'sessions', icon: MessageSquare, run: () => { selectSession(s.id); setCurrentView('chat'); onClose() } })
    })
    // Models
    allModels.slice(0, 40).forEach((m) => {
      cmds.push({
        id: `model-${m.id}`, label: m.display_name || m.model_name, hint: t('cmd.use_model'), group: t('cmd.group.models'), category: 'actions', icon: Cpu,
        run: () => { if (currentSessionId) saveSessionConfig(currentSessionId, { providerId: m.provider_id, modelId: m.id }); onClose() },
      })
    })
    return cmds
  }, [sessions, allModels, setCurrentView, setAgentMode, setEffortLevel, setThinkingEnabled, selectSession, saveSessionConfig, currentSessionId, activeCwd, onClose, language])

  const filtered = useMemo(() => {
    const trimmed = q.trim()
    const lower = trimmed.toLowerCase()
    const scopedCmds = activeTab === 'all' ? commands : commands.filter((c) => c.category === activeTab)
    const base = !trimmed
      ? scopedCmds
      : scopedCmds
          .map((c) => ({ c, s: Math.max(fuzzy(c.label, lower), fuzzy(c.group, lower)) }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.c)

    const fileCmds: Cmd[] = []
    if (activeTab === 'files' || (activeTab === 'all' && trimmed.length >= 2)) {
      const matched = !trimmed
        ? fileEntries.slice(0, 40)
        : fileEntries
            .map((f) => ({ f, s: fuzzy(f.rel, lower) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s)
            .slice(0, 40)
            .map((x) => x.f)
      for (const f of matched) {
        fileCmds.push({
          id: `file-${f.full}`, label: f.rel, hint: 'Open', group: 'Files', category: 'files', icon: FileCode,
          run: () => {
            setCurrentView('chat')
            requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('aether:view-file', { detail: f.full })))
            onClose()
          },
        })
      }
    }

    const hitCmds: Cmd[] = []
    if ((activeTab === 'all' || activeTab === 'sessions') && trimmed.length >= 2 && ftsHits.length > 0 && ftsQuery === trimmed) {
      for (const m of ftsHits) {
        hitCmds.push({
          id: `fts-msg-${m.session_id}-${m.id}`, label: buildSnippet(m.content, trimmed) || `#${m.id}`, hint: m.session_title || `#${m.session_id}`,
          group: t('cmd.group.messages', '消息历史'), category: 'sessions', icon: MessageSquare,
          run: async () => {
            onClose()
            useStore.getState().setMessageSearchQuery(trimmed)
            useStore.getState().setPendingJumpTarget({ sessionId: m.session_id, messageId: m.id, query: trimmed })
            await selectSession(m.session_id)
            useStore.getState().setCurrentView('chat')
            window.dispatchEvent(new CustomEvent('aether:jump-to-message', { detail: { sessionId: m.session_id, messageId: m.id, query: trimmed } }))
          },
        })
      }
    }
    return [...base, ...fileCmds, ...hitCmds]
  }, [q, activeTab, commands, fileEntries, ftsHits, ftsQuery, selectSession, setCurrentView, onClose])

  useEffect(() => { setSel(0) }, [q, activeTab])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      if (e.key === 'Tab') {
        e.preventDefault()
        setActiveTab((cur) => {
          const idx = TABS.findIndex((tb) => tb.id === cur)
          return TABS[(idx + (e.shiftKey ? -1 : 1) + TABS.length) % TABS.length].id
        })
        return
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, Math.max(0, filtered.length - 1))) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)) }
      else if (e.key === 'Enter') { e.preventDefault(); filtered[sel]?.run() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, filtered, sel, onClose])

  const mt = useMotionTransitions()

  const groups: { name: string; cmds: Cmd[] }[] = []
  filtered.forEach((c) => {
    let g = groups.find((x) => x.name === c.group)
    if (!g) { g = { name: c.group, cmds: [] }; groups.push(g) }
    g.cmds.push(c)
  })
  let flatIdx = 0

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[110] flex items-start justify-center pt-[12vh] p-4">
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: mt.snappy }}
            exit={{ opacity: 0, transition: mt.exit }}
            className="absolute inset-0 bg-black/40"
            onClick={onClose}
          />
          <m.div
            initial={{ opacity: 0, scale: 0.96, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0, transition: mt.snappy }}
            exit={{ opacity: 0, scale: 0.97, y: -4, transition: mt.exit }}
            className="relative w-full max-w-lg rounded-[12px] border overflow-hidden"
            style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }}
          >
            <div className="flex items-center gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
              <Search size={15} className="shrink-0" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t('cmd.placeholder')}
                className="flex-1 bg-transparent outline-none text-sm"
                style={{ color: 'var(--text-primary)' }}
              />
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-[4px] border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>ESC</span>
            </div>

            <div role="tablist" aria-label="Command categories" className="flex items-center gap-1 px-3 py-1.5 border-b" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
              {TABS.map((tab) => {
                const active = activeTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => { setActiveTab(tab.id); inputRef.current?.focus() }}
                    className="relative px-2 py-0.5 rounded-[6px] text-[11px] font-medium hover:text-[var(--text-primary)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none motion-reduce:transform-none cursor-pointer"
                    style={{ color: active ? 'var(--text-primary)' : 'var(--text-muted)' }}
                  >
                    {active && (
                      <m.span
                        layoutId="cmd-tab-pill"
                        transition={mt.pill}
                        className="absolute inset-0 rounded-[6px] border"
                        style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-primary)' }}
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                )
              })}
              <span className="ms-auto text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>Tab</span>
            </div>

            <div className="max-h-[50vh] overflow-y-auto py-1">
              {filtered.length === 0 && (
                <div className="px-4 py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {activeTab === 'files' && !activeCwd
                    ? 'No active workspace directory'
                    : (searching || filesLoading)
                      ? t('cmd.searching', 'Searching...')
                      : t('cmd.empty')}
                </div>
              )}
              {groups.map((g) => (
                <div key={g.name}>
                  <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{g.name}</div>
                  {g.cmds.map((c) => {
                    const idx = flatIdx++
                    const active = idx === sel
                    const Icon = c.icon
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onMouseEnter={() => setSel(idx)}
                        onClick={() => c.run()}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none cursor-pointer"
                        style={active ? { backgroundColor: 'var(--bg-secondary)' } : undefined}
                      >
                        <Icon size={14} className="shrink-0" style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }} aria-hidden="true" />
                        <span className="flex-1 text-xs truncate" style={{ color: 'var(--text-primary)' }}>{c.label}</span>
                        {c.hint && <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>{c.hint}</span>}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
          </m.div>
        </div>
      )}
    </AnimatePresence>
  )
}
