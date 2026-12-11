import { memo } from 'react'
import { MessageSquare, Trash2, Pin, Loader2, Folder } from 'lucide-react'
import type { Session } from '@/types'
import { t } from '@/utils/i18n'
import HoverMarquee from '@/components/ui/HoverMarquee'

interface SidebarSessionRowProps {
  session: Session
  isActive: boolean
  isNeedsInput: boolean
  isStreaming: boolean
  sessionStatus?: 'unread' | 'error' | null
  isRenaming: boolean
  renameValue: string
  timeLabel: string
  previewText: string
  workspaceLabel?: string
  modelLabel?: string
  onSelect: () => void
  onStartRename: () => void
  onRenameChange: (val: string) => void
  onRenameSubmit: () => void
  onRenameCancel: () => void
  onContextMenu: (e: React.MouseEvent) => void
  onTogglePin: (e: React.MouseEvent) => void
  onDelete: (e: React.MouseEvent) => void
}

function SidebarSessionRow({
  session,
  isActive,
  isNeedsInput,
  isStreaming,
  sessionStatus = null,
  isRenaming,
  renameValue,
  timeLabel,
  previewText,
  workspaceLabel,
  modelLabel,
  onSelect,
  onStartRename,
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onContextMenu,
  onTogglePin,
  onDelete,
}: SidebarSessionRowProps) {
  const isError = sessionStatus === 'error'
  const isUnread = sessionStatus === 'unread'
  return (
    <div
      onClick={onSelect}
      onDoubleClick={onStartRename}
      onContextMenu={onContextMenu}
      role="button"
      tabIndex={0}
      aria-current={isActive ? 'true' : undefined}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={`group flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer text-sm mb-px session-item-interactive outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
        isActive ? 'shadow-soft' : 'border border-transparent hover:bg-[var(--bg-secondary)]'
      }`}
      style={isActive ? { background: 'var(--content-bg)', boxShadow: 'inset 2px 0 0 var(--accent), 0 1px 3px rgba(0,0,0,0.06)' } : {}}
    >
      {isNeedsInput ? (
        <span
          className="w-2 h-2 rounded-full shrink-0 animate-pulse motion-reduce:animate-none"
          style={{ backgroundColor: 'var(--warning)' }}
          title={t('sidebar.badge.needs_input')}
        />
      ) : isStreaming ? (
        <Loader2 size={13} className="shrink-0 animate-spin" style={{ color: 'var(--accent)' }} />
      ) : isError ? (
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--error)' }}
          title={t('sidebar.badge.error', '异常')}
        />
      ) : isUnread ? (
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--accent)' }}
          title={t('sidebar.badge.unread', '新完成')}
        />
      ) : session.pinned ? (
        <Pin size={12} className="text-[var(--warning)] shrink-0" fill="currentColor" />
      ) : (
        <MessageSquare size={14} className="text-[var(--text-muted)] shrink-0" />
      )}
      {isRenaming ? (
        <input
          value={renameValue}
          onChange={(e) => onRenameChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') onRenameSubmit()
            if (e.key === 'Escape') onRenameCancel()
          }}
          onBlur={onRenameSubmit}
          autoFocus
          className="flex-1 text-[13px] px-1.5 py-0.5 rounded border outline-none bg-[var(--content-bg)]"
          style={{ borderColor: 'var(--accent)' }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1.5 leading-tight">
            <HoverMarquee
              text={session.title || t('chat.new')}
              className="flex-1 min-w-0 text-[13px]"
              style={{ color: 'var(--text-primary)' }}
            />
            {isNeedsInput ? (
              <span
                className="text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 group-hover:hidden"
                style={{ borderColor: 'var(--warning)', color: 'var(--warning)', backgroundColor: 'var(--bg-primary)' }}
              >
                {t('sidebar.badge.needs_input')}
              </span>
            ) : isError ? (
              <span
                className="text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 group-hover:hidden"
                style={{ borderColor: 'var(--error)', color: 'var(--error)', backgroundColor: 'var(--bg-primary)' }}
              >
                {t('sidebar.badge.error', '异常')}
              </span>
            ) : isUnread ? (
              <span
                className="text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 group-hover:hidden"
                style={{ borderColor: 'var(--accent)', color: 'var(--accent)', backgroundColor: 'var(--bg-primary)' }}
              >
                {t('sidebar.badge.unread', '新完成')}
              </span>
            ) : (
              <span className="text-[10px] shrink-0 tabular-nums group-hover:hidden" style={{ color: 'var(--text-muted)' }}>
                {timeLabel}
              </span>
            )}
          </div>
          {session.last_message && (
            <div className="flex items-center gap-1.5 mt-1 min-w-0">
              <HoverMarquee
                text={previewText}
                className="flex-1 min-w-0 text-[11px] leading-tight"
                style={{ color: 'var(--text-muted)' }}
              />
            </div>
          )}
          {(workspaceLabel || modelLabel) && (
            <div className="flex items-center gap-1.5 mt-1 min-w-0">
              {workspaceLabel && (
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-mono min-w-0 truncate"
                  style={{ color: 'var(--text-muted)' }}
                  title={workspaceLabel}
                >
                  <Folder size={10} className="shrink-0 opacity-75" />
                  <span className="truncate">{workspaceLabel}</span>
                </span>
              )}
              {modelLabel && (
                <span
                  className="text-[9.5px] font-mono px-1 rounded-[4px] border truncate max-w-[110px] shrink-0 ms-auto"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)', backgroundColor: 'var(--bg-primary)' }}
                  title={modelLabel}
                >
                  {modelLabel}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0 -mr-1">
        <button
          onClick={onTogglePin}
          className={`p-1 rounded hover:bg-[var(--border)] shrink-0 icon-btn-silky outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${session.pinned ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'}`}
          title={session.pinned ? t('sidebar.unpin', 'Unpin') : t('sidebar.pin', 'Pin')}
        >
          <Pin size={11} />
        </button>
        <button
          onClick={onDelete}
          className="p-1 rounded hover:bg-[var(--border)] shrink-0 icon-btn-silky outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          title={t('chat.delete')}
          aria-label={t('chat.delete')}
        >
          <Trash2 size={12} className="text-[var(--text-muted)]" />
        </button>
      </div>
    </div>
  )
}

export default memo(SidebarSessionRow)
