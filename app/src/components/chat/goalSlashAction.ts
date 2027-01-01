import { useStore } from '@/store'
import { t } from '@/utils/i18n'

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

/** Execute `/goal <text | pause | resume | clear>` against dual-channel goal IPC. */
export async function runGoalSlashCommand(arg?: string): Promise<void> {
  const store = useStore.getState()
  if (!window.electronAPI?.goal) return
  let sid = store.currentSessionId
  const trimmed = String(arg || '').trim()
  const lower = trimmed.toLowerCase()

  try {
    if (!trimmed) {
      if (!sid) {
        store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'info')
        return
      }
      const res = await window.electronAPI.goal.get(sid)
      const g = res?.goal
      if (g && g.status !== 'cleared' && g.objective) {
        const label = g.status === 'paused'
          ? tr('goal.label_paused', 'Goal Paused')
          : tr('goal.label_active', 'Goal Active')
        store.triggerToast(`[${label}] ${g.objective}`, 'info')
      } else {
        store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'info')
      }
      return
    }

    if (lower === 'pause') {
      if (!sid) { store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'info'); return }
      const res = await window.electronAPI.goal.pause(sid)
      if (res?.ok) store.triggerToast(tr('slash.goal_paused', 'Goal paused and active turn stopped.'), 'info')
      else store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'warning')
      return
    }
    if (lower === 'clear') {
      if (!sid) { store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'info'); return }
      const res = await window.electronAPI.goal.clear(sid)
      if (res?.ok) store.triggerToast(tr('slash.goal_cleared', 'Goal cleared and active turn stopped.'), 'info')
      else store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'warning')
      return
    }
    if (lower === 'resume') {
      if (!sid) { store.triggerToast(tr('slash.goal_none', 'No active goal for this session.'), 'info'); return }
      const res = await window.electronAPI.goal.resume(sid)
      if (res?.disabled) {
        store.triggerToast(tr('slash.goal_disabled', 'Enable the agent.goalControl feature flag in Settings first.'), 'warning')
      } else if (res?.ok) {
        store.triggerToast(tr('slash.goal_resumed', 'Goal resumed.'), 'success')
      } else {
        store.triggerToast(res?.error || tr('slash.goal_none', 'No active goal for this session.'), 'warning')
      }
      return
    }

    // Create a session if /goal <objective> is submitted from the empty chat screen.
    if (!sid && typeof store.createSession === 'function') {
      sid = await store.createSession()
    }
    if (!sid) {
      store.triggerToast(tr('chat.error.no_session', 'Please create or select a session first.'), 'warning')
      return
    }
    const res = await window.electronAPI.goal.set({ sessionId: sid, objective: trimmed })
    if (res?.disabled) {
      store.triggerToast(tr('slash.goal_disabled', 'Enable the agent.goalControl feature flag in Settings first.'), 'warning')
    } else if (res?.ok && res.goal) {
      store.triggerToast(tr('slash.goal_set', 'Goal set: {0}', res.goal.objective), 'success')
    } else if (res?.error) {
      store.triggerToast(res.error, 'error')
    }
  } catch (err: any) {
    store.triggerToast(err?.message || String(err), 'error')
  }
}
