import { useState, useMemo } from 'react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { estimateMessageTokens } from '@/utils/tokenEstimate'
import { DEFAULT_CONTEXT_WINDOW } from '@/utils/constants'
import { ChevronDown, ChevronUp, AlertCircle, Sparkles } from 'lucide-react'

const ROLE_COLORS: Record<string, string> = {
  system: 'var(--accent)',
  user: 'var(--text-primary)',
  assistant: 'var(--success)',
  tool: 'var(--warning)',
}

function tokenFor(msg: { role: string; content: string }): number {
  return estimateMessageTokens(msg, { system: 100, tool: 30, default: 20 })
}

function formatTokens(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return n.toString()
}

const ACTION_BTN =
  'text-[11px] font-medium px-2 py-0.5 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)] hover:bg-[var(--bg-secondary)] active:scale-[0.97] active:opacity-85 motion-reduce:scale-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-[background-color,border-color,color,opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none shrink-0'

/** Display current context usage (affectUI-inspired Context Map) and compaction controls. */
export default function ContextBar() {
  const messages = useStore((s) => s.messages)
  const modelsByProvider = useStore((s) => s.modelsByProvider)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const contextBudgetText = useStore((s) => s.contextBudgetText)
  const [expanded, setExpanded] = useState(false)

  const cfg = currentSessionId ? sessionConfigs[currentSessionId] : null
  const models = cfg?.providerId ? (modelsByProvider[cfg.providerId] || []) : []
  const currentModel = models.find((m) => m.id === cfg?.modelId)
  const contextWindow = currentModel?.context_window || DEFAULT_CONTEXT_WINDOW

  const { used, breakdown } = useMemo(() => {
    const bk: Record<string, { tokens: number; count: number }> = {}
    let total = 0
    for (const m of messages) {
      const tok = tokenFor(m)
      const role = m.role || 'unknown'
      if (!bk[role]) bk[role] = { tokens: 0, count: 0 }
      bk[role].tokens += tok
      bk[role].count++
      total += tok
    }
    return { used: total, breakdown: bk }
  }, [messages])

  const pct = Math.min(Math.round((used / contextWindow) * 100), 100)
  const remaining = contextWindow - used

  // Only display ContextBar when context usage is high (>= 60%) or when an active budget text exists,
  // to avoid visual clutter and duplicate indicators during ordinary low-pressure chat turns.
  if (messages.length === 0 || (pct < 60 && !contextBudgetText)) return null

  const compact = Object.entries(breakdown)
    .map(([role, d]) => ({ role, ...d }))
    .sort((a, b) => b.tokens - a.tokens)

  const isUrgent = pct >= 80
  const toneVar = isUrgent ? 'var(--error)' : 'var(--warning)'

  return (
    <div
      className="border-b select-none transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none"
      style={{
        backgroundColor: `color-mix(in srgb, ${toneVar} 8%, var(--bg-primary))`,
        borderColor: `color-mix(in srgb, ${toneVar} 28%, var(--border))`,
        color: 'var(--text-primary)',
      }}
    >
      {/* Main bar */}
      <div className="flex items-center gap-2 px-4 py-1.5 w-full text-left">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
          className="flex-1 min-w-0 flex items-center gap-2.5 text-left rounded-[6px] px-1 py-0.5 hover:bg-[var(--bg-secondary)] active:opacity-85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-[background-color,opacity] duration-[var(--dur-fast)] motion-reduce:transition-none"
        >
          {isUrgent ? (
            <AlertCircle size={13} className="shrink-0 motion-reduce:animate-none" style={{ color: 'var(--error)' }} />
          ) : (
            <Sparkles size={13} className="shrink-0" style={{ color: 'var(--warning)' }} />
          )}
          <span
            aria-hidden="true"
            className="flex-1 flex rounded-full overflow-hidden h-1.5 gap-0.5 max-w-[160px]"
            style={{ backgroundColor: 'color-mix(in srgb, var(--text-muted) 20%, transparent)' }}
          >
            {compact.map((s) => (
              <span
                key={s.role}
                title={`${s.role}: ${formatTokens(s.tokens)} (${s.count} msgs)`}
                className="h-full rounded-full transition-[opacity,background-color] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none"
                style={{
                  width: `${used > 0 ? (s.tokens / used) * 100 : 0}%`,
                  backgroundColor: ROLE_COLORS[s.role] || 'var(--text-muted)',
                  minWidth: s.tokens > 0 ? 3 : 0,
                }}
              />
            ))}
          </span>
          <span className="text-[11px] font-mono whitespace-nowrap tabular-nums font-medium" style={{ color: toneVar }}>
            {formatTokens(used)} / {formatTokens(contextWindow)} ({pct}%)
          </span>
          {remaining < contextWindow * 0.4 && remaining > 0 && (
            <span className="text-[11px] text-[var(--text-secondary)] whitespace-nowrap tabular-nums hidden sm:inline">
              {formatTokens(remaining)} left
            </span>
          )}
          {contextBudgetText && (
            <span className="text-[11px] font-medium text-[var(--text-secondary)] whitespace-nowrap truncate">
              {contextBudgetText}
            </span>
          )}
          <span className="text-[var(--text-muted)] shrink-0">
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </span>
        </button>

        {/* Compact button */}
        <button
          type="button"
          disabled={!currentSessionId}
          onClick={async (e) => {
            e.stopPropagation()
            if (!currentSessionId) return
            try {
              const res = await window.electronAPI.chat.compact(currentSessionId)
              if (res.ok) {
                if (useStore.getState().currentSessionId === currentSessionId) {
                  await useStore.getState().loadMessages(currentSessionId)
                }
                useStore.getState().triggerToast(
                  t('chat.compact_success', res.beforeCount ?? 0, res.afterCount ?? 0),
                  'success'
                )
              } else {
                useStore.getState().triggerToast(res.error || t('chat.compact_unnecessary', '无需压缩或压缩失败'), 'info')
              }
            } catch (err: any) {
              useStore.getState().triggerToast(err?.message || t('chat.compact_error', '压缩失败'), 'warning')
            }
          }}
          title={t('chat.compact_hint')}
          className={`${ACTION_BTN} text-[var(--text-primary)]`}
        >
          {t('chat.compact')}
        </button>

        {/* Handoff button */}
        <button
          type="button"
          disabled={!currentSessionId}
          onClick={(e) => {
            e.stopPropagation()
            if (!currentSessionId) return
            useStore.getState().setHandoffOpen(true, '')
          }}
          title={t('chat.handoff_hint')}
          className={`${ACTION_BTN} text-[var(--text-secondary)] hover:text-[var(--text-primary)]`}
        >
          {t('chat.handoff')}
        </button>

        {/* Fork button */}
        <button
          type="button"
          disabled={!currentSessionId}
          onClick={async (e) => {
            e.stopPropagation()
            if (!currentSessionId) return
            try {
              const res = await window.electronAPI.session.fork({ sessionId: currentSessionId })
              await useStore.getState().loadSessions()
              await useStore.getState().selectSession(res.id)
            } catch (err) {
              console.error('Fork failed:', err)
            }
          }}
          title={t('chat.fork_hint')}
          className={`${ACTION_BTN} text-[var(--text-secondary)] hover:text-[var(--text-primary)]`}
        >
          {t('chat.fork')}
        </button>
      </div>

      {/* Smooth expandable role-breakdown Context Map */}
      <div className="disclosure-grid" data-open={expanded ? 'true' : 'false'} aria-hidden={!expanded}>
        <div>
          <div
            className="px-4 pb-2 pt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 text-[10.5px] border-t"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderColor: 'var(--border)',
              color: 'var(--text-secondary)',
            }}
          >
            {compact.map((s) => {
              const rolePct = used > 0 ? Math.round((s.tokens / used) * 100) : 0
              return (
                <div key={s.role} className="flex items-center gap-1.5 py-0.5 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: ROLE_COLORS[s.role] || 'var(--text-muted)' }}
                  />
                  <span className="capitalize w-16 truncate text-[var(--text-primary)]">{s.role}</span>
                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                    {formatTokens(s.tokens)} ({rolePct}%)
                  </span>
                  <span className="font-mono tabular-nums text-[var(--text-muted)]">×{s.count}</span>
                </div>
              )
            })}
            <div className="col-span-2 border-t border-[var(--border)] mt-1 pt-1 flex justify-between text-[var(--text-muted)]">
              <span>Compaction threshold</span>
              <span className="font-mono tabular-nums">{formatTokens(Math.floor(contextWindow * 0.8))} (80%)</span>
            </div>
            <div className="col-span-2 flex justify-between text-[var(--text-muted)]">
              <span>Warning threshold</span>
              <span className="font-mono tabular-nums">{formatTokens(Math.floor(contextWindow * 0.7))} (70%)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
