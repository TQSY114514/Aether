import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useStore } from '@/store'
import { useUI } from '@/components/ui/feedback'
import { MessageSquare, Plus, Settings, ChevronLeft, ChevronDown, ChevronRight, Trash2, Search, Pin, Download, Loader2, TerminalSquare, PanelLeft, FlaskConical, FileText, Clock, FolderTree } from 'lucide-react'
import type { Session } from '@/types'
import { t } from '@/utils/i18n'
import { stripChannelMarkers } from '@/utils/markdown'
import { formatSessionAsMarkdown, downloadMarkdownFile } from '@/utils/exportMarkdown'
import MascotCompanion from '@/components/mascot/MascotCompanion'
import SidebarSessionRow from './SidebarSessionRow'
import { getSessionGroups, workspaceLabelOf, type SidebarGroupKind, type SidebarGroupMode } from './sidebarGrouping'


const PLACEHOLDER_TITLES = new Set(['新会话', '新对话', 'New Chat'])
const GROUP_MODE_KEY = 'aether:sidebar_group_mode'
const COLLAPSED_GROUPS_KEY = 'aether:sidebar_collapsed_groups'

function readGroupMode(): SidebarGroupMode {
  try {
    if (typeof localStorage === 'undefined') return 'time'
    return localStorage.getItem(GROUP_MODE_KEY) === 'workspace' ? 'workspace' : 'time'
  } catch {
    return 'time'
  }
}

function readCollapsedGroups(): Record<string, boolean> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(COLLAPSED_GROUPS_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function relativeTime(iso: string | undefined): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (isNaN(then)) return ''
  const diff = Date.now() - then
  const min = Math.floor(diff / 60000)
  if (min < 1) return t('time.just_now')
  if (min < 60) return t('time.minutes_ago', min)
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('time.hours_ago', hr)
  const day = Math.floor(hr / 24)
  if (day === 1) return t('time.yesterday')
  if (day < 7) return t('time.days_ago', day)
  return new Date(then).toLocaleDateString([], { month: 'numeric', day: 'numeric' })
}

export default function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const language = useStore((s) => s.language)
  const pendingQuestions = useStore((s) => s.pendingQuestions)
  const permissionRequests = useStore((s) => s.permissionRequests)
  const sessionStatusById = useStore((s) => s.sessionStatusById)
  const activeStreamingIds = useStore((s) => {
    const keys = Object.keys(s.streamingBySession)
    return keys.length > 0 ? keys.filter(id => Boolean(s.streamingBySession[Number(id)])).join(',') : ''
  })
  const currentView = useStore((s) => s.currentView)
  const setCurrentView = useStore((s) => s.setCurrentView)
  const selectSession = useStore((s) => s.selectSession)
  const deleteSession = useStore((s) => s.deleteSession)
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const setSidebarWidth = useStore((s) => s.setSidebarWidth)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const allModels = useStore((s) => s.allModels)
  const loadSessions = useStore((s) => s.loadSessions)
  const { confirm, toast } = useUI()

  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [groupMode, setGroupMode] = useState<SidebarGroupMode>(() => readGroupMode())
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => readCollapsedGroups())
  const [resizing, setResizing] = useState(false)
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; session: Session } | null>(null)
  const lowerQuery = searchQuery.toLowerCase()

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.()
    }
  }, [])

  const handleGroupModeChange = useCallback((mode: SidebarGroupMode) => {
    setGroupMode(mode)
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(GROUP_MODE_KEY, mode)
    } catch {}
  }, [])

  const toggleGroupCollapse = useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] }
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }, [])

  const startResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!sidebarOpen) return
    e.preventDefault()
    const startX = e.clientX
    const startW = sidebarWidth
    setResizing(true)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (ev: PointerEvent) => {
      const st = useStore.getState()
      const maxForChat = typeof window !== 'undefined'
        ? Math.max(200, window.innerWidth - (st.inspectorOpen ? st.inspectorWidth : 0) - 360)
        : 420
      const target = Math.min(startW + (ev.clientX - startX), maxForChat)
      setSidebarWidth(target)
    }
    const cleanup = () => {
      setResizing(false)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      resizeCleanupRef.current = null
    }
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }, [sidebarOpen, sidebarWidth, setSidebarWidth])

  const modelNameById = useMemo(() => {
    const map: Record<number, string> = {}
    for (const m of allModels) {
      map[m.id] = m.display_name || m.model_name
    }
    return map
  }, [allModels])

  const streamingIdSet = useMemo(() => {
    const set = new Set<number>()
    if (!activeStreamingIds) return set
    for (const part of activeStreamingIds.split(',')) {
      const n = Number(part)
      if (Number.isFinite(n) && n > 0) set.add(n)
    }
    return set
  }, [activeStreamingIds])

  const needsInputIds = useMemo(() => {
    const ids = new Set<number>()
    for (const q of pendingQuestions) {
      if (typeof q.sessionId === 'number') ids.add(q.sessionId)
    }
    for (const r of permissionRequests) {
      if (typeof r.sessionId === 'number') ids.add(r.sessionId)
    }
    return ids
  }, [pendingQuestions, permissionRequests])

  const visibleSessions = useMemo(() => {
    // Show sessions that have had at least one message or active state.
    return sessions.filter(
      (s) =>
        s.last_message ||
        (s.title && !PLACEHOLDER_TITLES.has(s.title)) ||
        streamingIdSet.has(s.id) ||
        needsInputIds.has(s.id) ||
        Boolean(sessionStatusById[s.id])
    )
  }, [sessions, streamingIdSet, needsInputIds, sessionStatusById])

  const filteredSessions = useMemo(() => {
    if (!lowerQuery) return visibleSessions
    return visibleSessions.filter((s) => (s.title || '').toLowerCase().includes(lowerQuery))
  }, [visibleSessions, lowerQuery])

  const groups = useMemo(
    () =>
      getSessionGroups({
        sessions: filteredSessions,
        needsInputIds,
        streamingIds: streamingIdSet,
        sessionStatusById,
        mode: groupMode,
        sessionConfigs,
        labels: {
          needsInput: t('sidebar.group.needs_input'),
          running: t('sidebar.group.running', '运行中'),
          attention: t('sidebar.group.attention', '待查看'),
          pinned: t('sidebar.group.pinned'),
          today: t('sidebar.group.today'),
          yesterday: t('sidebar.group.yesterday'),
          week: t('sidebar.group.week'),
          older: t('sidebar.group.older'),
          noWorkspace: t('sidebar.no_workspace', '无工作区'),
        },
      }),
    [filteredSessions, needsInputIds, streamingIdSet, sessionStatusById, groupMode, sessionConfigs, language]
  )

  type SidebarRow =
    | { type: 'header'; key: string; id: string; label: string; fullPath?: string; count: number; kind?: SidebarGroupKind; collapsed: boolean }
    | { type: 'session'; key: string; session: Session }

  const flatRows = useMemo<SidebarRow[]>(() => {
    const rows: SidebarRow[] = []
    for (const g of groups) {
      const collapsed = Boolean(collapsedGroups[g.id])
      rows.push({
        type: 'header',
        key: `hdr:${g.id}`,
        id: g.id,
        label: g.label,
        fullPath: g.fullPath,
        count: g.count,
        kind: g.kind,
        collapsed,
      })
      if (!collapsed) {
        for (const s of g.sessions) {
          rows.push({ type: 'session', key: `sess:${s.id}`, session: s })
        }
      }
    }
    return rows
  }, [groups, collapsedGroups])

  const needsInputSessions = useMemo(
    () => visibleSessions.filter((s) => needsInputIds.has(s.id)),
    [visibleSessions, needsInputIds]
  )
  const runningSessions = useMemo(
    () => visibleSessions.filter((s) => !needsInputIds.has(s.id) && streamingIdSet.has(s.id)),
    [visibleSessions, needsInputIds, streamingIdSet]
  )
  const attentionSessions = useMemo(
    () => visibleSessions.filter((s) => !needsInputIds.has(s.id) && !streamingIdSet.has(s.id) && Boolean(sessionStatusById[s.id])),
    [visibleSessions, needsInputIds, streamingIdSet, sessionStatusById]
  )

  const listScrollRef = useRef<HTMLDivElement>(null)
  const rowVirtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: (i) => (flatRows[i]?.type === 'header' ? 28 : 58),
    overscan: 8,
    getItemKey: (i) => flatRows[i].key,
  })

  const handleDoubleClick = (session: Session) => {
    setRenamingId(session.id); setRenameValue(session.title || '')
  }
  const handleRenameSubmit = useCallback(async () => {
    if (renamingId && renameValue.trim()) {
      await window.electronAPI.session.rename(renamingId, renameValue.trim())
      loadSessions()
    }
    setRenamingId(null)
  }, [renamingId, renameValue, loadSessions])

  const isPlaceholderTitle = (title: string | null) => {
    if (!title) return true
    return title === '新会话' || title === '新对话' || title === 'New Chat'
  }
  const previewOf = (text: string) => stripChannelMarkers(text || '').replace(/\s+/g, ' ').trim().slice(0, 32)

  // Close context menu on outside click
  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    return () => { window.removeEventListener('click', close); window.removeEventListener('contextmenu', close) }
  }, [ctxMenu])

  const [ftsMsgHits, setFtsMsgHits] = useState<Array<{ id: number; session_id: number; role: string; content: string; session_title?: string }>>([])
  const [ftsQuery, setFtsQuery] = useState('')
  const [ftsLoading, setFtsLoading] = useState(false)
  const [ftsFailed, setFtsFailed] = useState(false)

  useEffect(() => {
    const trimmed = searchQuery.trim()
    if (!sidebarOpen || trimmed.length < 2) {
      setFtsMsgHits([])
      setFtsQuery('')
      setFtsLoading(false)
      setFtsFailed(false)
      return
    }
    let cancelled = false
    setFtsLoading(true)
    const timer = setTimeout(async () => {
      try {
        const res = await window.electronAPI?.search?.messages?.(trimmed)
        if (!cancelled) {
          setFtsMsgHits(Array.isArray(res) ? res.slice(0, 10) : [])
          setFtsQuery(trimmed)
          setFtsFailed(false)
        }
      } catch {
        if (!cancelled) {
          setFtsMsgHits([])
          setFtsQuery(trimmed)
          setFtsFailed(true)
        }
      } finally {
        if (!cancelled) setFtsLoading(false)
      }
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [sidebarOpen, searchQuery])

  const exportSession = async (session: Session) => {
    try {
      const msgs = await window.electronAPI.message.list(session.id)
      const data = { session, messages: msgs }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `aetherai-session-${session.id}-${(session.title || 'chat').slice(0, 20)}.json`
      a.click(); URL.revokeObjectURL(a.href)
    } catch {
      toast(t('sidebar.export_failed', '导出失败，请重试'), { type: 'error' })
    }
  }

  const exportSessionMarkdown = async (session: Session) => {
    try {
      const msgs = await window.electronAPI.message.list(session.id)
      const md = formatSessionAsMarkdown(session, msgs)
      downloadMarkdownFile(`aetherai-session-${session.id}-${(session.title || 'chat').slice(0, 24)}`, md)
    } catch {
      toast(t('sidebar.export_failed', '导出失败，请重试'), { type: 'error' })
    }
  }

  return (
    <aside
      className={`relative h-full flex flex-col shrink-0 select-none overflow-hidden ${resizing ? 'transition-none' : 'transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]'}`}
      style={{
        width: sidebarOpen ? sidebarWidth : 44,
        maxWidth: sidebarOpen ? 'calc(100vw - 360px)' : undefined,
        backgroundColor: 'var(--bg-secondary)',
        borderRight: '1px solid var(--border)',
      }}
    >
      <div className="h-12 flex items-center justify-between px-3 shrink-0 app-drag border-b border-[var(--border)]">
        {sidebarOpen ? (
          <>
            <div className="flex items-center gap-2 pl-1">
              <span className="text-xs font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>Aether</span>
            </div>
            <button
              onClick={toggleSidebar}
              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)]/60 active:scale-[0.95] transition-colors app-no-drag outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
              title={`${t('sidebar.nav.collapse') || 'Collapse sidebar'} (Ctrl+B)`}
              aria-label="Collapse sidebar"
            >
              <ChevronLeft size={16} />
            </button>
          </>
        ) : (
          <button
            onClick={toggleSidebar}
            className="mx-auto p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)]/60 active:scale-[0.95] transition-colors app-no-drag outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            title={`${t('sidebar.nav.expand') || 'Open sidebar'} (Ctrl+B)`}
            aria-label="Open sidebar"
          >
            <PanelLeft size={16} />
          </button>
        )}
      </div>

      {!sidebarOpen ? (
        <div className="flex-1 flex flex-col items-center py-2 gap-1 app-no-drag w-[44px] tab-fade-in">
          <button
            onClick={() => useStore.getState().newChat()}
            className="p-2 rounded-md hover:bg-[var(--border)]/60 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors active:scale-[0.95] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            title={t('chat.new')}
          >
            <Plus size={16} />
          </button>
          <div className="w-5 my-1.5 border-t border-[var(--border)]" />
          {(needsInputSessions.length > 0 || runningSessions.length > 0 || attentionSessions.length > 0) && (
            <div className="flex flex-col items-center gap-1.5 py-1 w-full">
              {needsInputSessions.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    selectSession(needsInputSessions[0].id)
                    setCurrentView('chat')
                  }}
                  title={`${t('sidebar.group.needs_input')} (${needsInputSessions.length})`}
                  aria-label={`${t('sidebar.group.needs_input')} (${needsInputSessions.length})`}
                  className="w-7 h-7 rounded-md border flex flex-col items-center justify-center gap-0.5 hover:bg-[var(--content-bg)] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer transition-colors"
                  style={{ borderColor: 'var(--warning)', backgroundColor: 'var(--bg-primary)' }}
                >
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse motion-reduce:animate-none" style={{ backgroundColor: 'var(--warning)' }} />
                  <span className="text-[9px] font-mono font-semibold leading-none tabular-nums" style={{ color: 'var(--warning)' }}>{needsInputSessions.length}</span>
                </button>
              )}
              {runningSessions.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    selectSession(runningSessions[0].id)
                    setCurrentView('chat')
                  }}
                  title={`${t('sidebar.group.running', '运行中')} (${runningSessions.length})`}
                  aria-label={`${t('sidebar.group.running', '运行中')} (${runningSessions.length})`}
                  className="w-7 h-7 rounded-md border flex flex-col items-center justify-center gap-0.5 hover:bg-[var(--content-bg)] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer transition-colors"
                  style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-primary)' }}
                >
                  <Loader2 size={10} className="animate-spin motion-reduce:animate-none" style={{ color: 'var(--accent)' }} />
                  <span className="text-[9px] font-mono font-semibold leading-none tabular-nums" style={{ color: 'var(--accent)' }}>{runningSessions.length}</span>
                </button>
              )}
              {attentionSessions.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    selectSession(attentionSessions[0].id)
                    setCurrentView('chat')
                  }}
                  title={`${t('sidebar.group.attention', '待查看')} (${attentionSessions.length})`}
                  aria-label={`${t('sidebar.group.attention', '待查看')} (${attentionSessions.length})`}
                  className="w-7 h-7 rounded-md border flex flex-col items-center justify-center gap-0.5 hover:bg-[var(--content-bg)] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer transition-colors"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: attentionSessions.some((s) => sessionStatusById[s.id] === 'error') ? 'var(--error)' : 'var(--accent)' }}
                  />
                  <span className="text-[9px] font-mono font-semibold leading-none tabular-nums" style={{ color: 'var(--text-secondary)' }}>{attentionSessions.length}</span>
                </button>
              )}
            </div>
          )}
          <div className="mt-auto flex flex-col items-center gap-1 w-full pb-2">
            <MascotCompanion compact />
            {([
              { id: 'chat' as const, icon: MessageSquare, title: t('sidebar.nav.chat', '对话') },
              { id: 'arena' as const, icon: FlaskConical, title: t('sidebar.nav.arena', '竞技场') },
              { id: 'settings' as const, icon: Settings, title: t('sidebar.nav.settings', '设置') },
            ]).map(({ id, icon: ItemIcon, title }) => {
              const active = currentView === id || (id === 'chat' && currentView === 'workspace')
              return (
                <button
                  key={id}
                  onClick={() => setCurrentView(id)}
                  className={`relative p-2 rounded-md transition-all duration-200 hover:scale-110 active:scale-95 motion-reduce:transform-none motion-reduce:transition-none cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${active ? 'text-[var(--accent)] bg-[var(--content-bg)] shadow-xs' : 'text-[var(--text-secondary)] hover:bg-[var(--border)]/60 hover:text-[var(--text-primary)]'}`}
                  title={title}
                  aria-label={title}
                >
                  {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-[var(--accent)]" />}
                  <ItemIcon size={16} />
                </button>
              )
            })}
          </div>
        </div>
      ) : (
    <div className="flex-1 flex flex-col min-h-0 w-full tab-fade-in">
      <div className="px-2 pb-1.5 pt-2 shrink-0 flex items-center gap-1.5">
        <button
          onClick={() => useStore.getState().newChat()}
          className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium rounded-[6px] border bg-[var(--content-bg)] hover:bg-[var(--bg-secondary)] transition-all hover:shadow-2xs active:scale-[0.99] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
        >
          <Plus size={14} className="text-[var(--accent)]" />
          <span>{t('chat.new')}</span>
        </button>
      </div>
      <div className="px-2 pb-2 shrink-0 flex items-center gap-1.5">
        <div className="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1 rounded-[6px] border bg-[var(--content-bg)] text-xs transition-colors input-ring" style={{ borderColor: 'var(--border)' }}>
          <Search size={13} className="text-[var(--text-muted)] shrink-0" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('sidebar.search')}
            className="w-full bg-transparent outline-none text-xs text-[var(--text-primary)]"
          />
          {searchQuery && (
            <span className="text-[10px] shrink-0 px-1.5 rounded-full" style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
              {filteredSessions.length}
            </span>
          )}
        </div>
        <div
          className="flex items-center p-0.5 rounded-[6px] border shrink-0"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}
          role="group"
          aria-label={t('sidebar.group_by_time', '按时间分组')}
        >
          <button
            type="button"
            onClick={() => handleGroupModeChange('time')}
            aria-pressed={groupMode === 'time'}
            title={t('sidebar.group_by_time', '按时间分组')}
            aria-label={t('sidebar.group_by_time', '按时间分组')}
            className={`p-1 rounded-[4px] transition-colors active:scale-[0.96] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer ${
              groupMode === 'time' ? 'bg-[var(--bg-secondary)] text-[var(--accent)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Clock size={12} />
          </button>
          <button
            type="button"
            onClick={() => handleGroupModeChange('workspace')}
            aria-pressed={groupMode === 'workspace'}
            title={t('sidebar.group_by_workspace', '按工作区分组')}
            aria-label={t('sidebar.group_by_workspace', '按工作区分组')}
            className={`p-1 rounded-[4px] transition-colors active:scale-[0.96] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer ${
              groupMode === 'workspace' ? 'bg-[var(--bg-secondary)] text-[var(--accent)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FolderTree size={12} />
          </button>
        </div>
      </div>
      <div ref={listScrollRef} className="flex-1 overflow-y-auto px-2 pb-1 scroll-bounce">
        {flatRows.length === 0 && ftsMsgHits.length === 0 && (
          <div className="text-center py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
            {searchQuery
              ? ftsLoading
                ? t('sidebar.searching', '搜索中…')
                : ftsFailed
                  ? t('sidebar.search_failed', '搜索失败，请重试')
                  : t('sidebar.no_match')
              : t('sidebar.no_sessions')}
          </div>
        )}
        {flatRows.length > 0 && (
          <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
            {rowVirtualizer.getVirtualItems().map((vi) => {
              const row = flatRows[vi.index]
              return (
                <div
                  key={row.key}
                  data-index={vi.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${vi.start}px)`,
                  }}
                >
                  {row.type === 'header' ? (
                    <button
                      type="button"
                      onClick={() => toggleGroupCollapse(row.id)}
                      aria-expanded={!row.collapsed}
                      title={row.fullPath || row.label}
                      className="session-date w-full flex items-center justify-between text-left rounded-[4px] hover:bg-[var(--border)]/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors cursor-pointer"
                    >
                      <span
                        className="flex items-center gap-1 min-w-0 truncate"
                        style={
                          row.kind === 'needs_input'
                            ? { color: 'var(--warning)' }
                            : row.kind === 'running' || row.kind === 'attention'
                              ? { color: 'var(--accent)' }
                              : undefined
                        }
                      >
                        {row.collapsed ? (
                          <ChevronRight size={10} className="shrink-0 opacity-70" />
                        ) : (
                          <ChevronDown size={10} className="shrink-0 opacity-70" />
                        )}
                        {row.kind === 'needs_input' && (
                          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--warning)' }} />
                        )}
                        {row.kind === 'running' && (
                          <Loader2 size={10} className="shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />
                        )}
                        {row.kind === 'attention' && (
                          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} />
                        )}
                        <span className="truncate">{row.label}</span>
                      </span>
                      <span className="text-[10px] font-normal shrink-0 tabular-nums" style={{ color: 'var(--text-muted)', opacity: 0.7 }}>{row.count}</span>
                    </button>
                  ) : (
                    (() => {
                      const session = row.session
                      const isNeedsInput = needsInputIds.has(session.id)
                      const isStreaming = streamingIdSet.has(session.id)
                      const sessionStatus = sessionStatusById[session.id] || null
                      const cfg = sessionConfigs[session.id]
                      const rawCwd = cfg?.workspace || session.cwd || ''
                      const wsLabel = groupMode === 'time' ? workspaceLabelOf(rawCwd) : ''
                      const modelLabel = cfg?.modelId ? modelNameById[cfg.modelId] : ''
                      return (
                        <SidebarSessionRow
                          session={session}
                          isActive={currentSessionId === session.id}
                          isNeedsInput={isNeedsInput}
                          isStreaming={isStreaming}
                          sessionStatus={sessionStatus}
                          isRenaming={renamingId === session.id}
                          renameValue={renameValue}
                          timeLabel={relativeTime(session.updated_at || session.created_at)}
                          previewText={session.last_message ? previewOf(session.last_message) : ''}
                          workspaceLabel={wsLabel || undefined}
                          modelLabel={modelLabel || undefined}
                          onSelect={() => { selectSession(session.id); setCurrentView('chat') }}
                          onStartRename={() => handleDoubleClick(session)}
                          onRenameChange={setRenameValue}
                          onRenameSubmit={handleRenameSubmit}
                          onRenameCancel={() => setRenamingId(null)}
                          onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, session }) }}
                          onTogglePin={async (e) => {
                            e.stopPropagation()
                            const pinned = session.pinned ? 0 : 1
                            await window.electronAPI?.session?.pin?.(session.id, pinned)
                            loadSessions()
                          }}
                          onDelete={async (e) => {
                            e.stopPropagation()
                            const ok = await confirm({ title: t('chat.delete_confirm_title'), description: t('chat.delete_confirm_desc'), confirmText: t('chat.delete'), danger: true })
                            if (ok) deleteSession(session.id)
                          }}
                        />
                      )
                    })()
                  )}
                </div>
              )
            })}
          </div>
        )}
        {lowerQuery.length >= 2 && ftsMsgHits.length > 0 && ftsQuery === searchQuery.trim() && (
          <div className="mt-2 pt-1.5 border-t border-[var(--border)]">
            <div className="session-date flex items-center justify-between">
              <span>{t('cmd.group.messages', '消息历史')}</span>
              <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)', opacity: 0.7 }}>{ftsMsgHits.length}</span>
            </div>
            {ftsMsgHits.map((hit) => (
              <button
                key={`fts-${hit.session_id}-${hit.id}`}
                type="button"
                onClick={async () => {
                  const trimmedQuery = searchQuery.trim()
                  useStore.getState().setPendingJumpTarget({ sessionId: hit.session_id, messageId: hit.id, query: trimmedQuery })
                  await selectSession(hit.session_id)
                  setCurrentView('chat')
                  window.dispatchEvent(new CustomEvent('aether:jump-to-message', {
                    detail: { sessionId: hit.session_id, messageId: hit.id, query: trimmedQuery },
                  }))
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--content-bg)] transition-colors mb-0.5 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                  {hit.session_title || `#${hit.session_id}`}
                </div>
                <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {previewOf(hit.content)}
                </div>
              </button>
            ))}
          </div>
        )}
        {ctxMenu && (
          <div className="fixed z-50 rounded-lg border shadow-lg py-1 min-w-[180px] animate-spring-up"
            style={{ left: Math.min(ctxMenu.x, window.innerWidth - 200), top: Math.min(ctxMenu.y, window.innerHeight - 200), backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}>
            <button onClick={() => { setCtxMenu(null); handleDoubleClick(ctxMenu.session) }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--bg-secondary)] transition-colors flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              {t('sidebar.rename')}
            </button>
            <button onClick={() => { setCtxMenu(null); window.electronAPI?.session?.pin?.(ctxMenu.session.id, ctxMenu.session.pinned ? 0 : 1); loadSessions() }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--bg-secondary)] transition-colors flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Pin size={11} /> {ctxMenu.session.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
            </button>
            <div className="my-0.5" style={{ borderTop: '1px solid var(--border)' }} />
            <button onClick={() => { setCtxMenu(null); exportSession(ctxMenu.session) }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--bg-secondary)] transition-colors flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Download size={11} /> {t('sidebar.export_conversation')}
            </button>
            <button onClick={() => { setCtxMenu(null); exportSessionMarkdown(ctxMenu.session) }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--bg-secondary)] transition-colors flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <FileText size={11} /> {t('sidebar.export_markdown', '导出为 Markdown')}
            </button>
            <button onClick={async () => {
              setCtxMenu(null)
              const cmd = `aether tui --session ${ctxMenu.session.id}`
              try {
                await window.electronAPI?.system?.clipboardWrite?.(cmd)
                await window.electronAPI?.system?.notify?.({ title: t('session.tui_copied', '已复制终端命令'), body: cmd })
              } catch {}
            }}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--bg-secondary)] transition-colors flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <TerminalSquare size={11} /> {t('session.continue_in_tui', '在终端继续 (复制命令)')}
            </button>
            <div className="my-0.5" style={{ borderTop: '1px solid var(--border)' }} />
            <button onClick={async () => {
              setCtxMenu(null)
              const ok = await confirm({ title: t('chat.delete_confirm_title'), description: t('chat.delete_confirm_desc'), confirmText: t('chat.delete'), danger: true })
              if (ok) deleteSession(ctxMenu.session.id)
            }} className="w-full text-left px-3 py-1.5 text-xs hover:bg-red-50 transition-colors flex items-center gap-2" style={{ color: 'var(--error)' }}>
              <Trash2 size={11} /> {t('chat.delete')}
            </button>
          </div>
        )}
      </div>
      <MascotCompanion />
      <div className="p-1.5 space-y-0.5 shrink-0 border-t border-[var(--border)]">
        <NavItem icon={MessageSquare} label={t('sidebar.nav.chat', '对话')} active={currentView === 'chat' || currentView === 'workspace'} onClick={() => setCurrentView('chat')} />
        <NavItem icon={FlaskConical} label={t('sidebar.nav.arena', '竞技场')} active={currentView === 'arena'} onClick={() => setCurrentView('arena')} />
        <NavItem icon={Settings} label={t('sidebar.nav.settings', '设置')} active={currentView === 'settings'} onClick={() => setCurrentView('settings')} />
      </div>
        </div>
      )}
      {sidebarOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('sidebar.resize_hint', '拖拽调整宽度，双击重置')}
          title={t('sidebar.resize_hint', '拖拽调整宽度，双击重置')}
          onPointerDown={startResize}
          onDoubleClick={() => setSidebarWidth(250)}
          className="absolute top-0 right-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent)]/40 active:bg-[var(--accent)]/60 transition-colors z-20"
        />
      )}
    </aside>
  )
}

function NavItem({ icon: Icon, label, active, onClick, badge }: { icon: any; label: string; active: boolean; onClick: () => void; badge?: number }) {
  return (
    <button onClick={onClick} className={`group relative w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-all duration-200 motion-reduce:transform-none motion-reduce:transition-none press-scale cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${active ? 'bg-[var(--content-bg)] text-[var(--text-primary)] shadow-xs font-semibold' : 'text-[var(--text-secondary)] hover:bg-[var(--border)]/40 hover:text-[var(--text-primary)] hover:translate-x-0.5'}`}>
      <span className={`absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-[var(--accent)] transition-all duration-200 motion-reduce:transform-none motion-reduce:transition-none ${active ? 'opacity-100 scale-y-100' : 'opacity-0 scale-y-50'}`} />
      <Icon size={15} className={`transition-all duration-200 motion-reduce:transform-none motion-reduce:transition-none group-hover:scale-110 ${active ? 'text-[var(--accent)] scale-105' : 'text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'}`} />
      <span className="truncate">{label}</span>
      {badge ? (
        <span className="ms-auto flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded-full tabular-nums bg-[var(--accent)] text-white">
          <Loader2 size={8} className="animate-spin" />{badge}
        </span>
      ) : null}
    </button>
  )
}
