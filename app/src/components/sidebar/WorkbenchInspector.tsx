import { useCallback, useEffect, useRef, useState } from 'react'
import { FileDiff, FolderTree, History, X } from 'lucide-react'
import { useStore } from '@/store'
import type { InspectorTab } from '@/store/types'
import { t } from '@/utils/i18n'
import FileTree from './FileTree'
import SessionReviewDrawer, { type SessionReviewSummary } from '@/components/chat/SessionReviewDrawer'
import AgentRunTimeline from '@/components/chat/AgentRunTimeline'

interface WorkbenchInspectorProps {
  sessionId: number | null
  activeCwd: string | null
  reviewSummary: SessionReviewSummary
}

const DEFAULT_INSPECTOR_WIDTH = 340

export default function WorkbenchInspector({
  sessionId,
  activeCwd,
  reviewSummary,
}: WorkbenchInspectorProps) {
  const inspectorOpen = useStore((s) => s.inspectorOpen)
  const inspectorTab = useStore((s) => s.inspectorTab)
  const inspectorWidth = useStore((s) => s.inspectorWidth)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const setInspectorOpen = useStore((s) => s.setInspectorOpen)
  const setInspectorTab = useStore((s) => s.setInspectorTab)
  const setInspectorWidth = useStore((s) => s.setInspectorWidth)
  const openInspector = useStore((s) => s.openInspector)

  const [browseOverride, setBrowseOverride] = useState<string | null>(null)
  const [resizing, setResizing] = useState(false)
  const resizeCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    setBrowseOverride(null)
  }, [sessionId, activeCwd])

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.()
    }
  }, [])

  // Keep global browse-dir and timeline toggle events active even when docked panel is collapsed.
  useEffect(() => {
    const onBrowseDir = (e: Event) => {
      const dir = (e as CustomEvent<string>).detail
      if (dir) {
        setBrowseOverride(dir)
        openInspector('files')
      }
    }
    const onToggleTimeline = () => {
      const state = useStore.getState()
      if (state.inspectorOpen && state.inspectorTab === 'timeline') {
        state.setInspectorOpen(false)
      } else {
        state.openInspector('timeline')
      }
    }
    window.addEventListener('aether:browse-dir', onBrowseDir)
    window.addEventListener('aether:toggle-run-timeline', onToggleTimeline)
    return () => {
      window.removeEventListener('aether:browse-dir', onBrowseDir)
      window.removeEventListener('aether:toggle-run-timeline', onToggleTimeline)
    }
  }, [openInspector])

  const startResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = inspectorWidth
    setResizing(true)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (ev: PointerEvent) => {
      // Dragging left edge leftwards increases inspector width; preserve >= 360px for chat.
      const st = useStore.getState()
      const leftReserve = st.sidebarOpen ? st.sidebarWidth : 44
      const maxForChat = typeof window !== 'undefined'
        ? Math.max(220, window.innerWidth - leftReserve - 360)
        : 540
      setInspectorWidth(Math.min(startW + (startX - ev.clientX), maxForChat))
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
  }, [inspectorWidth, setInspectorWidth])

  if (!inspectorOpen) return null

  const tabs: Array<{ id: InspectorTab; label: string; icon: typeof FolderTree; badge?: number }> = [
    { id: 'files', label: t('inspector.tab.files', '文件'), icon: FolderTree },
    {
      id: 'changes',
      label: t('inspector.tab.changes', '变更'),
      icon: FileDiff,
      badge: reviewSummary.fileCount > 0 ? reviewSummary.fileCount : undefined,
    },
    { id: 'timeline', label: t('inspector.tab.timeline', '时间线'), icon: History },
  ]

  return (
    <aside
      aria-label={t('inspector.title', '工作台面板')}
      className={`relative h-full flex flex-col shrink-0 min-h-0 border-l ${resizing ? 'transition-none' : 'transition-[width] duration-150'}`}
      style={{
        width: inspectorWidth,
        maxWidth: `max(220px, calc(100vw - ${sidebarOpen ? sidebarWidth : 44}px - 360px))`,
        backgroundColor: 'var(--bg-primary)',
        borderColor: 'var(--border)',
      }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('sidebar.resize_hint', '拖拽调整宽度，双击重置')}
        title={t('sidebar.resize_hint', '拖拽调整宽度，双击重置')}
        onPointerDown={startResize}
        onDoubleClick={() => setInspectorWidth(DEFAULT_INSPECTOR_WIDTH)}
        className="absolute top-0 left-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent)]/40 active:bg-[var(--accent)]/60 transition-colors z-20"
      />

      {/* Tab Bar */}
      <div
        className="h-10 flex items-center justify-between gap-1 px-2 border-b shrink-0"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
      >
        <div className="flex items-center gap-1 min-w-0" role="tablist" aria-label={t('inspector.title', '工作台面板')}>
          {tabs.map((tab) => {
            const Icon = tab.icon
            const active = inspectorTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setInspectorTab(tab.id)}
                className={`flex items-center gap-1.5 px-2 py-1 rounded-[6px] text-[11px] font-medium transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer shrink-0 ${
                  active
                    ? 'bg-[var(--content-bg)] text-[var(--text-primary)] border'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)]/60 border border-transparent'
                }`}
                style={active ? { borderColor: 'var(--border)' } : undefined}
              >
                <Icon size={12} style={{ color: active ? 'var(--accent)' : 'currentColor' }} />
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span
                    className="text-[9.5px] font-mono tabular-nums px-1 rounded-[4px] border"
                    style={{
                      borderColor: 'var(--border)',
                      backgroundColor: 'var(--bg-primary)',
                      color: 'var(--accent)',
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => setInspectorOpen(false)}
          title={`${t('common.close', '关闭')} (Ctrl+Shift+B)`}
          aria-label={t('common.close', '关闭')}
          className="p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--content-bg)] active:scale-[0.96] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors cursor-pointer shrink-0"
        >
          <X size={13} />
        </button>
      </div>

      {/* Tab Content */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {inspectorTab === 'files' && (
          <div className="flex-1 min-h-0 p-1.5 flex flex-col">
            <FileTree
              rootPath={browseOverride || activeCwd}
              alwaysOpen
              showHeader={false}
              className="flex-1 min-h-0"
            />
          </div>
        )}

        {inspectorTab === 'changes' && (
          sessionId != null ? (
            <SessionReviewDrawer
              sessionId={sessionId}
              isOpen={true}
              onClose={() => setInspectorOpen(false)}
              summary={reviewSummary}
              embedded
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
              <FileDiff size={24} className="mb-2 opacity-30" style={{ color: 'var(--text-muted)' }} />
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('inspector.empty_session', '开始或选择一个对话以查看会话活动')}
              </p>
            </div>
          )
        )}

        {inspectorTab === 'timeline' && (
          sessionId != null ? (
            <AgentRunTimeline
              sessionId={sessionId}
              isOpen={true}
              onClose={() => setInspectorOpen(false)}
              embedded
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
              <History size={24} className="mb-2 opacity-30" style={{ color: 'var(--text-muted)' }} />
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('inspector.empty_session', '开始或选择一个对话以查看会话活动')}
              </p>
            </div>
          )
        )}
      </div>
    </aside>
  )
}
