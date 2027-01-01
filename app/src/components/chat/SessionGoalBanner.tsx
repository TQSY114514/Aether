import { useEffect, useState } from 'react'
import { Target, Pause, Play, X } from 'lucide-react'
import { useStore } from '@/store'
import { useFeatureFlag } from '@/utils/featureFlags'
import { t } from '@/utils/i18n'

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

const BTN_CLASS =
  'inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer'

/**
 * Authoritative banner for persisted session-level Goal Control (agent.goalControl).
 * Displays only persisted state returned by main-process IPC; never infers running state.
 */
export default function SessionGoalBanner() {
  const enabled = useFeatureFlag('agent.goalControl')
  const currentSessionId = useStore((s) => s.currentSessionId)
  const [goal, setGoal] = useState<SessionGoal | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setGoal(null)
    if (!enabled || !currentSessionId || !window.electronAPI?.goal?.get) return
    let alive = true
    let receivedPush = false
    const off = window.electronAPI.goal.onUpdated?.((payload) => {
      if (alive && payload?.sessionId === currentSessionId) {
        receivedPush = true
        setGoal(payload.goal ?? null)
      }
    })
    window.electronAPI.goal.get(currentSessionId)
      .then((res) => {
        if (alive && !receivedPush && res?.ok) setGoal(res.goal ?? null)
      })
      .catch(() => {})
    return () => {
      alive = false
      off?.()
    }
  }, [enabled, currentSessionId])

  if (!enabled || !currentSessionId || !goal || goal.status === 'cleared' || !goal.objective) {
    return null
  }

  const isPaused = goal.status === 'paused'

  const runAction = async (fn: () => Promise<any>) => {
    const targetSid = currentSessionId
    setBusy(true)
    try {
      const res = await fn()
      if (res?.ok && useStore.getState().currentSessionId === targetSid) {
        setGoal(res.goal ?? null)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="px-4 py-1.5 border-b flex items-center justify-between gap-3 text-xs transition-colors motion-reduce:transition-none"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        borderColor: isPaused ? 'var(--warning)' : 'var(--border)',
      }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <Target size={13} style={{ color: isPaused ? 'var(--warning)' : 'var(--accent)' }} className="shrink-0" />
        <span
          className="text-[11px] px-1.5 py-0.5 rounded-[4px] border font-medium shrink-0"
          style={{
            borderColor: isPaused ? 'var(--warning)' : 'var(--accent)',
            color: isPaused ? 'var(--warning)' : 'var(--accent)',
            backgroundColor: 'var(--bg-primary)',
          }}
        >
          {isPaused ? tr('goal.label_paused', 'Goal Paused') : tr('goal.label_active', 'Goal Active')}
        </span>
        <span className="truncate text-[var(--text-primary)]" title={goal.objective}>
          {goal.objective}
        </span>
        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
          {tr('goal.retries', 'Retries {0}/{1}', goal.retryCount, goal.maxRetries)}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {isPaused ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(() => window.electronAPI.goal.resume(currentSessionId))}
            className={BTN_CLASS}
            style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
          >
            <Play size={10} />
            <span>{tr('goal.resume', 'Resume')}</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(() => window.electronAPI.goal.pause(currentSessionId))}
            className={BTN_CLASS}
            style={{ borderColor: 'var(--border)' }}
          >
            <Pause size={10} />
            <span>{tr('goal.pause', 'Pause')}</span>
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void runAction(() => window.electronAPI.goal.clear(currentSessionId))}
          className={`${BTN_CLASS} hover:text-[var(--error)]`}
          style={{ borderColor: 'var(--border)' }}
        >
          <X size={10} />
          <span>{tr('goal.clear', 'Clear')}</span>
        </button>
      </div>
    </div>
  )
}
