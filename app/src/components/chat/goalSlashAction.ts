import { useStore } from '@/store'
import { t } from '@/utils/i18n'

/** Execute `/goal <text | pause | resume | clear>` against dual-channel goal IPC. */
export async function runGoalSlashCommand(arg?: string): Promise<void> {
  const store = useStore.getState()
  const sid = store.currentSessionId
  if (!sid || !window.electronAPI?.goal) return
  const trimmed = String(arg || '').trim()
  const lower = trimmed.toLowerCase()
  if (!trimmed) {
    const res = await window.electronAPI.goal.get(sid)
    const g = res?.goal
    store.triggerToast(
      g && g.status !== 'cleared' && g.objective
        ? `[${g.status}] ${g.objective}`
        : t('slash.goal_none', 'No active goal for this session.'),
      'info'
    )
    return
  }
  if (lower === 'pause') {
    await window.electronAPI.goal.pause(sid)
    store.triggerToast(t('slash.goal_paused', 'Goal paused and active turn stopped.'), 'info')
    return
  }
  if (lower === 'clear') {
    await window.electronAPI.goal.clear(sid)
    store.triggerToast(t('slash.goal_cleared', 'Goal cleared and active turn stopped.'), 'info')
    return
  }
  if (lower === 'resume') {
    const res = await window.electronAPI.goal.resume(sid)
    if (res?.disabled) {
      store.triggerToast(t('slash.goal_disabled', 'Enable the agent.goalControl feature flag in Settings first.'), 'warning')
      return
    }
    if (res?.ok) store.triggerToast(t('slash.goal_resumed', 'Goal resumed.'), 'success')
    return
  }
  const res = await window.electronAPI.goal.set({ sessionId: sid, objective: trimmed })
  if (res?.disabled) {
    store.triggerToast(t('slash.goal_disabled', 'Enable the agent.goalControl feature flag in Settings first.'), 'warning')
    return
  }
  if (res?.ok) store.triggerToast(t('slash.goal_set', trimmed), 'success')
}
