import { useState, useEffect } from 'react'
import { Brain, Sparkles, RefreshCw, Plus, Trash2, RotateCcw } from 'lucide-react'
import { t } from '@/utils/i18n'
import { showToast } from '@/components/ui/feedback'
import MemoryPage from '@/pages/MemoryPage'

interface SkillDraftItem {
  id: number
  projectScope: string
  skillName: string
  version: number
  versionCount: number
  status: string
  body: string
  evidencePassed: boolean
  hadRedaction: boolean
  createdAt: string
}

export default function MemoryEvolutionDomain() {
  const [autoMemory, setAutoMemory] = useState(true)
  const [strategyStats, setStrategyStats] = useState<{ total: number; chars: number; maxChars: number; entries: any[]; pendingTraces?: number } | null>(null)
  const [newRule, setNewRule] = useState('')
  const [reflecting, setReflecting] = useState(false)
  const [section, setSection] = useState<'evolution' | 'store'>('evolution')
  const [dreamRuns, setDreamRuns] = useState<Array<{ id: string; timestamp: string; workspace: string | null; candidateCount: number; rolledBack?: boolean }>>([])
  const [rollingBackId, setRollingBackId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<SkillDraftItem[]>([])

  const loadDreamHistory = async () => {
    try {
      const res = await window.electronAPI?.memory?.dreamHistory?.()
      if (res?.ok && Array.isArray(res.runs)) setDreamRuns(res.runs)
    } catch {}
  }

  const loadDrafts = async () => {
    try {
      const rows = await window.electronAPI?.skills?.drafts?.list?.()
      setDrafts(Array.isArray(rows) ? rows : [])
    } catch {}
  }

  const handleDreamRollback = async (runId: string) => {
    setRollingBackId(runId)
    try {
      const res = await window.electronAPI?.memory?.dreamRollback?.(runId)
      if (res && res.ok === false) showToast(res.error || 'Rollback failed', { type: 'error' })
      await loadDreamHistory()
    } catch (e: any) {
      showToast(e?.message || 'Rollback failed', { type: 'error' })
    } finally {
      setRollingBackId(null)
    }
  }

  const loadStrategy = async () => {
    try {
      const res = await window.electronAPI?.evolution?.strategy?.get?.()
      if (res) {
        setStrategyStats({
          total: res.count || (res.entries?.length ?? 0),
          chars: res.chars || 0,
          maxChars: res.maxChars || 2200,
          entries: res.entries || [],
          pendingTraces: (res as any).learning?.pendingTraces ?? 0,
        })
      }
    } catch {}
  }

  useEffect(() => {
    try {
      window.electronAPI?.settings?.get?.('auto_memory_enabled')
        .then((v) => setAutoMemory(v !== '0'))
        .catch(() => {})
    } catch {}
    void loadStrategy()
    void loadDreamHistory()
    void loadDrafts()
  }, [])

  const handleToggleAutoMemory = async (next: boolean) => {
    setAutoMemory(next)
    try {
      await window.electronAPI?.settings?.set?.('auto_memory_enabled', next ? '1' : '0')
    } catch {}
  }

  const handleManualReflect = async () => {
    setReflecting(true)
    try {
      await window.electronAPI?.evolution?.strategy?.reflectNow?.()
      await loadStrategy()
    } catch (e: any) {
      showToast(e?.message || 'Reflect failed', { type: 'error' })
    } finally {
      setReflecting(false)
    }
  }

  const handleAddRule = async () => {
    const text = newRule.trim()
    if (!text) return
    const res = await window.electronAPI?.evolution?.strategy?.add?.(text)
    if (res?.ok) {
      setNewRule('')
      await loadStrategy()
    } else {
      showToast(res?.reason || 'Failed to add rule', { type: 'error' })
    }
  }

  const handleRemoveRule = async (id: number) => {
    const res = await window.electronAPI?.evolution?.strategy?.remove?.(id)
    if (res?.ok) await loadStrategy()
    else showToast(res?.reason || 'Failed to remove rule', { type: 'error' })
  }

  const handleDraftAction = async (draft: SkillDraftItem, action: 'enable' | 'disable' | 'rollback') => {
    const api = window.electronAPI?.skills?.drafts
    if (!api) return
    const res = action === 'enable'
      ? await api.enable({ projectScope: draft.projectScope, skillName: draft.skillName, userApproved: true })
      : action === 'disable'
        ? await api.disable({ projectScope: draft.projectScope, skillName: draft.skillName })
        : await api.rollback({ projectScope: draft.projectScope, skillName: draft.skillName })
    if (res?.ok) await loadDrafts()
    else showToast(res?.error || `${action} failed`, { type: 'error' })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5 border-b pb-2.5" style={{ borderColor: 'var(--border)' }}>
        <button
          type="button"
          onClick={() => setSection('evolution')}
          aria-pressed={section === 'evolution'}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border font-medium transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          style={
            section === 'evolution'
              ? { borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }
              : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
          }
        >
          <Sparkles size={13} style={section === 'evolution' ? { color: 'var(--accent)' } : undefined} />
          <span>{t('settings.memory.evolution_tab', 'Auto-Memory & Strategy')}</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('store')}
          aria-pressed={section === 'store'}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border font-medium transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          style={
            section === 'store'
              ? { borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }
              : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
          }
        >
          <Brain size={13} style={section === 'store' ? { color: 'var(--accent)' } : undefined} />
          <span>{t('sidebar.nav.memory', 'Memory Store')}</span>
        </button>
      </div>

      {section === 'store' ? (
        <MemoryPage embedded />
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium mb-0.5" style={{ color: 'var(--text-primary)' }}>
                  {t('settings.auto_memory', 'Auto-Memory Extraction (AutoMemory)')}
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t('settings.auto_memory_desc', 'Automatically extract technical preferences and project conventions into SQLite FTS5 and inject relevant hits into context.')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoMemory}
                onClick={() => handleToggleAutoMemory(!autoMemory)}
                className="relative w-10 h-5 rounded-full transition-colors motion-reduce:transition-none shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                style={{ backgroundColor: autoMemory ? 'var(--accent)' : 'var(--border)' }}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full transition-transform motion-reduce:transition-none shadow-sm ${autoMemory ? 'translate-x-5' : 'translate-x-0'}`}
                  style={{ backgroundColor: autoMemory ? 'var(--accent-fg)' : 'var(--toggle-knob, var(--elevated-bg))' }}
                />
              </button>
            </div>
          </div>

          <div className="rounded-lg border p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5">
                <Sparkles size={15} style={{ color: 'var(--accent)' }} />
                <h2 className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('settings.self_evolution', 'Self-Evolving Strategy (STRATEGY.md)')}
                </h2>
              </div>
              <button
                type="button"
                onClick={handleManualReflect}
                disabled={reflecting}
                className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-md border font-medium hover:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none disabled:opacity-50 cursor-pointer active:scale-[0.98]"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
              >
                <RefreshCw size={12} className={reflecting ? 'animate-spin' : ''} />
                <span>{reflecting ? t('settings.strategy.reflecting', 'Reflecting...') : t('settings.strategy.reflect_now', 'Reflect Now')}</span>
              </button>
            </div>
            <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>
              {t('settings.strategy.desc', 'Distills actionable engineering rules from execution traces during idle time and injects bounded strategies into the system prompt.')}
            </p>

            <div className="flex items-center gap-2 mb-3">
              <input
                type="text"
                value={newRule}
                onChange={(e) => setNewRule(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') { e.preventDefault(); void handleAddRule() }
                }}
                placeholder="Add strategy rule..."
                className="flex-1 px-2.5 py-1.5 text-xs rounded border outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
              />
              <button
                type="button"
                onClick={() => void handleAddRule()}
                disabled={!newRule.trim()}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs rounded font-medium disabled:opacity-40 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                <Plus size={12} />
                <span>{t('models.add_model', 'Add')}</span>
              </button>
            </div>

            {strategyStats && (
              <div className="rounded border p-3 text-xs space-y-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <span>
                    {t('settings.strategy.active_count', 'Active rules')}: <strong className="font-mono text-[var(--text-primary)]">{strategyStats.total}</strong> · <span className="font-mono tabular-nums">{strategyStats.chars}/{strategyStats.maxChars} chars</span>
                  </span>
                  <span>
                    {t('settings.strategy.pending_traces', 'Pending traces')}: <strong className="font-mono text-[var(--text-primary)]">{strategyStats.pendingTraces ?? 0}</strong>
                  </span>
                </div>

                {strategyStats.entries && strategyStats.entries.length > 0 ? (
                  <div className="space-y-1.5 pt-1 max-h-60 overflow-y-auto pr-1">
                    {strategyStats.entries.map((entry: any, i: number) => (
                      <div key={entry?.id ?? i} className="flex items-start justify-between gap-2 p-2 rounded border text-[11px] font-mono" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-secondary)' }}>
                        <span className="min-w-0 break-words">{typeof entry === 'string' ? entry : entry.rule || entry.text || JSON.stringify(entry)}</span>
                        {entry?.id != null && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveRule(entry.id)}
                            aria-label={t('settings.drafts.remove_rule')}
                            className="p-0.5 rounded hover:bg-[var(--bg-secondary)] active:scale-95 motion-reduce:scale-100 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] py-2 text-center" style={{ color: 'var(--text-muted)' }}>
                    {t('settings.strategy.empty')}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="rounded-lg border p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('settings.drafts.title')} ({drafts.length})
              </h2>
              <button
                type="button"
                onClick={() => void loadDrafts()}
                aria-label={t('common.refresh')}
                className="p-1 rounded border hover:bg-[var(--bg-secondary)] active:scale-95 motion-reduce:scale-100 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                <RefreshCw size={12} />
              </button>
            </div>
            {drafts.length === 0 ? (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('settings.drafts.empty')}</p>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {drafts.map((d) => (
                  <div key={d.id} className="flex items-center justify-between gap-2 px-2.5 py-2 rounded border text-xs" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] truncate" style={{ color: 'var(--text-primary)' }}>
                        {d.skillName} <span style={{ color: 'var(--text-muted)' }}>v{d.version} · {d.status}</span>
                      </div>
                      <div className="text-[10px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                        {d.projectScope}{d.hadRedaction ? t('settings.drafts.redacted') : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {d.status !== 'enabled' && d.status !== 'shared' ? (
                        <button
                          type="button"
                          onClick={() => void handleDraftAction(d, 'enable')}
                          className="px-2 py-0.5 text-[10px] rounded border cursor-pointer transition-colors motion-reduce:transition-none hover:bg-[var(--accent-subtle,var(--bg-secondary))] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.98] motion-reduce:scale-100 disabled:opacity-45 disabled:cursor-not-allowed"
                          style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
                        >
                          {t('settings.drafts.enable')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleDraftAction(d, 'disable')}
                          className="px-2 py-0.5 text-[10px] rounded border cursor-pointer transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.98] motion-reduce:scale-100 disabled:opacity-45 disabled:cursor-not-allowed"
                          style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                        >
                          {t('settings.drafts.disable')}
                        </button>
                      )}
                      {d.versionCount > 1 && (
                        <button
                          type="button"
                          onClick={() => void handleDraftAction(d, 'rollback')}
                          aria-label={t('settings.drafts.rollback')}
                          className="p-1 rounded border hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-95 motion-reduce:scale-100 motion-reduce:transition-none disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                        >
                          <RotateCcw size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <h2 className="text-sm font-medium mb-1" style={{ color: 'var(--text-primary)' }}>
              {t('settings.dream.history_title')}
            </h2>
            <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>
              {t('settings.dream.history_desc')}
            </p>
            {dreamRuns.length === 0 ? (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('settings.dream.history_empty')}
              </p>
            ) : (
              <div className="space-y-1.5">
                {dreamRuns.map((run) => (
                  <div
                    key={run.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded border text-xs"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] truncate" style={{ color: 'var(--text-primary)' }}>
                        {run.workspace || t('settings.drafts.global')} ({run.candidateCount})
                      </div>
                      <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                        {run.timestamp}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(run.rolledBack) || rollingBackId === run.id}
                      onClick={() => void handleDreamRollback(run.id)}
                      className="px-2 py-1 text-[11px] rounded border hover:bg-[var(--bg-secondary)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                    >
                      {run.rolledBack ? t('settings.dream.rolled_back', 'Rolled back') : t('settings.dream.rollback', 'Rollback')}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
