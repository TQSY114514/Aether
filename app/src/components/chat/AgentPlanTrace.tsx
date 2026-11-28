import { useEffect, useState } from 'react'
import { Brain, CheckCircle2, ChevronDown, ChevronRight, Circle, Loader2 } from 'lucide-react'
import { t } from '@/utils/i18n'

export type PlanStepItem = {
  step: number
  depth: number
  assistantText: string
  kind?: 'plan' | 'act' | 'observe'
}

export type PlanSnapshotItem = {
  id: string
  description: string
  tasks: { id: string; description: string; status: string; result?: string | null }[]
}

const STEP_COLORS: Record<string, string> = {
  plan: 'var(--accent)',
  act: 'var(--warning)',
  observe: 'var(--success)',
}

export default function AgentPlanTrace({
  steps,
  planSnapshot,
  defaultOpen = false,
}: {
  steps?: PlanStepItem[]
  planSnapshot?: PlanSnapshotItem | null
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [userToggled, setUserToggled] = useState(false)

  useEffect(() => {
    if (!userToggled && defaultOpen) {
      setOpen(true)
    }
  }, [defaultOpen, userToggled])

  const hasSteps = Boolean(steps && steps.length > 0)
  const hasSnapshot = Boolean(planSnapshot && planSnapshot.tasks && planSnapshot.tasks.length > 0)
  if (!hasSteps && !hasSnapshot) return null

  const last = hasSteps ? steps![steps!.length - 1] : null
  const completedTasks = hasSnapshot
    ? planSnapshot!.tasks.filter((tk) => tk.status === 'done' || tk.status === 'completed').length
    : 0
  const totalTasks = hasSnapshot ? planSnapshot!.tasks.length : 0
  const preview = planSnapshot?.description || last?.assistantText.slice(0, 60) || ''

  return (
    <div
      className="rounded-lg border mb-2 overflow-hidden"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
    >
      <button
        type="button"
        onClick={() => {
          setUserToggled(true)
          setOpen((v) => !v)
        }}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-[var(--border)]/50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.99]"
      >
        {open ? (
          <ChevronDown size={12} style={{ color: 'var(--accent)' }} />
        ) : (
          <ChevronRight size={12} style={{ color: 'var(--accent)' }} />
        )}
        <Brain size={12} style={{ color: 'var(--accent)' }} />
        <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
          {t('agent.trace.title')}
        </span>
        {hasSnapshot && (
          <span
            className="text-[10px] font-mono px-1.5 py-0.5 rounded-full tabular-nums"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            {completedTasks}/{totalTasks}
          </span>
        )}
        {hasSteps && (
          <span
            className="text-[10px] px-1.5 py-0.5 rounded-full border"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}
          >
            {steps!.length} {t('agent.trace.steps')}
          </span>
        )}
        {preview && (
          <span className="ml-auto truncate max-w-[45%] text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {preview}
          </span>
        )}
      </button>

      {open && (
        <div className="px-3 pb-2.5 pt-1.5 space-y-2.5 max-h-60 overflow-y-auto border-t" style={{ borderColor: 'var(--border)' }}>
          {hasSnapshot && (
            <div className="space-y-1">
              {planSnapshot!.description && (
                <div className="text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  {planSnapshot!.description}
                </div>
              )}
              {planSnapshot!.tasks.map((task) => {
                const isDone = task.status === 'done' || task.status === 'completed'
                const isRunning = task.status === 'running' || task.status === 'in_progress'
                return (
                  <div
                    key={task.id}
                    className="flex items-start gap-2 text-[11px] px-2 py-1 rounded border"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}
                  >
                    {isDone ? (
                      <CheckCircle2 size={12} className="shrink-0 mt-0.5" style={{ color: 'var(--success)' }} />
                    ) : isRunning ? (
                      <Loader2 size={12} className="shrink-0 mt-0.5 animate-spin" style={{ color: 'var(--accent)' }} />
                    ) : (
                      <Circle size={12} className="shrink-0 mt-0.5" style={{ color: 'var(--text-muted)' }} />
                    )}
                    <span style={{ color: isDone ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                      {task.description}
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {hasSteps && steps!.map((s, i) => {
            const kind = s.kind || 'plan'
            const kindLabel = kind === 'plan' ? 'Plan' : kind === 'act' ? 'Act' : 'Observe'
            const dotColor = STEP_COLORS[kind] || 'var(--accent)'
            return (
              <div key={i} className="flex gap-2.5">
                <div className="flex flex-col items-center shrink-0">
                  <div
                    className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold"
                    style={{ backgroundColor: dotColor, color: 'var(--accent-fg)' }}
                  >
                    {s.step}
                  </div>
                  {i < steps!.length - 1 && (
                    <div className="w-px flex-1 mt-0.5" style={{ backgroundColor: 'var(--border)' }} />
                  )}
                </div>
                <div className="flex-1 min-w-0 pb-1">
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <span
                      className="text-[9px] font-medium px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--bg-primary)', color: dotColor, border: '1px solid var(--border)' }}
                    >
                      {kindLabel}
                    </span>
                    {kind === 'act' && s.depth > 0 && (
                      <span
                        className="text-[9px] px-1.5 py-0.5 rounded border"
                        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--warning)' }}
                      >
                        round {s.depth}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
                    {s.assistantText}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
