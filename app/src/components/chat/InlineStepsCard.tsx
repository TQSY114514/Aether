import { memo, useCallback } from 'react'
import { CheckCircle2, Circle, Pause, Play, FastForward, RotateCcw } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import {
  applyTodoStepWithRollback,
  deriveInlineStepsCardPermissions,
  deriveStepVisualState,
  type TodoItem,
} from './timelineHelpers'

type InlineStepsCardProps = {
  todos: TodoItem[]
  streaming?: boolean
  messageId?: number | null
  sessionId?: number | null
}

/**
 * Quiet bordered inline steps checklist rendered inside the assistant turn.
 * Shows completed, active (4-dot pulse), paused (when stream stops mid-step),
 * and pending states using theme CSS tokens only.
 */
function InlineStepsCard({ todos, streaming = false, messageId = null, sessionId = null }: InlineStepsCardProps) {
  const sendMessage = useStore((s) => s.sendMessage)
  const { isSessionStreaming, isHistorical, canMutate } = useStore(
    useShallow((s) =>
      deriveInlineStepsCardPermissions({
        streaming,
        sessionId,
        messageId,
        messages: s.messages,
        streamingBySession: s.streamingBySession,
        todosByMessage: s.todosByMessage,
      })
    )
  )

  const applyOptimisticStepUpdate = useCallback(
    async (
      idx: number,
      nextStatus: 'pending' | 'completed',
      ipcAction: (current: TodoItem) => Promise<boolean>
    ) => {
      if (!canMutate || messageId == null || sessionId == null) return
      await applyTodoStepWithRollback({
        sessionId,
        messageId,
        stepIndex: idx,
        nextStatus,
        todos,
        getTodosForMessage: (mid) => useStore.getState().todosByMessage[mid],
        setTodosForMessage: (mid, list) => {
          useStore.setState((s) => ({
            todosByMessage: { ...s.todosByMessage, [mid]: list },
          }))
        },
        ipcAction,
      })
    },
    [canMutate, todos, messageId, sessionId]
  )

  const handleToggleStep = useCallback(
    async (idx: number) => {
      const current = todos[idx]
      if (!current || sessionId == null) return
      const nextStatus: 'pending' | 'completed' = current.status === 'completed' ? 'pending' : 'completed'
      await applyOptimisticStepUpdate(idx, nextStatus, async () => {
        const api = window.electronAPI.planControl?.updateStep
        if (!api) return false
        const res = await api({ sessionId, stepIndex: idx, status: nextStatus })
        return Boolean(res && res.ok !== false)
      })
    },
    [todos, sessionId, applyOptimisticStepUpdate]
  )

  const handleSkipStep = useCallback(
    async (idx: number, e: React.MouseEvent) => {
      e.stopPropagation()
      if (sessionId == null) return
      await applyOptimisticStepUpdate(idx, 'completed', async (current) => {
        const skipApi = window.electronAPI.planControl?.skipStep
        const updateApi = window.electronAPI.planControl?.updateStep
        if (!skipApi || !updateApi) return false
        const stepId = String(current.id ?? idx + 1)
        const skipRes = await skipApi({ sessionId, stepId })
        if (skipRes && 'error' in skipRes && (skipRes as { error?: unknown }).error) return false
        const updateRes = await updateApi({ sessionId, stepIndex: idx, status: 'completed' })
        return Boolean(updateRes && updateRes.ok !== false)
      })
    },
    [sessionId, applyOptimisticStepUpdate]
  )

  const handleRetryStep = useCallback(
    async (idx: number, e: React.MouseEvent) => {
      e.stopPropagation()
      if (sessionId == null) return
      await applyOptimisticStepUpdate(idx, 'pending', async (current) => {
        const retryApi = window.electronAPI.planControl?.retryStep
        const updateApi = window.electronAPI.planControl?.updateStep
        if (!retryApi || !updateApi) return false
        const stepId = String(current.id ?? idx + 1)
        const retryRes = await retryApi({ sessionId, stepId })
        if (retryRes && 'error' in retryRes && (retryRes as { error?: unknown }).error) return false
        const updateRes = await updateApi({ sessionId, stepIndex: idx, status: 'pending' })
        return Boolean(updateRes && updateRes.ok !== false)
      })
    },
    [sessionId, applyOptimisticStepUpdate]
  )

  const handleExecuteNow = useCallback(
    async (idx: number, e: React.MouseEvent) => {
      e.stopPropagation()
      const item = todos[idx]
      if (!item || streaming || isSessionStreaming) return
      await sendMessage(`${t('chat.task_execute_prompt')}${item.content}`)
    },
    [todos, streaming, isSessionStreaming, sendMessage]
  )

  if (!todos || todos.length === 0) return null

  return (
    <div
      className="rounded-[10px] border px-3 py-2 my-1.5"
      style={{
        borderColor: 'var(--border)',
        backgroundColor: 'var(--content-bg)',
      }}
    >
      <div className="space-y-0.5">
        {todos.map((todo, i) => {
          const visualState = deriveStepVisualState(todo, streaming)
          const isCompleted = visualState === 'completed'
          const isActive = visualState === 'in_progress'
          const label = isActive && todo.activeForm ? todo.activeForm : todo.content

          return (
            <div
              key={todo.id != null ? String(todo.id) : i}
              className="group/step flex items-center justify-between gap-2 py-1 text-[13px] leading-[1.45]"
            >
              <button
                type="button"
                onClick={() => handleToggleStep(i)}
                disabled={!canMutate}
                title={canMutate ? t('chat.task_toggle_status') : undefined}
                className="flex items-start gap-2.5 min-w-0 flex-1 text-left rounded-[6px] px-1 py-0.5 -mx-1 hover:bg-[var(--bg-secondary)]/70 active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:cursor-default disabled:hover:bg-transparent disabled:active:opacity-100 transition-colors cursor-pointer"
              >
                <span className="w-4 h-4 flex items-center justify-center shrink-0 mt-[2px]">
                  {visualState === 'completed' ? (
                    <CheckCircle2 size={14} style={{ color: 'var(--text-muted)' }} />
                  ) : visualState === 'in_progress' ? (
                    <span className="aether-step-dots" style={{ color: 'var(--text-primary)' }} aria-hidden="true">
                      <span />
                      <span />
                      <span />
                      <span />
                    </span>
                  ) : visualState === 'paused' ? (
                    <Pause size={12} style={{ color: 'var(--text-muted)' }} />
                  ) : (
                    <Circle size={13} className="opacity-65" style={{ color: 'var(--text-muted)' }} />
                  )}
                </span>
                <span
                  className={`break-words select-text ${isActive ? 'font-medium' : ''}`}
                  style={{
                    color: isCompleted ? 'var(--text-muted)' : 'var(--text-primary)',
                  }}
                >
                  {label}
                </span>
              </button>

              <div className="flex items-center gap-1 opacity-0 group-hover/step:opacity-100 group-focus-within/step:opacity-100 transition-opacity shrink-0">
                {!isCompleted && !streaming && (
                  <button
                    type="button"
                    onClick={(e) => handleExecuteNow(i, e)}
                    disabled={isSessionStreaming}
                    title={t('chat.task_execute_now')}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[var(--bg-primary)] disabled:hover:text-[var(--text-secondary)] transition-colors cursor-pointer"
                  >
                    <Play size={10} />
                    <span>{t('chat.task_execute')}</span>
                  </button>
                )}
                {!isHistorical && (
                  !isCompleted ? (
                    <button
                      type="button"
                      onClick={(e) => handleSkipStep(i, e)}
                      disabled={!canMutate}
                      title={t('chat.task_skip_step')}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <FastForward size={10} />
                      <span>{t('chat.task_skip')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => handleRetryStep(i, e)}
                      disabled={!canMutate}
                      title={t('chat.task_retry_step')}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <RotateCcw size={10} />
                      <span>{t('chat.task_retry')}</span>
                    </button>
                  )
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default memo(InlineStepsCard)
