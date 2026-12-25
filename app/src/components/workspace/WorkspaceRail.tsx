// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/WorkspaceRail.tsx
//
// Dockable, collapsible, drag-resizable right Workspace Rail hosting Changes,
// Agents, Files, and Preview tabs with Hermes-style Hide vs Close preservation.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Bot, Eye, FileDiff, FolderTree, Maximize2, Minimize2, PanelRightClose, Terminal, X,
} from 'lucide-react'
import { t } from '@/utils/i18n'
import FileWorkspacePane from './FileWorkspacePane'
import PreviewPane from './PreviewPane'
import {
  clampRailWidth, RAIL_DEFAULT_WIDTH, RAIL_MAX_WIDTH, RAIL_MIN_WIDTH,
  RAIL_WIDE_WIDTH, type PreviewTarget, type WorkspaceTab,
} from './workspaceState'

export interface WorkspaceRailProps {
  open: boolean
  activeTab: WorkspaceTab
  width: number
  wideMode?: boolean
  onTabChange: (tab: WorkspaceTab) => void
  onWidthChange: (width: number) => void
  onToggleWideMode?: () => void
  /** Hides the rail via CSS while preserving mounted pane state (Hermes hide pattern). */
  onHide: () => void
  /** Explicitly closes the rail and unmounts preserved panes / clears active preview. */
  onClose?: () => void
  changesCount?: number
  runningAgentsCount?: number
  hasActivePreview?: boolean
  previewTarget?: PreviewTarget | null
  onPreviewTargetChange?: (target: PreviewTarget | null) => void
  onOpenPreview?: (target: PreviewTarget) => void
  sessionId?: number | null
  rootPath?: string | null
  previewFilePath?: string | null
  changesNode?: ReactNode
  agentsNode?: ReactNode
  filesNode?: ReactNode
  previewNode?: ReactNode
  terminalNode?: ReactNode
  className?: string
}

function tr(key: string, fallback: string): string {
  const resolved = t(key)
  return resolved !== key ? resolved : fallback
}

const TAB_ORDER: WorkspaceTab[] = ['changes', 'agents', 'files', 'preview', 'terminal']

const HEADER_BTN =
  'h-6 w-6 inline-flex items-center justify-center rounded-[6px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

export default function WorkspaceRail({
  open, activeTab, width, wideMode, onTabChange, onWidthChange, onToggleWideMode,
  onHide, onClose, changesCount = 0, runningAgentsCount = 0, hasActivePreview = false,
  previewTarget, onPreviewTargetChange, onOpenPreview, sessionId, rootPath,
  previewFilePath, changesNode, agentsNode, filesNode, previewNode, terminalNode, className = '',
}: WorkspaceRailProps) {
  const [internalPreview, setInternalPreview] = useState<PreviewTarget | null>(null)
  const [mountedTabs, setMountedTabs] = useState<Record<WorkspaceTab, boolean>>(() => ({
    changes: open && activeTab === 'changes',
    agents: open && activeTab === 'agents',
    files: open && activeTab === 'files',
    preview: open && activeTab === 'preview',
    terminal: open && activeTab === 'terminal',
  }))
  const [everOpened, setEverOpened] = useState(open)
  const [closedExplicitly, setClosedExplicitly] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  const clampedWidth = clampRailWidth(width)
  const isWide = wideMode !== undefined ? wideMode : clampedWidth >= 560
  const effectivePreview = previewTarget !== undefined ? previewTarget : internalPreview
  const previewAlive = Boolean(hasActivePreview || effectivePreview)

  useEffect(() => () => { dragCleanupRef.current?.() }, [])

  useEffect(() => {
    if (!open) return
    setEverOpened(true)
    setClosedExplicitly(false)
    setMountedTabs((prev) => (prev[activeTab] ? prev : { ...prev, [activeTab]: true }))
  }, [open, activeTab])

  const handlePreviewTargetChange = useCallback((next: PreviewTarget | null) => {
    if (previewTarget === undefined) setInternalPreview(next)
    onPreviewTargetChange?.(next)
  }, [previewTarget, onPreviewTargetChange])

  const handleOpenPreview = useCallback((target: PreviewTarget) => {
    if (previewTarget === undefined) setInternalPreview(target)
    if (onOpenPreview) onOpenPreview(target)
    else { onPreviewTargetChange?.(target); onTabChange('preview') }
  }, [previewTarget, onOpenPreview, onPreviewTargetChange, onTabChange])

  useEffect(() => {
    const onGlobalPreview = (e: Event) => {
      const detail = (e as CustomEvent<PreviewTarget>).detail
      if (detail && typeof detail === 'object' && detail.kind && detail.title) handleOpenPreview(detail)
    }
    window.addEventListener('aether:open-preview', onGlobalPreview)
    return () => window.removeEventListener('aether:open-preview', onGlobalPreview)
  }, [handleOpenPreview])

  const handleResizePointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    dragCleanupRef.current?.()
    dragStateRef.current = { startX: e.clientX, startWidth: clampedWidth }
    setDragging(true)
    const onMove = (ev: PointerEvent) => {
      const st = dragStateRef.current
      if (st) onWidthChange(clampRailWidth(st.startWidth + (st.startX - ev.clientX)))
    }
    const stopDrag = (updateState: boolean) => {
      dragStateRef.current = null
      if (updateState) setDragging(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      if (dragCleanupRef.current === unmountCleanup) dragCleanupRef.current = null
    }
    const onEnd = () => stopDrag(true)
    const unmountCleanup = () => stopDrag(false)
    dragCleanupRef.current = unmountCleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }, [clampedWidth, onWidthChange])

  const handleResizeKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); onWidthChange(clampRailWidth(clampedWidth + 24)) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); onWidthChange(clampRailWidth(clampedWidth - 24)) }
    else if (e.key === 'Home') { e.preventDefault(); onWidthChange(RAIL_DEFAULT_WIDTH) }
  }, [clampedWidth, onWidthChange])

  const handleToggleWide = useCallback(() => {
    if (onToggleWideMode) onToggleWideMode()
    else onWidthChange(isWide ? RAIL_DEFAULT_WIDTH : RAIL_WIDE_WIDTH)
  }, [onToggleWideMode, onWidthChange, isWide])

  const handleExplicitClose = useCallback(() => {
    setClosedExplicitly(true)
    setMountedTabs({ changes: false, agents: false, files: false, preview: false, terminal: false })
    if (previewTarget === undefined) setInternalPreview(null)
    if (onClose) onClose()
    else { onPreviewTargetChange?.(null); onHide() }
  }, [previewTarget, onClose, onPreviewTargetChange, onHide])

  const handleTabKeyDown = useCallback((e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); onTabChange(TAB_ORDER[(idx + 1) % TAB_ORDER.length]) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); onTabChange(TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length]) }
  }, [onTabChange])

  // Hermes hide-vs-close lifecycle: preserve mounted panes via CSS `hidden`
  // when hidden; unmount before first open or after explicit close.
  const isTabMounted = (tab: WorkspaceTab) => mountedTabs[tab] || (open && activeTab === tab)
  const hasMountedPane = Object.values(mountedTabs).some(Boolean)
  if (!open && !(everOpened && !closedExplicitly && (previewAlive || hasMountedPane))) return null

  const tabs: Array<{ id: WorkspaceTab; label: string; icon: ReactNode; badge?: ReactNode }> = [
    {
      id: 'changes',
      label: tr('workspace.tab.changes', 'Changes'),
      icon: <FileDiff size={13} className="shrink-0" />,
      badge:
        changesCount > 0 ? (
          <span className="px-1 min-w-[16px] h-4 inline-flex items-center justify-center rounded-[4px] bg-[var(--bg-secondary)] border border-[var(--border)] text-[10px] font-mono tabular-nums text-[var(--text-secondary)]">
            {changesCount}
          </span>
        ) : undefined,
    },
    {
      id: 'agents',
      label: tr('workspace.tab.agents', 'Agents'),
      icon: <Bot size={13} className="shrink-0" />,
      badge:
        runningAgentsCount > 0 ? (
          <span className="inline-flex items-center gap-1 px-1 h-4 rounded-[4px] bg-[var(--bg-secondary)] border border-[var(--border)] text-[10px] font-mono tabular-nums text-[var(--text-primary)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)] animate-pulse motion-reduce:animate-none" />
            {runningAgentsCount}
          </span>
        ) : undefined,
    },
    {
      id: 'files',
      label: tr('workspace.tab.files', 'Files'),
      icon: <FolderTree size={13} className="shrink-0" />,
    },
    {
      id: 'preview',
      label: tr('workspace.tab.preview', 'Preview'),
      icon: <Eye size={13} className="shrink-0" />,
      badge: previewAlive ? (
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" aria-hidden="true" />
      ) : undefined,
    },
    {
      id: 'terminal',
      label: tr('workspace.tab.terminal', 'Terminal'),
      icon: <Terminal size={13} className="shrink-0" />,
    },
  ]

  const renderPlaceholder = (title: string, desc: string) => (
    <div className="flex-1 h-full flex flex-col items-center justify-center p-6 text-center gap-1.5 bg-[var(--bg-primary)]">
      <p className="text-xs font-medium text-[var(--text-secondary)]">{title}</p>
      <p className="text-[11px] text-[var(--text-muted)] max-w-[240px]">{desc}</p>
    </div>
  )

  return (
    <aside
      aria-label={tr('workspace.rail.label', 'Workspace panel')}
      aria-hidden={!open}
      className={`${open ? 'relative flex shrink-0 h-full min-h-0' : 'hidden'} border-l border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-primary)] ${
        dragging ? 'transition-none' : 'transition-[width] duration-150 motion-reduce:transition-none'
      } ${className}`}
      style={{ width: clampedWidth }}
    >
      {/* 4px left drag-resize handle (double-click resets to 440px) */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={tr('workspace.rail.resize', 'Resize workspace panel')}
        aria-valuemin={RAIL_MIN_WIDTH}
        aria-valuemax={RAIL_MAX_WIDTH}
        aria-valuenow={clampedWidth}
        title={tr('workspace.rail.resize_hint', 'Drag to resize (double-click to reset to 440px)')}
        onPointerDown={handleResizePointerDown}
        onDoubleClick={() => onWidthChange(RAIL_DEFAULT_WIDTH)}
        onKeyDown={handleResizeKeyDown}
        className="w-1 shrink-0 cursor-col-resize hover:bg-[var(--accent)] focus-visible:outline-none focus-visible:bg-[var(--accent)] transition-colors motion-reduce:transition-none"
        style={{
          backgroundColor: dragging ? 'var(--accent)' : 'transparent',
        }}
      />

      {/* Rail content column */}
      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Top tab bar + width/hide/close controls */}
        <div className="flex items-center justify-between gap-1 px-2 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] shrink-0">
          <div role="tablist" aria-label={tr('workspace.rail.tabs', 'Workspace views')} className="flex items-center gap-0.5 min-w-0 overflow-x-auto">
            {tabs.map((tab, idx) => {
              const selected = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => onTabChange(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`h-7 px-2 inline-flex items-center gap-1.5 rounded-[6px] text-[11.5px] font-medium border transition-colors motion-reduce:transition-none active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer select-none shrink-0 ${
                    selected
                      ? 'bg-[var(--bg-primary)] text-[var(--text-primary)] border-[var(--border)]'
                      : 'bg-transparent text-[var(--text-secondary)] border-transparent hover:bg-[var(--bg-primary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span style={{ color: selected ? 'var(--accent)' : 'currentColor' }}>{tab.icon}</span>
                  <span>{tab.label}</span>
                  {tab.badge}
                </button>
              )
            })}
          </div>

          <div className="flex items-center gap-0.5 shrink-0 pl-1 border-l border-[var(--border)]">
            <button
              type="button"
              onClick={handleToggleWide}
              className={HEADER_BTN}
              aria-pressed={isWide}
              title={isWide ? tr('workspace.rail.compact', 'Compact width (440px)') : tr('workspace.rail.expand', 'Wide width (640px)')}
              aria-label={isWide ? tr('workspace.rail.compact', 'Compact width (440px)') : tr('workspace.rail.expand', 'Wide width (640px)')}
            >
              {isWide ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>
            <button
              type="button"
              onClick={onHide}
              className={HEADER_BTN}
              title={tr('workspace.rail.hide', 'Hide panel (keep state)')}
              aria-label={tr('workspace.rail.hide', 'Hide panel (keep state)')}
            >
              <PanelRightClose size={13} />
            </button>
            <button
              type="button"
              onClick={handleExplicitClose}
              className={HEADER_BTN}
              title={tr('workspace.rail.close', 'Close panel')}
              aria-label={tr('workspace.rail.close', 'Close panel')}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        {/* Mounted tab panes (kept alive via CSS hidden; pointer-events disabled during drag so iframes never steal mousemove) */}
        <div className={`flex-1 min-h-0 relative overflow-hidden ${dragging ? 'pointer-events-none select-none' : ''}`}>
          {isTabMounted('changes') && (
            <div role="tabpanel" hidden={activeTab !== 'changes'} className={activeTab === 'changes' ? 'h-full flex flex-col min-h-0' : 'hidden'}>
              {changesNode ?? renderPlaceholder(tr('workspace.tab.changes', 'Changes'), tr('workspace.changes.empty', 'Modified files and diffs for this session will appear here.'))}
            </div>
          )}
          {isTabMounted('agents') && (
            <div role="tabpanel" hidden={activeTab !== 'agents'} className={activeTab === 'agents' ? 'h-full flex flex-col min-h-0' : 'hidden'}>
              {agentsNode ?? renderPlaceholder(tr('workspace.tab.agents', 'Agents'), tr('workspace.agents.empty', 'Active subagents and background tasks will appear here.'))}
            </div>
          )}
          {isTabMounted('files') && (
            <div role="tabpanel" hidden={activeTab !== 'files'} className={activeTab === 'files' ? 'h-full flex flex-col min-h-0' : 'hidden'}>
              {filesNode ?? (
                <FileWorkspacePane
                  sessionId={sessionId}
                  rootPath={rootPath}
                  previewFilePath={previewFilePath}
                  onPreviewFile={handleOpenPreview}
                />
              )}
            </div>
          )}
          {isTabMounted('preview') && (
            <div role="tabpanel" hidden={activeTab !== 'preview'} className={activeTab === 'preview' ? 'h-full flex flex-col min-h-0' : 'hidden'}>
              {previewNode ?? (
                <PreviewPane
                  target={effectivePreview}
                  sessionId={sessionId}
                  onTargetChange={handlePreviewTargetChange}
                />
              )}
            </div>
          )}
          {isTabMounted('terminal') && (
            <div role="tabpanel" hidden={activeTab !== 'terminal'} className={activeTab === 'terminal' ? 'h-full flex flex-col min-h-0' : 'hidden'}>
              {terminalNode ?? renderPlaceholder(tr('workspace.tab.terminal', 'Terminal'), tr('workspace.terminal.empty', 'Shell ready. Open the terminal pane to run commands in this workspace.'))}
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
