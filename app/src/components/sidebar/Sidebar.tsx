import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useStore } from '@/store'
import { useUI } from '@/components/ui/feedback'
import {
  Archive, ArchiveRestore, CheckSquare, ChevronDown, ChevronLeft, ChevronRight,
  Copy, Download, FileText, FlaskConical, Folder, FolderOpen, Inbox, Loader2, Mail, MailOpen,
  MessageSquare, PanelLeft, Pin, Plus, Search, Settings, TerminalSquare, Trash2, X,
} from 'lucide-react'
import type { Session } from '@/types'
import { getLang, t } from '@/utils/i18n'
import { stripChannelMarkers } from '@/utils/markdown'
import { formatSessionAsMarkdown, downloadMarkdownFile } from '@/utils/exportMarkdown'
import MascotCompanion from '@/components/mascot/MascotCompanion'
import SidebarSessionRow from './SidebarSessionRow'
import {
  buildSidebarRows, clampMenuCoords, clampSidebarWidth, clearSessionUnread, collectNeedsInputIds,
  estimateSidebarRowHeight, extractProjectKey, filterVisibleSessions, markSessionUnread,
  parseStreamingIdSet, pruneSelectedSessionIds, readSidebarPrefs, readUnreadSessionIds,
  SIDEBAR_COLLAPSED_WIDTH, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH,
  summarizeSelectionForBulk, writeSidebarPrefs, writeUnreadSessionIds, type SidebarPrefs,
} from './sidebarGrouping'

function tr(key: string, en: string, zh: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  const tpl = getLang().startsWith('zh') ? zh : en
  return args.length ? tpl.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : tpl
}

function relativeTime(iso: string | undefined): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (isNaN(then)) return ''
  const min = Math.floor((Date.now() - then) / 60000)
  if (min < 1) return t('time.just_now')
  if (min < 60) return t('time.minutes_ago', min)
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('time.hours_ago', hr)
  const day = Math.floor(hr / 24)
  if (day === 1) return t('time.yesterday')
  if (day < 7) return t('time.days_ago', day)
  return new Date(then).toLocaleDateString([], { month: 'numeric', day: 'numeric' })
}

const previewOf = (text: string) => stripChannelMarkers(text || '').replace(/\s+/g, ' ').trim().slice(0, 32)
const FOCUS_RING = 'outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none'
const ICON_CTRL = `p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)]/60 active:scale-[0.95] motion-reduce:transform-none app-no-drag cursor-pointer ${FOCUS_RING}`
const PILL_BTN = `inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] rounded-[6px] border active:scale-[0.97] motion-reduce:transform-none cursor-pointer ${FOCUS_RING}`
const BULK_BTN = `px-2 py-1 rounded-[6px] border text-[11px] font-medium inline-flex items-center gap-1 active:scale-[0.97] motion-reduce:transform-none cursor-pointer ${FOCUS_RING}`
const CTX_ITEM = 'w-full text-left px-3 py-1.5 text-xs hover:bg-[var(--bg-secondary)] active:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none flex items-center gap-2 cursor-pointer'

export default function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const language = useStore((s) => s.language)
  const pendingQuestions = useStore((s) => s.pendingQuestions)
  const permissionRequests = useStore((s) => s.permissionRequests)
  const sessionStatusById = useStore((s) => s.sessionStatusById)
  const activeStreamingIds = useStore((s) => Object.keys(s.streamingBySession).filter((id) => Boolean(s.streamingBySession[Number(id)])).join(','))
  const currentView = useStore((s) => s.currentView)
  const setCurrentView = useStore((s) => s.setCurrentView)
  const selectSession = useStore((s) => s.selectSession)
  const deleteSession = useStore((s) => s.deleteSession)
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const loadSessions = useStore((s) => s.loadSessions)
  const { confirm, toast } = useUI()

  const [prefs, setPrefs] = useState<SidebarPrefs>(() => readSidebarPrefs())
  const [resizing, setResizing] = useState(false)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const dragCleanupRef = useRef<(() => void) | null>(null)

  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; session: Session } | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [creatingProjectKey, setCreatingProjectKey] = useState<string | null>(null)
  const [ftsState, setFtsState] = useState<{ hits: Array<{ id: number; session_id: number; role: string; content: string; session_title?: string }>; query: string; loading: boolean; failed: boolean }>({ hits: [], query: '', loading: false, failed: false })
  const [unreadIds, setUnreadIds] = useState<Set<number>>(() => readUnreadSessionIds())
  const prevStreamingRef = useRef<Set<number>>(new Set())
  const lowerQuery = searchQuery.trim().toLowerCase()

  useEffect(() => { if (!resizing) writeSidebarPrefs(prefs) }, [prefs, resizing])
  useEffect(() => { writeUnreadSessionIds(unreadIds) }, [unreadIds])
  useEffect(() => () => { dragCleanupRef.current?.() }, [])

  const streamingIdSet = useMemo(() => parseStreamingIdSet(activeStreamingIds), [activeStreamingIds])
  useEffect(() => {
    const prev = prevStreamingRef.current; prevStreamingRef.current = streamingIdSet
    const done: number[] = []
    prev.forEach((id) => { if (!streamingIdSet.has(id) && id !== currentSessionId) done.push(id) })
    if (done.length > 0) setUnreadIds((s) => done.reduce((acc, id) => markSessionUnread(acc, id), s))
  }, [streamingIdSet, currentSessionId])
  useEffect(() => { if (currentSessionId) setUnreadIds((s) => clearSessionUnread(s, currentSessionId)) }, [currentSessionId])

  const needsInputIds = useMemo(() => collectNeedsInputIds(pendingQuestions, permissionRequests), [pendingQuestions, permissionRequests])
  const visibleSessions = useMemo(
    () => filterVisibleSessions(sessions, needsInputIds, streamingIdSet, sessionStatusById),
    [sessions, needsInputIds, streamingIdSet, sessionStatusById]
  )

  const { rows: flatRows, archivedCount, unreadCount, matchedCount, visibleSessionIds } = useMemo(() => buildSidebarRows({
    sessions: visibleSessions,
    groupMode: prefs.groupMode,
    showArchived: prefs.showArchived,
    showUnreadOnly: prefs.showUnreadOnly,
    query: searchQuery,
    needsInputIds,
    streamingIds: streamingIdSet,
    unreadIds,
    sessionStatusById,
    collapsedProjects: prefs.collapsedProjects,
    expandedProjectLimits: prefs.expandedProjectLimits,
    labels: {
      needsInput: t('sidebar.group.needs_input'), running: t('sidebar.group.running'),
      attention: t('sidebar.group.attention'), pinned: t('sidebar.group.pinned'),
      today: t('sidebar.group.today'), yesterday: t('sidebar.group.yesterday'),
      week: t('sidebar.group.week'), older: t('sidebar.group.older'),
      noWorkspace: tr('sidebar.group.general', 'General', '通用'),
    },
  }), [visibleSessions, prefs.groupMode, prefs.showArchived, prefs.showUnreadOnly, searchQuery, needsInputIds, streamingIdSet, unreadIds, sessionStatusById, prefs.collapsedProjects, prefs.expandedProjectLimits, language])

  useEffect(() => {
    if (!selectionMode) return
    setSelectedIds((prev) => {
      const next = pruneSelectedSessionIds(prev, visibleSessionIds)
      return next.size === prev.size ? prev : next
    })
  }, [selectionMode, visibleSessionIds])

  const bulkSummary = useMemo(() => summarizeSelectionForBulk(visibleSessions, selectedIds), [visibleSessions, selectedIds])
  const listScrollRef = useRef<HTMLDivElement>(null)
  const rowVirtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: (i) => estimateSidebarRowHeight(flatRows[i]),
    overscan: 8,
    getItemKey: (i) => flatRows[i].key,
  })

  // Right-edge drag resize (200..420px, double-click resets to 250px, zero lag during drag).
  const handleResizePointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = prefsRef.current.width
    let latestWidth = startWidth
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    setResizing(true)
    const onMove = (ev: PointerEvent) => {
      const next = clampSidebarWidth(startWidth + (ev.clientX - startX))
      latestWidth = next
      setPrefs((p) => (p.width === next ? p : { ...p, width: next }))
    }
    const finish = () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      dragCleanupRef.current = null
      setResizing(false)
      writeSidebarPrefs({ ...prefsRef.current, width: latestWidth })
    }
    dragCleanupRef.current = finish
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }, [])

  const handleResizeKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); setPrefs((p) => ({ ...p, width: clampSidebarWidth(p.width + 16) })) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setPrefs((p) => ({ ...p, width: clampSidebarWidth(p.width - 16) })) }
    else if (e.key === 'Home') { e.preventDefault(); setPrefs((p) => ({ ...p, width: SIDEBAR_DEFAULT_WIDTH })) }
  }, [])

  const handleStartRename = useCallback((session: Session) => { setRenamingId(session.id); setRenameValue(session.title || '') }, [])
  const handleRenameSubmit = useCallback(async () => {
    if (renamingId && renameValue.trim()) { await window.electronAPI.session.rename(renamingId, renameValue.trim()); loadSessions() }
    setRenamingId(null)
  }, [renamingId, renameValue, loadSessions])

  const handleToggleArchive = useCallback(async (session: Session) => {
    try {
      const res = await window.electronAPI?.session?.archive?.(session.id, session.archived ? 0 : 1)
      if (res && res.ok === false) throw new Error(res.error || 'archive failed')
      await loadSessions()
    } catch {
      toast(tr('sidebar.archive_failed', 'Failed to update archive state', '归档操作失败，请重试'), { type: 'error' })
    }
  }, [loadSessions, toast])

  const handleCreateInProject = useCallback(async (projectKey: string, fullPath: string | null) => {
    if (creatingProjectKey) return
    setCreatingProjectKey(projectKey)
    try {
      const st = useStore.getState()
      const defModel = st.defaultModelId ? st.allModels.find((m) => m.id === st.defaultModelId) : null
      const res = await window.electronAPI.session.createAndSelect({
        cwd: fullPath ?? undefined,
        providerId: defModel?.provider_id ?? null,
        modelId: defModel?.id ?? null,
        personaId: st.defaultPersonaId ?? null,
      })
      await loadSessions()
      if (res?.session?.id) await selectSession(res.session.id)
      setCurrentView('chat')
    } catch {
      toast(tr('sidebar.create_in_project_failed', 'Failed to create conversation', '创建会话失败，请重试'), { type: 'error' })
    } finally {
      setCreatingProjectKey(null)
    }
  }, [creatingProjectKey, loadSessions, selectSession, setCurrentView, toast])

  const toggleSelectSession = useCallback((id: number) => {
    setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  }, [])
  const exitSelectionMode = useCallback(() => { setSelectionMode(false); setSelectedIds(new Set()) }, [])

  const handleBulkArchive = useCallback(async (targetArchived: 0 | 1) => {
    const ids = targetArchived === 1 ? bulkSummary.activeIds : bulkSummary.archivedIds
    if (ids.length === 0 || bulkBusy) return
    setBulkBusy(true)
    try {
      let failed = false
      const succeeded: number[] = []
      for (const id of ids) {
        const res = await window.electronAPI?.session?.archive?.(id, targetArchived)
        if (res && res.ok === false) failed = true
        else succeeded.push(id)
      }
      await loadSessions()
      setSelectedIds((prev) => { const next = new Set(prev); for (const id of succeeded) next.delete(id); return next })
      if (failed) toast(tr('sidebar.archive_failed', 'Failed to update archive state', '归档操作失败，请重试'), { type: 'error' })
    } catch {
      toast(tr('sidebar.archive_failed', 'Failed to update archive state', '归档操作失败，请重试'), { type: 'error' })
    } finally {
      setBulkBusy(false)
    }
  }, [bulkSummary, bulkBusy, loadSessions, toast])

  const handleBulkDelete = useCallback(async () => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || bulkBusy) return
    const ok = await confirm({
      title: tr('sidebar.bulk_delete_title', 'Delete {0} conversations', '删除 {0} 个会话', ids.length),
      description: tr('sidebar.bulk_delete_desc', 'Permanently delete {0} selected conversations and all their messages?', '确认永久删除已选中的 {0} 个会话及其全部消息？', ids.length),
      confirmText: t('chat.delete'),
      danger: true,
    })
    if (!ok) return
    setBulkBusy(true)
    try {
      for (const id of ids) await deleteSession(id)
      exitSelectionMode()
    } catch {
      toast(tr('sidebar.bulk_delete_failed', 'Failed to delete some conversations', '部分会话删除失败，请重试'), { type: 'error' })
    } finally {
      setBulkBusy(false)
    }
  }, [selectedIds, bulkBusy, confirm, deleteSession, exitSelectionMode, toast])

  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtxMenu(null) }
    window.addEventListener('click', close); window.addEventListener('contextmenu', close); window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('click', close); window.removeEventListener('contextmenu', close); window.removeEventListener('keydown', onKeyDown) }
  }, [ctxMenu])

  useEffect(() => {
    const trimmed = searchQuery.trim()
    if (!sidebarOpen || trimmed.length < 2) { setFtsState({ hits: [], query: '', loading: false, failed: false }); return }
    let cancelled = false
    setFtsState((s) => ({ ...s, loading: true }))
    const timer = setTimeout(async () => {
      try {
        const res = await window.electronAPI?.search?.messages?.(trimmed)
        if (!cancelled) setFtsState({ hits: Array.isArray(res) ? res.slice(0, 10) : [], query: trimmed, loading: false, failed: false })
      } catch {
        if (!cancelled) setFtsState({ hits: [], query: trimmed, loading: false, failed: true })
      }
    }, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [sidebarOpen, searchQuery])

  const exportSession = async (session: Session, asMarkdown: boolean) => {
    try {
      const msgs = await window.electronAPI.message.list(session.id)
      if (asMarkdown) { downloadMarkdownFile(`aetherai-session-${session.id}-${(session.title || 'chat').slice(0, 24)}`, formatSessionAsMarkdown(session, msgs)); return }
      const blob = new Blob([JSON.stringify({ session, messages: msgs }, null, 2)], { type: 'application/json' })
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `aetherai-session-${session.id}-${(session.title || 'chat').slice(0, 20)}.json`
      a.click(); URL.revokeObjectURL(a.href)
    } catch {
      toast(t('sidebar.export_failed'), { type: 'error' })
    }
  }

  const allVisibleSelected = visibleSessionIds.length > 0 && visibleSessionIds.every((id) => selectedIds.has(id))
  const menuCoords = ctxMenu && typeof window !== 'undefined' ? clampMenuCoords(ctxMenu.x, ctxMenu.y, window.innerWidth, window.innerHeight) : null

  return (
    <aside
      className={`relative h-full flex flex-col shrink-0 select-none overflow-hidden ${resizing ? 'transition-none' : 'transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none'}`}
      style={{ width: sidebarOpen ? prefs.width : SIDEBAR_COLLAPSED_WIDTH, backgroundColor: 'var(--bg-secondary)', borderRight: '1px solid var(--border)' }}
    >
      <div className="h-12 flex items-center justify-between px-3 shrink-0 app-drag border-b border-[var(--border)]">
        {sidebarOpen ? (
          <>
            <span className="pl-1 text-xs font-semibold tracking-tight truncate" style={{ color: 'var(--text-primary)' }}>Aether</span>
            <button type="button" onClick={toggleSidebar} className={ICON_CTRL} title={t('sidebar.nav.collapse')} aria-label={t('sidebar.nav.collapse')}><ChevronLeft size={16} /></button>
          </>
        ) : (
          <button type="button" onClick={toggleSidebar} className={`mx-auto p-1.5 ${ICON_CTRL}`} title={t('sidebar.nav.expand')} aria-label={t('sidebar.nav.expand')}><PanelLeft size={16} /></button>
        )}
      </div>

      {!sidebarOpen ? (
        <div className="flex-1 flex flex-col items-center py-2 gap-1 app-no-drag w-[44px] tab-fade-in">
          <button type="button" onClick={() => useStore.getState().newChat()} className={`p-2 rounded-[6px] hover:bg-[var(--border)]/60 text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-[0.95] motion-reduce:transform-none cursor-pointer ${FOCUS_RING}`} title={t('chat.new')} aria-label={t('chat.new')}>
            <Plus size={16} />
          </button>
          <div className="w-5 my-1.5 border-t border-[var(--border)]" />
          <div className="mt-auto flex flex-col items-center gap-1 w-full pb-2">
            <MascotCompanion compact />
            {([
              { id: 'chat' as const, icon: MessageSquare, title: t('sidebar.nav.chat') },
              { id: 'arena' as const, icon: FlaskConical, title: t('sidebar.nav.arena') },
              { id: 'settings' as const, icon: Settings, title: t('sidebar.nav.settings') },
            ]).map(({ id, icon: ItemIcon, title }) => {
              const active = currentView === id || (id === 'chat' && currentView === 'workspace')
              return (
                <button key={id} type="button" onClick={() => setCurrentView(id)} title={title} aria-label={title}
                  className={`relative p-2 rounded-[6px] transition-all duration-200 hover:scale-110 active:scale-95 motion-reduce:transform-none motion-reduce:transition-none cursor-pointer ${FOCUS_RING} ${active ? 'text-[var(--accent)] bg-[var(--content-bg)] shadow-xs' : 'text-[var(--text-secondary)] hover:bg-[var(--border)]/60 hover:text-[var(--text-primary)]'}`}>
                  {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-[var(--accent)]" />}
                  <ItemIcon size={16} />
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 w-full min-w-0 tab-fade-in">
          <div className="px-2 pb-1.5 pt-2 shrink-0">
            <button type="button" onClick={() => useStore.getState().newChat()} style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              className={`w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium rounded-[6px] border bg-[var(--content-bg)] hover:bg-[var(--bg-primary)] active:scale-[0.98] motion-reduce:transform-none cursor-pointer ${FOCUS_RING}`}>
              <Plus size={14} className="text-[var(--accent)]" /><span className="truncate">{t('chat.new')}</span>
            </button>
          </div>

          <div className="px-2 pb-1.5 shrink-0 space-y-1.5">
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] border bg-[var(--content-bg)] text-xs transition-colors motion-reduce:transition-none input-ring" style={{ borderColor: 'var(--border)' }}>
              <Search size={13} className="text-[var(--text-muted)] shrink-0" aria-hidden="true" />
              <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder={t('sidebar.search')} aria-label={t('sidebar.search')} className="w-full min-w-0 bg-transparent outline-none text-xs text-[var(--text-primary)]" />
              {searchQuery && (
                <>
                  <span className="text-[10px] font-mono tabular-nums shrink-0 px-1.5 py-px rounded-[4px]" style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>{matchedCount}</span>
                  <button type="button" onClick={() => setSearchQuery('')} aria-label={t('common.clear')} className={`p-0.5 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.95] cursor-pointer ${FOCUS_RING}`}>
                    <X size={11} />
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              <div role="group" aria-label={tr('sidebar.view.group_label', 'Grouping mode', '分组方式')} className="inline-flex items-center p-0.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] shrink-0">
                {([{ id: 'time' as const, label: tr('sidebar.view.recent', 'Recent', '最近') }, { id: 'project' as const, label: tr('sidebar.view.project', 'Projects', '项目') }]).map((opt) => {
                  const active = prefs.groupMode === opt.id
                  return (
                    <button key={opt.id} type="button" aria-pressed={active} onClick={() => setPrefs((p) => (p.groupMode === opt.id ? p : { ...p, groupMode: opt.id }))}
                      className={`px-2 py-0.5 text-[11px] rounded-[4px] active:scale-[0.97] motion-reduce:transform-none cursor-pointer ${FOCUS_RING} ${active ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)] font-medium' : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}>
                      {opt.label}
                    </button>
                  )
                })}
              </div>

              {(unreadCount > 0 || prefs.showUnreadOnly) && (
                <button type="button" aria-pressed={prefs.showUnreadOnly} onClick={() => setPrefs((p) => ({ ...p, showUnreadOnly: !p.showUnreadOnly }))}
                  title={tr('sidebar.toggle_unread', 'Show unread conversations only', '仅显示未读会话')}
                  className={`${PILL_BTN} ${prefs.showUnreadOnly ? 'border-[var(--accent)] bg-[var(--content-bg)] text-[var(--accent)] font-medium' : 'border-[var(--border)] bg-transparent text-[var(--text-secondary)] hover:bg-[var(--content-bg)] hover:text-[var(--text-primary)]'}`}>
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} aria-hidden="true" />
                  <span>{tr('sidebar.filter.unread', 'Unread', '未读')}</span>
                  <span className="text-[10px] font-mono tabular-nums opacity-80">({unreadCount})</span>
                </button>
              )}

              {(archivedCount > 0 || prefs.showArchived) && (
                <button type="button" aria-pressed={prefs.showArchived} onClick={() => setPrefs((p) => ({ ...p, showArchived: !p.showArchived }))}
                  title={tr('sidebar.toggle_archived', 'Show archived conversations', '显示已归档会话')}
                  className={`${PILL_BTN} ${prefs.showArchived ? 'border-[var(--accent)] bg-[var(--content-bg)] text-[var(--accent)] font-medium' : 'border-[var(--border)] bg-transparent text-[var(--text-secondary)] hover:bg-[var(--content-bg)] hover:text-[var(--text-primary)]'}`}>
                  <Archive size={11} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('settings.skills.archived')}</span>
                  <span className="text-[10px] font-mono tabular-nums opacity-80">({archivedCount})</span>
                </button>
              )}

              <button type="button" aria-pressed={selectionMode} disabled={visibleSessionIds.length === 0 && !selectionMode}
                onClick={() => (selectionMode ? exitSelectionMode() : setSelectionMode(true))}
                title={tr('sidebar.select_mode', 'Select conversations for bulk actions', '批量管理会话')}
                className={`ms-auto ${PILL_BTN} ${selectionMode ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium' : 'border-[var(--border)] bg-transparent text-[var(--text-secondary)] hover:bg-[var(--content-bg)] hover:text-[var(--text-primary)]'}`}>
                <CheckSquare size={11} className="shrink-0" aria-hidden="true" />
                <span>{selectionMode ? tr('sidebar.select_done', 'Done', '完成') : tr('sidebar.select', 'Select', '多选')}</span>
              </button>
            </div>
          </div>

          <style>{`.sidebar-quiet-scroll{scrollbar-gutter:stable}.sidebar-quiet-scroll::-webkit-scrollbar-thumb{background:transparent}.sidebar-quiet-scroll:hover::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--text-muted) 42%,transparent)}`}</style>
          <div ref={listScrollRef} className="flex-1 overflow-y-auto px-2 pb-1 scroll-bounce sidebar-quiet-scroll" style={{ scrollbarGutter: 'stable' }}>
            {flatRows.length === 0 && ftsState.hits.length === 0 && (
              <div className="text-center py-8 px-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                {searchQuery
                  ? (ftsState.loading ? t('sidebar.searching') : ftsState.failed ? t('sidebar.search_failed') : t('sidebar.no_match'))
                  : (archivedCount > 0 && !prefs.showArchived ? tr('sidebar.all_archived', 'All conversations are archived', '所有会话均已归档') : t('sidebar.no_sessions'))}
              </div>
            )}

            {flatRows.length > 0 && (
              <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
                {rowVirtualizer.getVirtualItems().map((vi) => {
                  const row = flatRows[vi.index]
                  return (
                    <div key={row.key} data-index={vi.index} ref={rowVirtualizer.measureElement} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vi.start}px)` }}>
                      {row.type === 'header' ? (
                        <div className="session-date flex items-center justify-between">
                          <span className="flex items-center gap-1.5 truncate" style={row.kind === 'needs_input' ? { color: 'var(--warning)' } : row.kind === 'running' || row.kind === 'attention' ? { color: 'var(--accent)' } : undefined}>
                            {row.kind === 'needs_input' && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--warning)' }} />}
                            {row.kind === 'running' && <Loader2 size={10} className="shrink-0 animate-spin motion-reduce:animate-none" style={{ color: 'var(--accent)' }} />}
                            {row.kind === 'attention' && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} />}
                            <span className="truncate">{row.label}</span>
                          </span>
                          <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)', opacity: 0.75 }}>{row.count}</span>
                        </div>
                      ) : row.type === 'project_header' ? (
                        <div className="group flex items-center gap-1 px-1.5 pt-2 pb-1">
                          <button type="button" aria-expanded={!row.collapsed}
                            onClick={() => setPrefs((p) => ({ ...p, collapsedProjects: { ...p.collapsedProjects, [row.projectKey]: !row.collapsed } }))}
                            title={row.fullPath || tr('sidebar.group.no_workspace_tip', 'General / No Workspace', '通用 / 无工作区')}
                            className={`flex-1 min-w-0 flex items-center gap-1.5 px-1 py-0.5 rounded-[6px] text-left text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.99] motion-reduce:transform-none cursor-pointer ${FOCUS_RING}`}>
                            {row.collapsed ? <ChevronRight size={12} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" /> : <ChevronDown size={12} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />}
                            {row.isNoWorkspace ? <Inbox size={12} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" /> : row.collapsed ? <Folder size={12} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" /> : <FolderOpen size={12} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />}
                            <span className="truncate">{row.name}</span>
                            <span className="ms-auto text-[10px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">{row.count}</span>
                          </button>
                          <button type="button" disabled={creatingProjectKey === row.projectKey}
                            onClick={(e) => { e.stopPropagation(); void handleCreateInProject(row.projectKey, row.fullPath) }}
                            title={tr('sidebar.new_in_project', 'New chat in {0}', '在 {0} 中新建会话', row.name)}
                            aria-label={tr('sidebar.new_in_project', 'New chat in {0}', '在 {0} 中新建会话', row.name)}
                            className={`p-1 rounded-[4px] shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.94] motion-reduce:transform-none transition-opacity cursor-pointer ${FOCUS_RING}`}>
                            {creatingProjectKey === row.projectKey ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Plus size={12} />}
                          </button>
                        </div>
                      ) : row.type === 'show_more' ? (
                        <div className="px-2 py-0.5">
                          <button type="button"
                            onClick={() => setPrefs((p) => ({ ...p, expandedProjectLimits: { ...p.expandedProjectLimits, [row.projectKey]: !row.expanded } }))}
                            className={`w-full text-left px-2 py-1 rounded-[6px] text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.99] motion-reduce:transform-none cursor-pointer ${FOCUS_RING}`}>
                            {row.expanded ? tr('sidebar.show_less', 'Show less', '收起更多') : tr('sidebar.show_all_sessions', 'Show all {0} sessions', '显示全部 {0} 个会话', row.totalCount)}
                          </button>
                        </div>
                      ) : (() => {
                        const s = row.session
                        const projInfo = (prefs.groupMode === 'time' || !row.projectKey) && s.cwd ? extractProjectKey(s) : null
                        return (
                          <SidebarSessionRow
                            session={s} isActive={currentSessionId === s.id} isNeedsInput={needsInputIds.has(s.id)}
                            isStreaming={streamingIdSet.has(s.id)} isUnread={unreadIds.has(s.id)} sessionStatus={sessionStatusById[s.id] || null}
                            isRenaming={renamingId === s.id} renameValue={renameValue}
                            timeLabel={relativeTime(s.updated_at || s.created_at)} previewText={s.last_message ? previewOf(s.last_message) : ''}
                            workspaceHint={projInfo && !projInfo.isNoWorkspace ? projInfo.name : null}
                            workspaceFullPath={projInfo?.fullPath || null}
                            selectionMode={selectionMode} isSelected={selectedIds.has(s.id)} onToggleSelect={toggleSelectSession}
                            onSelect={() => { setUnreadIds((prev) => clearSessionUnread(prev, s.id)); selectSession(s.id); setCurrentView('chat') }}
                            onStartRename={() => handleStartRename(s)} onRenameChange={setRenameValue}
                            onRenameSubmit={handleRenameSubmit} onRenameCancel={() => setRenamingId(null)}
                            onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, session: s }) }}
                            onTogglePin={async (e) => { e.stopPropagation(); await window.electronAPI?.session?.pin?.(s.id, s.pinned ? 0 : 1); loadSessions() }}
                            onToggleArchive={(e) => { e.stopPropagation(); void handleToggleArchive(s) }}
                            onDelete={async (e) => {
                              e.stopPropagation()
                              const ok = await confirm({ title: t('chat.delete_confirm_title'), description: t('chat.delete_confirm_desc'), confirmText: t('chat.delete'), danger: true })
                              if (ok) deleteSession(s.id)
                            }}
                          />
                        )
                      })()}
                    </div>
                  )
                })}
              </div>
            )}

            {lowerQuery.length >= 2 && ftsState.hits.length > 0 && ftsState.query === searchQuery.trim() && (
              <div className="mt-2 pt-1.5 border-t border-[var(--border)]">
                <div className="session-date flex items-center justify-between">
                  <span>{tr('cmd.group.messages', 'Message History', '消息历史')}</span>
                  <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)', opacity: 0.75 }}>{ftsState.hits.length}</span>
                </div>
                {ftsState.hits.map((hit) => (
                  <button key={`fts-${hit.session_id}-${hit.id}`} type="button"
                    onClick={async () => {
                      const trimmedQuery = searchQuery.trim()
                      useStore.getState().setPendingJumpTarget({ sessionId: hit.session_id, messageId: hit.id, query: trimmedQuery })
                      await selectSession(hit.session_id); setCurrentView('chat')
                      window.dispatchEvent(new CustomEvent('aether:jump-to-message', { detail: { sessionId: hit.session_id, messageId: hit.id, query: trimmedQuery } }))
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--content-bg)] active:scale-[0.99] motion-reduce:transform-none mb-0.5 cursor-pointer ${FOCUS_RING}`}>
                    <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>{hit.session_title || `#${hit.session_id}`}</div>
                    <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>{previewOf(hit.content)}</div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectionMode && (
            <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg-primary)] px-2 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>{tr('sidebar.bulk_selected', '{0} selected', '已选 {0} 项', bulkSummary.total)}</span>
                <button type="button" disabled={bulkBusy || visibleSessionIds.length === 0} onClick={() => setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleSessionIds))}
                  className={`text-[11px] font-medium text-[var(--accent)] hover:underline active:opacity-80 rounded-[4px] px-1 cursor-pointer ${FOCUS_RING}`}>
                  {allVisibleSelected ? t('common.clear') : t('sidebar.filter.all')}
                </button>
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                <button type="button" disabled={bulkBusy || bulkSummary.activeIds.length === 0} onClick={() => void handleBulkArchive(1)} className={`${BULK_BTN} border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-primary)] hover:border-[var(--accent)]`}>
                  <Archive size={11} aria-hidden="true" /><span>{tr('sidebar.archive', 'Archive', '归档')}</span>
                </button>
                {(prefs.showArchived || bulkSummary.archivedIds.length > 0) && (
                  <button type="button" disabled={bulkBusy || bulkSummary.archivedIds.length === 0} onClick={() => void handleBulkArchive(0)} className={`${BULK_BTN} border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-primary)] hover:border-[var(--accent)]`}>
                    <ArchiveRestore size={11} aria-hidden="true" /><span>{tr('sidebar.unarchive', 'Unarchive', '取消归档')}</span>
                  </button>
                )}
                <button type="button" disabled={bulkBusy || bulkSummary.total === 0} onClick={() => void handleBulkDelete()} className={`${BULK_BTN} border-[var(--border)] bg-[var(--bg-secondary)] hover:border-[var(--error)]`} style={{ color: 'var(--error)' }}>
                  <Trash2 size={11} aria-hidden="true" /><span>{t('chat.delete')}</span>
                </button>
                <button type="button" disabled={bulkBusy} onClick={exitSelectionMode} className={`${BULK_BTN} ms-auto border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]`}>
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          )}

          <MascotCompanion />
          <div className="p-1.5 space-y-0.5 shrink-0 border-t border-[var(--border)]">
            <NavItem icon={MessageSquare} label={t('sidebar.nav.chat')} active={currentView === 'chat' || currentView === 'workspace'} onClick={() => setCurrentView('chat')} />
            <NavItem icon={FlaskConical} label={t('sidebar.nav.arena')} active={currentView === 'arena'} onClick={() => setCurrentView('arena')} />
            <NavItem icon={Settings} label={t('sidebar.nav.settings')} active={currentView === 'settings'} onClick={() => setCurrentView('settings')} />
          </div>
        </div>
      )}

      {sidebarOpen && (
        <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={tr('sidebar.resize', 'Resize sidebar', '调整侧边栏宽度')}
          aria-valuemin={SIDEBAR_MIN_WIDTH} aria-valuemax={SIDEBAR_MAX_WIDTH} aria-valuenow={prefs.width}
          title={tr('sidebar.resize_hint', 'Drag to resize (double-click to reset)', '拖拽调整宽度（双击重置）')}
          onPointerDown={handleResizePointerDown} onDoubleClick={() => setPrefs((p) => ({ ...p, width: SIDEBAR_DEFAULT_WIDTH }))} onKeyDown={handleResizeKeyDown}
          className="absolute top-0 right-0 bottom-0 w-1 z-20 cursor-col-resize hover:bg-[var(--accent)]/60 focus-visible:outline-none focus-visible:bg-[var(--accent)] transition-colors motion-reduce:transition-none"
          style={{ backgroundColor: resizing ? 'var(--accent)' : undefined }} />
      )}

      {ctxMenu && menuCoords && typeof document !== 'undefined' && createPortal(
        <div role="menu" className="fixed z-50 rounded-lg border py-1 min-w-[184px] animate-spring-up motion-reduce:animate-none"
          style={{ left: menuCoords.left, top: menuCoords.top, backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }} onClick={(e) => e.stopPropagation()}>
          <button type="button" role="menuitem" onClick={() => { const s = ctxMenu.session; setCtxMenu(null); handleStartRename(s) }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>{t('sidebar.rename')}</button>
          <button type="button" role="menuitem" onClick={() => { const s = ctxMenu.session; setCtxMenu(null); window.electronAPI?.session?.pin?.(s.id, s.pinned ? 0 : 1); loadSessions() }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            <Pin size={11} /> {ctxMenu.session.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const sid = ctxMenu.session.id; const wasUnread = unreadIds.has(sid) || sessionStatusById[sid] === 'unread'; setCtxMenu(null)
            if (wasUnread) { setUnreadIds((p) => clearSessionUnread(p, sid)); useStore.getState().clearSessionStatus?.(sid) } else { setUnreadIds((p) => markSessionUnread(p, sid)) }
          }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            {unreadIds.has(ctxMenu.session.id) || sessionStatusById[ctxMenu.session.id] === 'unread' ? <><MailOpen size={11} /> {tr('sidebar.mark_read', 'Mark as read', '标为已读')}</> : <><Mail size={11} /> {tr('sidebar.mark_unread', 'Mark as unread', '标为未读')}</>}
          </button>
          <button type="button" role="menuitem" onClick={async () => {
            const sid = String(ctxMenu.session.id); setCtxMenu(null)
            try { await window.electronAPI?.system?.clipboardWrite?.(sid); toast(tr('sidebar.id_copied', 'Copied session ID: {0}', '已复制会话 ID: {0}', sid), { type: 'success' }) } catch {}
          }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            <Copy size={11} /> {tr('sidebar.copy_session_id', 'Copy Session ID', '复制会话 ID')}
          </button>
          <button type="button" role="menuitem" onClick={() => { const s = ctxMenu.session; setCtxMenu(null); void handleToggleArchive(s) }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            {ctxMenu.session.archived ? <ArchiveRestore size={11} /> : <Archive size={11} />}
            {ctxMenu.session.archived ? tr('sidebar.unarchive', 'Unarchive', '取消归档') : tr('sidebar.archive', 'Archive', '归档')}
          </button>
          <div className="my-0.5" style={{ borderTop: '1px solid var(--border)' }} />
          <button type="button" role="menuitem" onClick={() => { const s = ctxMenu.session; setCtxMenu(null); void exportSession(s, false) }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            <Download size={11} /> {t('sidebar.export_conversation')}
          </button>
          <button type="button" role="menuitem" onClick={() => { const s = ctxMenu.session; setCtxMenu(null); void exportSession(s, true) }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            <FileText size={11} /> {t('sidebar.export_markdown')}
          </button>
          <button type="button" role="menuitem" onClick={async () => {
            const sid = ctxMenu.session.id; setCtxMenu(null)
            const cmd = `aether tui --session ${sid}`
            try { await window.electronAPI?.system?.clipboardWrite?.(cmd); await window.electronAPI?.system?.notify?.({ title: tr('session.tui_copied', 'Terminal command copied', '已复制终端命令'), body: cmd }) } catch {}
          }} className={CTX_ITEM} style={{ color: 'var(--text-primary)' }}>
            <TerminalSquare size={11} /> {tr('session.continue_in_tui', 'Continue in Terminal (Copy)', '在终端继续 (复制命令)')}
          </button>
          <div className="my-0.5" style={{ borderTop: '1px solid var(--border)' }} />
          <button type="button" role="menuitem" onClick={async () => {
            const sid = ctxMenu.session.id; setCtxMenu(null)
            const ok = await confirm({ title: t('chat.delete_confirm_title'), description: t('chat.delete_confirm_desc'), confirmText: t('chat.delete'), danger: true })
            if (ok) deleteSession(sid)
          }} className={CTX_ITEM} style={{ color: 'var(--error)' }}>
            <Trash2 size={11} /> {t('chat.delete')}
          </button>
        </div>,
        document.body
      )}
    </aside>
  )
}

function NavItem({ icon: Icon, label, active, onClick, badge }: { icon: any; label: string; active: boolean; onClick: () => void; badge?: number }) {
  return (
    <button type="button" onClick={onClick}
      className={`group relative w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs font-medium rounded-[6px] transition-all duration-200 motion-reduce:transform-none motion-reduce:transition-none press-scale active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
        active ? 'bg-[var(--content-bg)] text-[var(--text-primary)] shadow-xs font-semibold' : 'text-[var(--text-secondary)] hover:bg-[var(--border)]/40 hover:text-[var(--text-primary)] hover:translate-x-0.5'
      }`}>
      <span className={`absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-[var(--accent)] transition-all duration-200 motion-reduce:transform-none motion-reduce:transition-none ${active ? 'opacity-100 scale-y-100' : 'opacity-0 scale-y-50'}`} />
      <Icon size={15} className={`transition-all duration-200 motion-reduce:transform-none motion-reduce:transition-none group-hover:scale-110 ${active ? 'text-[var(--accent)] scale-105' : 'text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'}`} />
      <span className="truncate">{label}</span>
      {badge ? <span className="ms-auto flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded-[4px] tabular-nums bg-[var(--accent)] text-[var(--accent-fg)]"><Loader2 size={8} className="animate-spin motion-reduce:animate-none" />{badge}</span> : null}
    </button>
  )
}
