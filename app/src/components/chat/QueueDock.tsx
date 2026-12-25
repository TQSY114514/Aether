// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/chat/QueueDock.tsx
//
// Interactive Message Queue Dock (QueueDock)
// Displays queued follow-up instructions, allowing reordering, editing,
// and cancellation while the agent is running/streaming.
// ─────────────────────────────────────────────────────────────────────────────

import { useState } from 'react'
import { useStore } from '@/store'
import type { QueuedMessageItem } from '@/store/types'
import { t } from '@/utils/i18n'
import {
  ListOrdered,
  ChevronUp,
  ChevronDown,
  Trash2,
  X,
  Edit3,
  Paperclip,
  Play,
  Pause,
} from 'lucide-react'

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

interface QueueDockProps {
  onEditInComposer?: (item: QueuedMessageItem) => Promise<boolean | void> | boolean | void
}

export default function QueueDock({ onEditInComposer }: QueueDockProps) {
  const queuedMessages = useStore((s) => s.queuedMessages)
  const queuePaused = useStore((s) => s.queuePaused)
  const setQueuePaused = useStore((s) => s.setQueuePaused)
  const flushNextQueued = useStore((s) => s.flushNextQueued)
  const isAnyStreaming = useStore((s) => Object.keys(s.streamingBySession).length > 0)
  const removeQueued = useStore((s) => s.removeQueued)
  const reorderQueued = useStore((s) => s.reorderQueued)
  const clearQueued = useStore((s) => s.clearQueued)

  const [expanded, setExpanded] = useState(true)

  if (!queuedMessages || queuedMessages.length === 0) return null

  const handleResume = () => {
    setQueuePaused(false)
    if (!isAnyStreaming) {
      void flushNextQueued()
    }
  }

  return (
    <div
      className="mb-1.5 rounded-[8px] border overflow-hidden transition-colors motion-reduce:transition-none shadow-sm page-fade-in"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        borderColor: queuePaused ? 'var(--warning)' : 'var(--border)',
      }}
    >
      {/* Header bar */}
      <div
        className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs cursor-pointer select-none border-b"
        style={{ borderColor: 'var(--border)' }}
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex items-center gap-2 min-w-0">
          <ListOrdered size={14} style={{ color: queuePaused ? 'var(--warning)' : 'var(--accent)' }} className="shrink-0" />
          <span className="font-medium text-[var(--text-primary)] shrink-0">
            {tr('queue.dock_title', 'Queued Messages')}
          </span>
          <span
            className="text-[10px] px-1.5 py-0.5 rounded-[4px] font-mono font-medium tabular-nums shrink-0"
            style={{
              backgroundColor: queuePaused ? 'var(--warning)' : 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            {queuedMessages.length}
          </span>
          {queuePaused ? (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-[4px] border font-medium shrink-0"
              style={{
                borderColor: 'var(--warning)',
                color: 'var(--warning)',
                backgroundColor: 'var(--bg-primary)',
              }}
            >
              {tr('queue.paused_badge', 'Paused')}
            </span>
          ) : null}
          <span className="text-[11px] text-[var(--text-muted)] truncate hidden sm:inline">
            {queuePaused
              ? tr('queue.paused_hint', 'Paused after stop — resume when ready')
              : tr('queue.dock_hint', 'Will send automatically after current turn')}
          </span>
        </div>

        <div
          className="flex items-center gap-1 shrink-0"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {queuePaused ? (
            <button
              type="button"
              onClick={handleResume}
              className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-[6px] font-medium hover:opacity-90 active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed transition-opacity motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              title={tr('queue.resume_tooltip', 'Resume queued messages')}
            >
              <Play size={10} />
              <span>{tr('queue.resume', 'Resume')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setQueuePaused(true)}
              className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
              title={tr('queue.pause_tooltip', 'Pause auto-send')}
            >
              <Pause size={10} />
              <span>{tr('queue.pause', 'Pause')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={clearQueued}
            className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            title={tr('queue.clear_all', 'Clear queue')}
          >
            <Trash2 size={11} />
            <span>{tr('queue.clear_all', 'Clear')}</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.97] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            aria-label={tr('queue.toggle_dock', 'Toggle queue')}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>
      </div>

      {/* Expanded items list */}
      {expanded && (
        <div className="p-1.5 space-y-1.5 max-h-[160px] overflow-y-auto">
          {queuedMessages.map((item, idx) => {
            const isFirst = idx === 0
            const isLast = idx === queuedMessages.length - 1

            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[6px] border text-xs group transition-colors motion-reduce:transition-none"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  borderColor: isFirst ? (queuePaused ? 'var(--warning)' : 'var(--accent)') : 'var(--border)',
                }}
              >
                {/* Index / Next badge */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded-[4px] font-semibold tabular-nums"
                    style={{
                      backgroundColor: isFirst ? (queuePaused ? 'var(--warning)' : 'var(--accent)') : 'var(--border)',
                      color: isFirst ? 'var(--accent-fg)' : 'var(--text-secondary)',
                    }}
                  >
                    #{idx + 1}
                  </span>
                  {isFirst && (
                    <span
                      className="text-[10px] font-medium"
                      style={{ color: queuePaused ? 'var(--warning)' : 'var(--accent)' }}
                    >
                      {queuePaused ? tr('queue.item_paused', 'Paused') : tr('queue.item_next', 'Next')}
                    </span>
                  )}
                </div>

                {/* Content preview */}
                <div className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="truncate text-[var(--text-primary)] font-mono text-[11px]">
                    {item.content || tr('queue.attachments_only', 'Attachment message')}
                  </span>
                  {((item.attachments?.length || 0) + (item.snippets?.length || 0)) > 0 && (
                    <span
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[4px] border text-[10px] font-mono tabular-nums shrink-0"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-secondary)' }}
                    >
                      <Paperclip size={10} />
                      <span>{(item.attachments?.length || 0) + (item.snippets?.length || 0)}</span>
                    </span>
                  )}
                </div>

                {/* Actions */}
                <div className="flex items-center gap-0.5 shrink-0">
                  {/* Reorder buttons */}
                  <button
                    type="button"
                    disabled={isFirst}
                    onClick={() => reorderQueued(idx, idx - 1)}
                    className="p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.95] disabled:opacity-20 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                    title={tr('queue.move_up', 'Move up')}
                    aria-label={tr('queue.move_up', 'Move up')}
                  >
                    <ChevronUp size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => reorderQueued(idx, idx + 1)}
                    className="p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.95] disabled:opacity-20 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                    title={tr('queue.move_down', 'Move down')}
                    aria-label={tr('queue.move_down', 'Move down')}
                  >
                    <ChevronDown size={12} />
                  </button>

                  {/* Edit in composer button */}
                  {onEditInComposer && (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await onEditInComposer(item)
                        if (ok !== false) {
                          removeQueued(item.id)
                        }
                      }}
                      className="p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.95] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                      title={tr('queue.edit_in_input', 'Edit in composer')}
                      aria-label={tr('queue.edit_in_input', 'Edit in composer')}
                    >
                      <Edit3 size={11} />
                    </button>
                  )}

                  {/* Delete button */}
                  <button
                    type="button"
                    onClick={() => removeQueued(item.id)}
                    className="p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--border)] active:scale-[0.95] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                    title={tr('queue.remove_item', 'Remove')}
                    aria-label={tr('queue.remove_item', 'Remove')}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
