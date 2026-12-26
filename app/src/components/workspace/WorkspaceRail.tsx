// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/WorkspaceRail.tsx
//
// Dockable, collapsible, drag-resizable right Workspace Rail featuring a
// persistent 38px Activity Rail (Overview, Changes, Agents, Files, Preview,
// Terminal) so every workbench tool stays 1 click away even when collapsed,
// with Hermes-style Hide vs Close preservation.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Bot, Eye, FileDiff, FolderTree, LayoutDashboard, Maximize2, Minimize2,
  PanelRightClose, Terminal, X,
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
  /** Hides the rail content via CSS while preserving mounted pane state (Hermes hide pattern). */
  onHide: () => void
  /** Explicitly closes the rail and unmounts preserved panes / clears active preview. */
  onClose?: () => void
  /** Increment to trigger an explicit close (including clearing mountedTabs) from outside the rail. */
  closeSignal?: number
  changesCount?: number
  runningAgentsCount?: number
  artifactsCount?: number
  hasActivePreview?: boolean
  previewTarget?: PreviewTarget | null
  onPreviewTargetChange?: (target: PreviewTarget | null) => void
  onOpenPreview?: (target: PreviewTarget) => void
  sessionId?: number | null
  rootPath?: string | null
  previewFilePath?: string | null
  overviewNode?: ReactNode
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

const TAB_ORDER: WorkspaceTab[] = ['overview', 'changes', 'agents', 'files', 'preview', 'terminal']

const HEADER_BTN =
  'h-6 w-6 inline-flex items-center justify-center rounded-[6px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.96] motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-[background-color,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none cursor-pointer shrink-0'

export default function WorkspaceRail({
  open, activeTab, width, wideMode, onTabChange, onWidthChange, onToggleWideMode,
  onHide, onClose, closeSignal, changesCount = 0, runningAgentsCount = 0, artifactsCount = 0,
  hasActivePreview = false, previewTarget, onPreviewTargetChange, onOpenPreview,
  sessionId, rootPath, previewFilePath, overviewNode, changesNode, agentsNode,
  filesNode, previewNode, terminalNode, className = '',
}: WorkspaceRailProps) {
  const [internalPreview, setInternalPreview] = useState<PreviewTarget | null>(null)
  const [mountedTabs, setMountedTabs] = useState<Record<WorkspaceTab, boolean>>(() => ({
    overview: open && activeTab === 'overview',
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
  const tabBtnRefs = useRef<Array<HTMLButtonElement | null>>([])
  const lastCloseSignalRef = useRef<number>(closeSignal ?? 0)

  const clampedWidth = clampRailWidth(width)
  const isWide = wideMode !== undefined ? wideMode : clampedWidth >= 560
  const effectivePreview = previewTarget !== undefined ? previewTarget : internalPreview
  const previewAlive = Boolean(hasActivePreview || effectivePreview || artifactsCount > 0)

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

  const getRenderedWidth = useCallback(() => {
    const maxVisible = typeof window !== 'undefined'
      ? Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, window.innerWidth - 320))
      : RAIL_MAX_WIDTH
    return Math.min(clampedWidth, maxVisible)
  }, [clampedWidth])

  const handleResizePointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    dragCleanupRef.current?.()
    dragStateRef.current = { startX: e.clientX, startWidth: getRenderedWidth() }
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
  }, [getRenderedWidth, onWidthChange])

  const handleResizeKeyDown = useCallback((e: React.KeyboardEvent) => {
    const current = getRenderedWidth()
    if (e.key === 'ArrowLeft') { e.preventDefault(); onWidthChange(clampRailWidth(current + 24)) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); onWidthChange(clampRailWidth(current - 24)) }
    else if (e.key === 'Home') { e.preventDefault(); onWidthChange(RAIL_DEFAULT_WIDTH) }
  }, [getRenderedWidth, onWidthChange])

  const handleToggleWide = useCallback(() => {
    if (onToggleWideMode) onToggleWideMode()
    else onWidthChange(isWide ? RAIL_DEFAULT_WIDTH : RAIL_WIDE_WIDTH)
  }, [onToggleWideMode, onWidthChange, isWide])

  const handleExplicitClose = useCallback(() => {
    setClosedExplicitly(true)
    setMountedTabs({ overview: false, changes: false, agents: false, files: false, preview: false, terminal: false })
    if (previewTarget === undefined) setInternalPreview(null)
    if (onClose) onClose()
    else { onPreviewTargetChange?.(null); onHide() }
  }, [previewTarget, onClose, onPreviewTargetChange, onHide])

  useEffect(() => {
    if (closeSignal !== undefined && closeSignal !== lastCloseSignalRef.current) {
      lastCloseSignalRef.current = closeSignal
      handleExplicitClose()
    }
  }, [closeSignal, handleExplicitClose])

  const handleActivityClick = useCallback((tab: WorkspaceTab) => {
    if (open && activeTab === tab) onHide()
    else onTabChange(tab)
  }, [open, activeTab, onHide, onTabChange])

  const handleTabKeyDown = useCallback((e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = (idx + 1) % TAB_ORDER.length
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length
    if (nextIdx === null) return
    e.preventDefault()
    onTabChange(TAB_ORDER[nextIdx])
    tabBtnRefs.current[nextIdx]?.focus()
  }, [onTabChange])

  const isTabMounted = (tab: WorkspaceTab) => mountedTabs[tab] || (open && activeTab === tab)
  const hasMountedPane = Object.values(mountedTabs).some(Boolean)
  const keepPanesAlive = open || (everOpened && !closedExplicitly && (hasActivePreview || Boolean(effectivePreview) || hasMountedPane))

  const tabs: Array<{ id: WorkspaceTab; label: string; icon: ReactNode; dotColor?: string; count?: number }> = [
    {
      id: 'overview',
      label: tr('workspace.overview.title', 'Overview'),
      icon: <LayoutDashboard size={15} className="shrink-0" />,
    },
    {
      id: 'changes',
      label: tr('workspace.tab.changes', 'Changes'),
      icon: <FileDiff size={15} className="shrink-0" />,
      count: changesCount > 0 ? changesCount : undefined,
    },
    {
      id: 'agents',
      label: tr('workspace.tab.agents', 'Agents'),
      icon: <Bot size={15} className="shrink-0" />,
      dotColor: runningAgentsCount > 0 ? 'var(--success)' : undefined,
      count: runningAgentsCount > 0 ? runningAgentsCount : undefined,
    },
    {
      id: 'files',
      label: tr('workspace.tab.files', 'Files'),
      icon: <FolderTree size={15} className="shrink-0" />,
    },
    {
      id: 'preview',
      label: tr('workspace.tab.preview', 'Preview'),
      icon: <Eye size={15} className="shrink-0" />,
      dotColor: previewAlive ? 'var(--accent)' : undefined,
    },
    {
      id: 'terminal',
      label: tr('workspace.tab.terminal', 'Terminal'),
      icon: <Terminal size={15} className="shrink-0" />,
    },
  ]

  const activeMeta = tabs.find((item) => item.id === activeTab) || tabs[0]

  const renderPlaceholder = (title: string, desc: string) => (
    <div className="flex-1 h-full flex flex-col items-center justify-center p-6 text-center gap-1.5 bg-[var(--bg-primary)]">
      <p className="text-xs font-medium text-[var(--text-secondary)]">{title}</p>
      <p className="text-[11px] text-[var(--text-muted)] max-w-[240px]">{desc}</p>
    </div>
  )

  return (
    <div className={`relative flex shrink-0 h-full min-h-0 max-w-full ${className}`}>
      {keepPanesAlive && (
        <aside
          aria-label={tr('workspace.rail.label', 'Workspace panel')}
          aria-hidden={!open}
          className={`${open ? 'relative flex shrink min-w-0 h-full min-h-0' : 'hidden'} border-l border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-primary)] ${
            dragging ? 'transition-none' : 'transition-[width] duration-[var(--dur-panel)] ease-[var(--ease-drawer)] motion-reduce:transition-none'
          }`}
          style={{ width: clampedWidth, maxWidth: 'calc(100vw - 320px)' }}
        >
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
            style={{ backgroundColor: dragging ? 'var(--accent)' : 'transparent' }}
          />

          <div className="@container/rail flex-1 min-w-0 flex flex-col h-full overflow-hidden">
            {activeTab !== 'overview' && (
              <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border)] bg-[var(--elevated-bg,var(--bg-secondary))] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span style={{ color: 'var(--accent)' }}>{activeMeta.icon}</span>
                  <span
                    className="text-[12.5px] font-semibold tracking-tight truncate"
                    style={{ fontFamily: 'var(--heading-font, var(--font-sans))' }}
                  >
                    {activeMeta.label}
                  </span>
                  {activeMeta.count !== undefined && (
                    <span className="px-1.5 min-w-[18px] h-4 inline-flex items-center justify-center rounded-[4px] bg-[var(--bg-secondary)] border border-[var(--border)] text-[10px] font-mono tabular-nums text-[var(--text-secondary)]">
                      {activeMeta.count}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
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
            )}

            <div className={`flex-1 min-h-0 relative overflow-hidden ${dragging ? 'pointer-events-none select-none' : ''}`}>
              {isTabMounted('overview') && (
                <div role="tabpanel" hidden={activeTab !== 'overview'} className={activeTab === 'overview' ? 'h-full flex flex-col min-h-0' : 'hidden'}>
                  {overviewNode ?? renderPlaceholder(tr('workspace.overview.title', 'Overview'), tr('workspace.overview.empty', 'Workspace summary, pull requests, subagents, and artifacts appear here.'))}
                </div>
              )}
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
      )}

      {/* Persistent 38px right Activity Rail — always visible even when panel is collapsed */}
      <nav
        role="tablist"
        aria-orientation="vertical"
        aria-label={tr('workspace.rail.tabs', 'Workspace views')}
        className="w-[38px] shrink-0 h-full flex flex-col items-center py-2 gap-1 border-l border-[var(--border)] bg-[var(--elevated-bg,var(--bg-secondary))]"
      >
        {tabs.map((tab, idx) => {
          const selected = open && activeTab === tab.id
          const a11yLabel = tab.count !== undefined ? `${tab.label} (${tab.count})` : tab.label
          return (
            <button
              key={tab.id}
              ref={(el) => { tabBtnRefs.current[idx] = el }}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-label={a11yLabel}
              title={a11yLabel}
              tabIndex={selected || (!open && idx === 0) ? 0 : -1}
              onClick={() => handleActivityClick(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`relative w-7 h-7 inline-flex items-center justify-center rounded-[6px] border cursor-pointer transition-[background-color,border-color,color,transform,opacity] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none active:scale-[0.94] active:opacity-80 motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                selected
                  ? 'bg-[var(--bg-primary)] border-[var(--accent)] text-[var(--accent)]'
                  : 'bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {selected && (
                <span
                  aria-hidden="true"
                  className="absolute -left-[5px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-[var(--accent)]"
                />
              )}
              {tab.icon}
              {tab.count !== undefined ? (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 inline-flex items-center justify-center rounded-full text-[9px] font-mono font-semibold tabular-nums"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  {tab.count > 99 ? '99' : tab.count}
                </span>
              ) : tab.dotColor ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: tab.dotColor }}
                />
              ) : null}
            </button>
          )
        })}

        {open && (
          <div className="mt-auto pt-2 border-t border-[var(--border)] flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={onHide}
              title={tr('workspace.rail.hide', 'Hide panel (keep state)')}
              aria-label={tr('workspace.rail.hide', 'Hide panel (keep state)')}
              className={HEADER_BTN}
            >
              <PanelRightClose size={13} />
            </button>
            <button
              type="button"
              onClick={handleExplicitClose}
              title={tr('workspace.rail.close', 'Close panel')}
              aria-label={tr('workspace.rail.close', 'Close panel')}
              className={HEADER_BTN}
            >
              <X size={13} />
            </button>
          </div>
        )}
      </nav>
    </div>
  )
}
