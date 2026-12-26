import { memo, useRef } from 'react'
import {
  Archive, ArchiveRestore, Check, Folder, Loader2, MessageSquare, Pin, Trash2,
} from 'lucide-react'
import type { Session } from '@/types'
import { getLang, t } from '@/utils/i18n'
import HoverMarquee from '@/components/ui/HoverMarquee'

function tr(key: string, enFallback: string, zhFallback: string): string {
  const resolved = t(key)
  if (resolved !== key) return resolved
  return getLang().startsWith('zh') ? zhFallback : enFallback
}

interface SidebarSessionRowProps {
  session: Session
  isActive: boolean
  isNeedsInput: boolean
  isStreaming: boolean
  isUnread?: boolean
  sessionStatus?: 'unread' | 'error' | null
  isRenaming: boolean
  renameValue: string
  timeLabel: string
  previewText: string
  workspaceHint?: string | null
  workspaceFullPath?: string | null
  selectionMode?: boolean
  isSelected?: boolean
  onToggleSelect?: (id: number) => void
  onSelect: () => void
  onStartRename: () => void
  onRenameChange: (val: string) => void
  onRenameSubmit: () => void
  onRenameCancel: () => void
  onContextMenu: (e: React.MouseEvent) => void
  onTogglePin: (e: React.MouseEvent) => void
  onToggleArchive: (e: React.MouseEvent) => void
  onDelete: (e: React.MouseEvent) => void
}

const ACTION_BTN_CLS =
  'p-1 rounded-[4px] shrink-0 cursor-pointer text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text-primary)] active:scale-[0.94] disabled:opacity-40 disabled:cursor-not-allowed outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none motion-reduce:transform-none'

function SidebarSessionRow({
  session,
  isActive,
  isNeedsInput,
  isStreaming,
  isUnread: isUnreadProp = false,
  sessionStatus = null,
  isRenaming,
  renameValue,
  timeLabel,
  previewText,
  workspaceHint = null,
  workspaceFullPath = null,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onSelect,
  onStartRename,
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onContextMenu,
  onTogglePin,
  onToggleArchive,
  onDelete,
}: SidebarSessionRowProps) {
  const renameCancelledRef = useRef(false)
  const isError = sessionStatus === 'error'
  const isUnread = isUnreadProp || sessionStatus === 'unread'
  const isArchived = Boolean(session.archived)

  const handleActivate = () => {
    if (selectionMode) {
      onToggleSelect?.(session.id)
      return
    }
    onSelect()
  }

  const showSecondLine = Boolean(session.last_message) || Boolean(workspaceHint)
  const archiveLabel = isArchived
    ? tr('sidebar.unarchive', 'Unarchive', '取消归档')
    : tr('sidebar.archive', 'Archive', '归档')
  const archivedBadgeLabel = t('settings.skills.archived')

  return (
    <div
      onClick={handleActivate}
      onDoubleClick={() => {
        if (!selectionMode) { renameCancelledRef.current = false; onStartRename() }
      }}
      onContextMenu={onContextMenu}
      role={selectionMode ? 'checkbox' : 'button'}
      tabIndex={0}
      aria-checked={selectionMode ? isSelected : undefined}
      aria-current={!selectionMode && isActive ? 'true' : undefined}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'F2' && !selectionMode) {
          e.preventDefault()
          renameCancelledRef.current = false
          onStartRename()
        } else if (e.key === 'Enter') {
          e.preventDefault()
          handleActivate()
        } else if (e.key === ' ') {
          e.preventDefault()
        }
      }}
      onKeyUp={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === ' ') {
          e.preventDefault()
          handleActivate()
        }
      }}
      onPointerMove={!selectionMode && !isActive ? (e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        e.currentTarget.style.setProperty('--lx', `${Math.round(e.clientX - rect.left)}px`)
      } : undefined}
      className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] cursor-pointer text-sm mb-px session-item-interactive motion-reduce:transition-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
        selectionMode && isSelected
          ? 'border border-[var(--accent)] bg-[var(--content-bg)]'
          : isActive
            ? 'border border-[var(--border)] bg-[var(--elevated-bg,var(--content-bg))]'
            : 'sidebar-row-torch border border-transparent hover:bg-[var(--content-bg)]/60 active:bg-[var(--content-bg)]'
      } ${isArchived && !isActive ? 'opacity-75 hover:opacity-100' : ''}`}
      style={
        !selectionMode && isActive
          ? { boxShadow: 'var(--shadow-card)' }
          : undefined
      }
    >
      {selectionMode ? (
        <span
          aria-hidden="true"
          className={`w-3.5 h-3.5 rounded-[4px] border shrink-0 inline-flex items-center justify-center transition-colors motion-reduce:transition-none ${
            isSelected
              ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)]'
              : 'bg-[var(--bg-primary)] border-[var(--border)] group-hover:border-[var(--accent)]'
          }`}
        >
          {isSelected && <Check size={10} strokeWidth={2.5} />}
        </span>
      ) : isNeedsInput ? (
        <span
          className="w-2 h-2 rounded-full shrink-0 animate-pulse motion-reduce:animate-none"
          style={{ backgroundColor: 'var(--warning)' }}
          title={t('sidebar.badge.needs_input')}
        />
      ) : isStreaming ? (
        <Loader2 size={13} className="shrink-0 animate-spin motion-reduce:animate-none" style={{ color: 'var(--accent)' }} />
      ) : isError ? (
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--error)' }}
          title={t('sidebar.badge.error')}
        />
      ) : isUnread ? (
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--accent)' }}
          title={t('sidebar.badge.unread')}
        />
      ) : isArchived ? (
        <Archive size={12} className="text-[var(--text-muted)] shrink-0" />
      ) : session.pinned ? (
        <Pin size={12} className="text-[var(--warning)] shrink-0" fill="currentColor" />
      ) : (
        <MessageSquare size={13} className="text-[var(--text-muted)] shrink-0" />
      )}

      {isRenaming && !selectionMode ? (
        <input
          value={renameValue}
          onChange={(e) => onRenameChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              renameCancelledRef.current = false
              onRenameSubmit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              renameCancelledRef.current = true
              onRenameCancel()
            }
          }}
          onBlur={() => {
            if (renameCancelledRef.current) { renameCancelledRef.current = false; return }
            onRenameSubmit()
          }}
          autoFocus
          aria-label={t('sidebar.rename')}
          className="flex-1 min-w-0 text-[13px] px-1.5 py-0.5 rounded-[4px] border outline-none bg-[var(--content-bg)] text-[var(--text-primary)] focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          style={{ borderColor: 'var(--accent)' }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      ) : (
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1.5 leading-tight">
            <HoverMarquee
              text={session.title || t('chat.new')}
              className={`flex-1 min-w-0 text-[13px] ${isUnread ? 'font-semibold' : ''}`}
              style={{ color: 'var(--text-primary)' }}
            />
            {isNeedsInput ? (
              <span
                className={`text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 ${selectionMode ? '' : 'group-hover:hidden group-focus-within:hidden'}`}
                style={{ borderColor: 'var(--warning)', color: 'var(--warning)', backgroundColor: 'var(--bg-primary)' }}
              >
                {t('sidebar.badge.needs_input')}
              </span>
            ) : isError ? (
              <span
                className={`text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 ${selectionMode ? '' : 'group-hover:hidden group-focus-within:hidden'}`}
                style={{ borderColor: 'var(--error)', color: 'var(--error)', backgroundColor: 'var(--bg-primary)' }}
              >
                {t('sidebar.badge.error')}
              </span>
            ) : isUnread ? (
              <span
                className={`text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 ${selectionMode ? '' : 'group-hover:hidden group-focus-within:hidden'}`}
                style={{ borderColor: 'var(--accent)', color: 'var(--accent)', backgroundColor: 'var(--bg-primary)' }}
              >
                {t('sidebar.badge.unread')}
              </span>
            ) : isArchived ? (
              <span
                className={`text-[9.5px] font-mono px-1 py-0.2 rounded-[4px] border shrink-0 ${selectionMode ? '' : 'group-hover:hidden group-focus-within:hidden'}`}
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)', backgroundColor: 'var(--bg-primary)' }}
              >
                {archivedBadgeLabel}
              </span>
            ) : (
              <span
                className={`text-[10px] shrink-0 tabular-nums ${selectionMode ? '' : 'group-hover:hidden group-focus-within:hidden'}`}
                style={{ color: 'var(--text-muted)' }}
              >
                {timeLabel}
              </span>
            )}
          </div>
          {showSecondLine && (
            <div className="flex items-center gap-1.5 mt-1 min-w-0">
              {workspaceHint && (
                <span
                  title={workspaceFullPath || workspaceHint}
                  className="inline-flex items-center gap-1 px-1 py-px rounded-[4px] text-[10px] font-mono max-w-[104px] shrink-0"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--text-muted) 9%, transparent)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <Folder size={9} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{workspaceHint}</span>
                </span>
              )}
              {session.last_message && (
                <HoverMarquee
                  text={previewText}
                  className="flex-1 min-w-0 text-[11px] leading-tight"
                  style={{ color: 'var(--text-muted)' }}
                />
              )}
            </div>
          )}
        </div>
      )}

      {!selectionMode && !isRenaming && (
        <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0 -mr-1">
          <button
            type="button"
            onClick={onTogglePin}
            className={`${ACTION_BTN_CLS} ${session.pinned ? 'text-[var(--warning)]' : ''}`}
            title={session.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
            aria-label={session.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
          >
            <Pin size={11} />
          </button>
          <button
            type="button"
            onClick={onToggleArchive}
            className={ACTION_BTN_CLS}
            title={archiveLabel}
            aria-label={archiveLabel}
          >
            {isArchived ? <ArchiveRestore size={11} /> : <Archive size={11} />}
          </button>
          <button
            type="button"
            onClick={onDelete}
            className={`${ACTION_BTN_CLS} hover:text-[var(--error)]`}
            title={t('chat.delete')}
            aria-label={t('chat.delete')}
          >
            <Trash2 size={11} />
          </button>
        </div>
      )}
    </div>
  )
}

export default memo(SidebarSessionRow)
