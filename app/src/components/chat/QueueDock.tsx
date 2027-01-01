// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/chat/QueueDock.tsx
//
// Interactive Message Queue Dock (QueueDock)
// Displays both renderer-side post-turn queued messages (with frozenConfig diff
// badges, Move-to-top, Steer, Edit, Delete) and main-process mid-turn buffered
// injections (`chat:queue:*`), ensuring nothing queued is ever a black box.
// ─────────────────────────────────────────────────────────────────────────────

import { useEffect, useState } from 'react'
import { useStore } from '@/store'
import type { QueuedFrozenConfig, QueuedMessageItem } from '@/store/types'
import { t } from '@/utils/i18n'
import {
  ListOrdered,
  ChevronUp,
  ChevronDown,
  ArrowUpToLine,
  CornerDownRight,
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

function describeConfigDiff(
  frozen: QueuedFrozenConfig | null | undefined,
  current: { modelId: number | null; agentMode: string; effortLevel: string; thinkingEnabled: boolean },
  modelNameById: Map<number, string>,
): string | null {
  if (!frozen) return null
  const diffs: string[] = []
  if (frozen.modelId != null && frozen.modelId !== current.modelId) {
    diffs.push(modelNameById.get(frozen.modelId) || `#${frozen.modelId}`)
  }
  if (frozen.agentMode && frozen.agentMode !== current.agentMode) {
    diffs.push(String(frozen.agentMode))
  }
  if (frozen.effortLevel && frozen.effortLevel !== current.effortLevel) {
    diffs.push(String(frozen.effortLevel))
  }
  if (typeof frozen.thinkingEnabled === 'boolean' && frozen.thinkingEnabled !== current.thinkingEnabled) {
    diffs.push(frozen.thinkingEnabled ? 'think:on' : 'think:off')
  }
  return diffs.length > 0 ? diffs.join(' · ') : null
}

interface QueueDockProps {
  onEditInComposer?: (item: QueuedMessageItem) => Promise<boolean | void> | boolean | void
}

const ICON_BTN =
  'p-1 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.95] disabled:opacity-20 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer'

export default function QueueDock({ onEditInComposer }: QueueDockProps) {
  const queuedMessages = useStore((s) => s.queuedMessages)
  const queuePaused = useStore((s) => s.queuePaused)
  const setQueuePaused = useStore((s) => s.setQueuePaused)
  const flushNextQueued = useStore((s) => s.flushNextQueued)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const isAnyStreaming = useStore((s) => Object.keys(s.streamingBySession).length > 0)
  const isCurrentLooping = useStore((s) => Boolean(s.currentSessionId && s.loopingSessions?.has?.(s.currentSessionId)))
  const removeQueued = useStore((s) => s.removeQueued)
  const reorderQueued = useStore((s) => s.reorderQueued)
  const clearQueued = useStore((s) => s.clearQueued)
  const injectMessage = useStore((s) => s.injectMessage)
  const agentMode = useStore((s) => s.agentMode)
  const effortLevel = useStore((s) => s.effortLevel)
  const thinkingEnabled = useStore((s) => s.thinkingEnabled)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const allModels = useStore((s) => s.allModels)

  const [expanded, setExpanded] = useState(true)
  const [midTurnItems, setMidTurnItems] = useState<PendingQueueEntry[]>([])

  useEffect(() => {
    setMidTurnItems([])
    const api = window.electronAPI?.chat
    if (!currentSessionId || !api?.queueList) return
    let alive = true
    let receivedPush = false
    const off = api.onQueueUpdated?.((payload) => {
      if (alive && payload?.sessionId === currentSessionId && Array.isArray(payload.items)) {
        receivedPush = true
        setMidTurnItems(payload.items)
      }
    })
    api.queueList(currentSessionId)
      .then((res) => {
        if (alive && !receivedPush && Array.isArray(res?.items)) setMidTurnItems(res.items)
      })
      .catch(() => {})
    return () => {
      alive = false
      off?.()
    }
  }, [currentSessionId])

  const totalCount = (queuedMessages?.length || 0) + midTurnItems.length
  if (totalCount === 0) return null

  const modelNameById = new Map<number, string>()
  for (const m of allModels || []) {
    modelNameById.set(m.id, m.model_name)
  }
  const getCfgForSession = (sid: number | null | undefined) => ({
    modelId: sid ? sessionConfigs?.[sid]?.modelId ?? null : null,
    agentMode,
    effortLevel,
    thinkingEnabled,
  })
  const currentCfg = getCfgForSession(currentSessionId)

  const handleResume = () => {
    setQueuePaused(false)
    if (!isAnyStreaming) {
      void flushNextQueued()
    }
  }

  const handleSteerQueued = (item: QueuedMessageItem) => {
    const hasExtras = ((item.attachments?.length || 0) + (item.snippets?.length || 0)) > 0
    if (!currentSessionId || !isCurrentLooping || hasExtras || !item.content.trim()) return
    if (item.sessionId != null && item.sessionId !== currentSessionId) return
    injectMessage(item.content)
    removeQueued(item.id)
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
            {totalCount}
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
          {queuedMessages.length > 0 && (
            queuePaused ? (
              <button
                type="button"
                onClick={handleResume}
                className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-[6px] font-medium hover:opacity-90 active:scale-[0.97] transition-opacity motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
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
                className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.97] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                title={tr('queue.pause_tooltip', 'Pause auto-send')}
              >
                <Pause size={10} />
                <span>{tr('queue.pause', 'Pause')}</span>
              </button>
            )
          )}
          {queuedMessages.length > 0 && (
            <button
              type="button"
              onClick={clearQueued}
              className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.97] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
              title={tr('queue.clear_all', 'Clear queue')}
            >
              <Trash2 size={11} />
              <span>{tr('queue.clear_all', 'Clear')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className={ICON_BTN}
            aria-label={tr('queue.toggle_dock', 'Toggle queue')}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>
      </div>

      {/* Expanded items list */}
      {expanded && (
        <div className="p-1.5 space-y-1.5 max-h-[200px] overflow-y-auto">
          {midTurnItems.length > 0 && (
            <div className="space-y-1 pb-1 border-b" style={{ borderColor: 'var(--border)' }}>
              <div className="px-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                <span className="font-medium uppercase tracking-wide">{tr('queue.midturn_title', 'Buffered Mid-Turn')}</span>
                <span className="truncate">{tr('queue.midturn_hint', 'Will be injected before the next model step')}</span>
              </div>
              {midTurnItems.map((entry, idx) => {
                const diffText = describeConfigDiff(entry.frozenConfig, currentCfg, modelNameById)
                return (
                  <div
                    key={`mt-${entry.id}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[6px] border text-xs transition-colors motion-reduce:transition-none"
                    style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex-1 min-w-0 flex items-center gap-1.5">
                      <span className="truncate text-[var(--text-primary)] font-mono text-[11px]">
                        {entry.content || tr('queue.attachments_only', 'Attachment message')}
                      </span>
                      {diffText && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded-[4px] border shrink-0 font-mono"
                          style={{ borderColor: 'var(--warning)', color: 'var(--warning)', backgroundColor: 'var(--bg-secondary)' }}
                          title={tr('queue.config_diff', 'Config changed since queued: {0}', diffText)}
                        >
                          {diffText}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      {isCurrentLooping && (
                        <button
                          type="button"
                          onClick={() => currentSessionId && void window.electronAPI.chat.queueSteer?.({ sessionId: currentSessionId, id: entry.id })}
                          className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-[4px] border text-[var(--accent)] hover:bg-[var(--border)] active:scale-[0.97] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                          style={{ borderColor: 'var(--accent)' }}
                          title={tr('queue.steer_tooltip', 'Inject immediately into the active turn')}
                        >
                          <CornerDownRight size={10} />
                          <span>{tr('queue.steer', 'Steer')}</span>
                        </button>
                      )}
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() => currentSessionId && void window.electronAPI.chat.queueReorder?.({ sessionId: currentSessionId, fromIndex: idx, toIndex: 0 })}
                          className={ICON_BTN}
                          title={tr('queue.move_top', 'Move to top')}
                          aria-label={tr('queue.move_top', 'Move to top')}
                        >
                          <ArrowUpToLine size={11} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => currentSessionId && void window.electronAPI.chat.queueRemove?.({ sessionId: currentSessionId, id: entry.id })}
                        className={`${ICON_BTN} hover:text-[var(--error)]`}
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

          {queuedMessages.map((item, idx) => {
            const isFirst = idx === 0
            const isLast = idx === queuedMessages.length - 1
            const hasExtras = ((item.attachments?.length || 0) + (item.snippets?.length || 0)) > 0
            const sameSession = item.sessionId == null || item.sessionId === currentSessionId
            const canSteer = isCurrentLooping && sameSession && !hasExtras && Boolean(item.content.trim())
            const diffText = describeConfigDiff(item.frozenConfig, getCfgForSession(item.sessionId ?? currentSessionId), modelNameById)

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

                {/* Content preview + frozen config diff */}
                <div className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="truncate text-[var(--text-primary)] font-mono text-[11px]">
                    {item.content || tr('queue.attachments_only', 'Attachment message')}
                  </span>
                  {hasExtras && (
                    <span
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[4px] border text-[10px] font-mono tabular-nums shrink-0"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-secondary)' }}
                    >
                      <Paperclip size={10} />
                      <span>{(item.attachments?.length || 0) + (item.snippets?.length || 0)}</span>
                    </span>
                  )}
                  {diffText && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-[4px] border shrink-0 font-mono"
                      style={{ borderColor: 'var(--warning)', color: 'var(--warning)', backgroundColor: 'var(--bg-secondary)' }}
                      title={tr('queue.config_diff', 'Config changed since queued: {0}', diffText)}
                    >
                      {diffText}
                    </span>
                  )}
                </div>

                {/* Actions */}
                <div className="flex items-center gap-0.5 shrink-0">
                  {canSteer && (
                    <button
                      type="button"
                      onClick={() => handleSteerQueued(item)}
                      className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-[4px] border text-[var(--accent)] hover:bg-[var(--border)] active:scale-[0.97] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer mr-0.5"
                      style={{ borderColor: 'var(--accent)' }}
                      title={tr('queue.steer_tooltip', 'Inject immediately into the active turn')}
                    >
                      <CornerDownRight size={10} />
                      <span>{tr('queue.steer', 'Steer')}</span>
                    </button>
                  )}
                  {!isFirst && (
                    <button
                      type="button"
                      onClick={() => reorderQueued(idx, 0)}
                      className={ICON_BTN}
                      title={tr('queue.move_top', 'Move to top')}
                      aria-label={tr('queue.move_top', 'Move to top')}
                    >
                      <ArrowUpToLine size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isFirst}
                    onClick={() => reorderQueued(idx, idx - 1)}
                    className={ICON_BTN}
                    title={tr('queue.move_up', 'Move up')}
                    aria-label={tr('queue.move_up', 'Move up')}
                  >
                    <ChevronUp size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => reorderQueued(idx, idx + 1)}
                    className={ICON_BTN}
                    title={tr('queue.move_down', 'Move down')}
                    aria-label={tr('queue.move_down', 'Move down')}
                  >
                    <ChevronDown size={12} />
                  </button>
                  {onEditInComposer && (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await onEditInComposer(item)
                        if (ok !== false) removeQueued(item.id)
                      }}
                      className={ICON_BTN}
                      title={tr('queue.edit_in_input', 'Edit in composer')}
                      aria-label={tr('queue.edit_in_input', 'Edit in composer')}
                    >
                      <Edit3 size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removeQueued(item.id)}
                    className={`${ICON_BTN} hover:text-[var(--error)]`}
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
