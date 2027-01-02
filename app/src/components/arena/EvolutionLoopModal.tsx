import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { GitBranch, Play, X } from 'lucide-react'
import { t } from '@/utils/i18n'
import { useStore } from '@/store'

interface EvolutionLoopModalProps {
  open: boolean
  initialGoal?: string
  onClose: () => void
}

export default function EvolutionLoopModal({ open, initialGoal = '', onClose }: EvolutionLoopModalProps) {
  const currentSessionId = useStore((s) => s.currentSessionId)
  const launchedSessionIdRef = useRef<number | null>(null)
  const allModels = useStore((s) => s.allModels)
  const [goal, setGoal] = useState(initialGoal)
  const [verifyCommand, setVerifyCommand] = useState('')
  const [inferredOptions, setInferredOptions] = useState<string[]>([])
  const [spendCapUsd, setSpendCapUsd] = useState('1.00')
  const [selectedModels, setSelectedModels] = useState<string[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setGoal(initialGoal)
    setResult(null)
    setError(null)
    setConfirmed(false)
    window.electronAPI?.arena?.inferVerify?.({ sessionId: currentSessionId ?? undefined })
      .then((res) => {
        if (res?.ok && Array.isArray(res.commands)) {
          const cmds = res.commands.map((c: any) => String(c.command || '')).filter(Boolean)
          setInferredOptions(cmds)
          if (cmds.length > 0) setVerifyCommand((prev) => prev || cmds[0])
        }
      })
      .catch(() => {})
  }, [open, initialGoal, currentSessionId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const toggleModel = (name: string) => {
    setSelectedModels((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]))
  }

  const handleRun = async () => {
    if (!confirmed || !goal.trim() || running) return
    const cap = Number(spendCapUsd)
    if (!Number.isFinite(cap) || cap <= 0) {
      setError(t('evolve.invalid_cap', 'Spend cap must be greater than 0.'))
      return
    }
    launchedSessionIdRef.current = currentSessionId ?? null
    setRunning(true)
    setError(null)
    setResult(null)
    try {
      const res = await window.electronAPI?.arena?.runEvolution?.({
        sessionId: launchedSessionIdRef.current ?? undefined,
        goal: goal.trim(),
        verifyCommand: verifyCommand.trim() || undefined,
        spendCapUsd: cap,
        allowedModels: selectedModels.length > 0 ? selectedModels : undefined,
        confirmed: true,
      })
      if (!res?.ok) {
        setError(res?.disabled
          ? t('evolve.flag_disabled', 'Enable "Evolution Loop" in Settings > Feature Flags to run.')
          : (res?.error || t('evolve.failed', 'Evolution loop failed.')))
      } else {
        setResult(res)
      }
    } catch (err: any) {
      setError(err?.message || String(err))
    } finally {
      setRunning(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center p-4 animate-backdrop-fade motion-reduce:animate-none"
      style={{ zIndex: 'var(--z-modal, 200)', backgroundColor: 'rgba(0,0,0,0.45)' }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      role="dialog"
      aria-modal="true"
      aria-label={t('evolve.title', 'Evolution Loop')}
    >
      <div
        className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-[10px] border p-4 shadow-lg space-y-3 animate-modal-enter motion-reduce:animate-none"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-primary)' }}
      >
        <div className="flex items-center justify-between pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2">
            <GitBranch size={16} style={{ color: 'var(--accent)' }} />
            <h2 className="text-sm font-medium">{t('evolve.title', 'Evolution Loop')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="p-1 rounded hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        <label className="block space-y-1">
          <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('evolve.goal', 'Goal')}</span>
          <textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            rows={2}
            placeholder={t('evolve.goal_placeholder', 'Describe the minimal change and verification target')}
            className="w-full px-2.5 py-1.5 text-xs rounded-[6px] border outline-none bg-[var(--bg-primary)] focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('evolve.verify_cmd', 'Verify Command')}</span>
            <input
              value={verifyCommand}
              onChange={(e) => setVerifyCommand(e.target.value)}
              placeholder={inferredOptions[0] || 'npm test'}
              className="w-full px-2.5 py-1.5 text-xs rounded-[6px] border outline-none bg-[var(--bg-primary)] font-mono focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('evolve.spend_cap', 'Spend Cap (USD)')}</span>
            <input
              type="number"
              min="0.05"
              step="0.05"
              value={spendCapUsd}
              onChange={(e) => setSpendCapUsd(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs rounded-[6px] border outline-none bg-[var(--bg-primary)] font-mono tabular-nums focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
          </label>
        </div>

        {allModels.length > 0 && (
          <div className="space-y-1">
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('evolve.allowed_models', 'Allowed Models (optional filter)')}</span>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {allModels.slice(0, 12).map((m) => {
                const active = selectedModels.includes(m.model_name)
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggleModel(m.model_name)}
                    aria-pressed={active}
                    className="px-2 py-0.5 text-[11px] font-mono rounded border transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                    style={
                      active
                        ? { borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }
                        : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
                    }
                  >
                    {m.display_name || m.model_name}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <label className="flex items-start gap-2 text-xs pt-1 cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5"
          />
          <span>{t('evolve.confirm_label', 'I confirm running parallel candidates up to the spend cap above (hard stop at 100%).')}</span>
        </label>

        {error && (
          <p className="text-xs" style={{ color: 'var(--error)' }}>{error}</p>
        )}

        {result && (
          <div
            className="rounded-[6px] border p-2.5 text-xs space-y-1 font-mono"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}
          >
            <div>{t('evolve.result.run_id', result.runId)}</div>
            <div>{t('evolve.result.winner', result.winner ? (result.winner.modelName || result.winner.candidateId) : t('evolve.result.none'))}</div>
            <div>{t('evolve.result.archived_refs', String(Array.isArray(result.archivedRefs) ? result.archivedRefs.length : 0))}</div>
            {result.spentUsd != null && (
              <div>
                {t('evolve.result.spent', Number(result.spentUsd).toFixed(4))}
                {result.spendUnknown ? ` ${t('evolve.spend_unknown')}` : (result.spendCapHit ? t('evolve.result.cap_reached') : '')}
                {result.aborted ? t('evolve.result.stopped') : ''}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
          {running && (
            <button
              type="button"
              onClick={() => { void window.electronAPI?.arena?.stopEvolution?.(launchedSessionIdRef.current ?? null) }}
              className="px-3 py-1.5 text-xs rounded-[6px] border cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--error)]"
              style={{ borderColor: 'var(--error)', color: 'var(--error)' }}
            >
              {t('arena.stop_battle', 'Stop')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-[6px] border hover:bg-[var(--bg-secondary)] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
          >
            {t('common.close', 'Close')}
          </button>
          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={!confirmed || !goal.trim() || running}
            className="flex items-center gap-1 px-3 py-1.5 text-xs rounded-[6px] font-medium hover:opacity-90 active:scale-[0.97] motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            <Play size={12} />
            <span>{running ? t('evolve.running', 'Running...') : t('evolve.launch', 'Launch')}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
