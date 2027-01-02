import { useState, useEffect } from 'react'
import { useStore } from '@/store'
import { Clock, Save, Check } from 'lucide-react'
import { t } from '@/utils/i18n'
import AgentSettings from '@/components/settings/AgentSettings'
import PermissionRulesSettings from '@/components/settings/PermissionRulesSettings'
import PermissionRulesDryRun from '@/components/settings/PermissionRulesDryRun'
import AdvancedSettings from '@/components/settings/AdvancedSettings'

export default function AgentRuntimeDomain() {
  const fallbackTimeout = useStore((s) => s.fallbackTimeout)
  const setFallbackTimeout = useStore((s) => s.setFallbackTimeout)
  const sessionBudgetUsd = useStore((s) => s.sessionBudgetUsd)
  const setSessionBudgetUsd = useStore((s) => s.setSessionBudgetUsd)

  const [savedTimeout, setSavedTimeout] = useState(false)
  const [savedBudget, setSavedBudget] = useState(false)
  const [localTimeout, setLocalTimeout] = useState(String(fallbackTimeout))
  const [localBudget, setLocalBudget] = useState(String(sessionBudgetUsd))

  useEffect(() => { setLocalTimeout(String(fallbackTimeout)) }, [fallbackTimeout])
  useEffect(() => { setLocalBudget(String(sessionBudgetUsd)) }, [sessionBudgetUsd])

  const handleSaveTimeout = async () => {
    const ms = parseInt(localTimeout, 10)
    if (ms >= 5000 && ms <= 600000) {
      await setFallbackTimeout(ms)
      setSavedTimeout(true)
      setTimeout(() => setSavedTimeout(false), 2000)
    }
  }

  const handleSaveBudget = async () => {
    const v = parseFloat(localBudget)
    if (!isNaN(v) && v >= 0) {
      await setSessionBudgetUsd(v)
      setSavedBudget(true)
      setTimeout(() => setSavedBudget(false), 2000)
    }
  }

  return (
    <div className="space-y-4">
      {/* Core Agent Execution & Workspace Settings */}
      <AgentSettings />

      {/* Advanced per-tool permission rules & dry-run (collapsed by default — most users stick to Ask/Auto/Plan modes) */}
      <details
        className="group rounded-[10px] border"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}
      >
        <summary
          className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-medium select-none rounded-[10px] hover:bg-[var(--bg-secondary)] active:opacity-80 transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <span>{t('settings.permissions.advanced_toggle')}</span>
          <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
            {t('settings.permissions.advanced_hint')}
          </span>
        </summary>
        <div className="space-y-4 px-4 pb-4 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
          <PermissionRulesSettings />
          <PermissionRulesDryRun />
        </div>
      </details>

      {/* Timeouts & Session Budget Limits */}
      <div className="rounded-[10px] border p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
        <div className="flex items-center gap-1.5 mb-1">
          <Clock size={15} style={{ color: 'var(--accent)' }} />
          <h2 className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
            {t('settings.advanced', '限额与超时控制')}
          </h2>
        </div>
        <p className="text-xs mb-4" style={{ color: 'var(--text-secondary)' }}>
          {t('settings.agent.session_budget_desc')}
        </p>
        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('settings.advanced.timeout')}
              </span>
              <div className="flex items-center gap-2">
                <input
                  value={localTimeout}
                  onChange={(e) => setLocalTimeout(e.target.value)}
                  type="number"
                  min="5000"
                  max="600000"
                  step="5000"
                  className="w-24 px-2 py-1 text-xs rounded-[6px] border outline-none hover:border-[var(--text-muted)] focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed bg-[var(--bg-primary)] text-right font-mono tabular-nums transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  onClick={handleSaveTimeout}
                  className="flex items-center gap-1 px-3 py-1 text-xs rounded-[6px] font-medium text-[var(--accent-fg)] hover:opacity-90 active:scale-[0.97] motion-reduce:scale-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--content-bg)] disabled:opacity-45 disabled:cursor-not-allowed transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  {savedTimeout ? <Check size={12} /> : <Save size={12} />}
                  {savedTimeout ? t('settings.advanced.saved') : t('settings.advanced.save')}
                </button>
              </div>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('settings.advanced.timeout_desc')}
            </p>
          </div>

          <div className="pt-3 border-t" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('settings.advanced.budget')}
              </span>
              <div className="flex items-center gap-2">
                <input
                  value={localBudget}
                  onChange={(e) => setLocalBudget(e.target.value)}
                  type="number"
                  min="0"
                  step="0.01"
                  className="w-24 px-2 py-1 text-xs rounded-[6px] border outline-none hover:border-[var(--text-muted)] focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed bg-[var(--bg-primary)] text-right font-mono tabular-nums transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  onClick={handleSaveBudget}
                  className="flex items-center gap-1 px-3 py-1 text-xs rounded-[6px] font-medium text-[var(--accent-fg)] hover:opacity-90 active:scale-[0.97] motion-reduce:scale-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--content-bg)] disabled:opacity-45 disabled:cursor-not-allowed transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  {savedBudget ? <Check size={12} /> : <Save size={12} />}
                  {savedBudget ? t('settings.advanced.saved') : t('settings.advanced.save')}
                </button>
              </div>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('settings.advanced.budget_desc')}
            </p>
          </div>
        </div>
      </div>

      {/* Advanced Agent Engine Settings (Generation params & Titles) */}
      <AdvancedSettings />
    </div>
  )
}
