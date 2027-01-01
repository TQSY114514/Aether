import { useState } from 'react'
import { ShieldCheck, Play } from 'lucide-react'
import { t } from '@/utils/i18n'
import { useStore } from '@/store'

type DryRunMode = 'plan' | 'ask' | 'act' | 'yolo'

interface DryRunResult {
  decision: string
  matchedRule: string | null
  reason: string
  hint: string | null
}

export default function PermissionRulesDryRun() {
  const currentSessionId = useStore((s) => s.currentSessionId)
  const [command, setCommand] = useState('')
  const [mode, setMode] = useState<DryRunMode>('ask')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<DryRunResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleCheck = async () => {
    const trimmed = command.trim()
    if (!trimmed || running) return
    setRunning(true)
    setError(null)
    try {
      const fn = window.electronAPI?.chat?.dryRunPermission
      if (typeof fn !== 'function') {
        setError(t('settings.permissions.dryrun_unavailable', 'Permission dry-run IPC is unavailable.'))
        return
      }
      const res = await fn({ command: trimmed, mode, sessionId: currentSessionId ?? undefined })
      setResult(res)
    } catch (err: any) {
      setError(err?.message || String(err))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div
      className="rounded-[10px] border p-4"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}
    >
      <div className="flex items-center gap-1.5 mb-1">
        <ShieldCheck size={15} style={{ color: 'var(--accent)' }} />
        <h2 className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          {t('settings.permissions.dryrun_title', 'Dry-Run Command Check')}
        </h2>
      </div>
      <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>
        {t('settings.permissions.dryrun_desc', 'Preview whether a shell command would be allowed, prompted, or denied under current rules and mode.')}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleCheck()
          }}
          placeholder={t('settings.permissions.dryrun_placeholder', 'e.g. npm test or rm -rf dist')}
          className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs rounded-[6px] border outline-none bg-[var(--bg-primary)] font-mono hover:border-[var(--text-muted)] focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none"
          style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
        />
        <select
          value={mode}
          onChange={(e) => setMode(e.target.value as DryRunMode)}
          aria-label={t('settings.permissions.dryrun_mode', 'Mode')}
          className="px-2 py-1.5 text-xs rounded-[6px] border outline-none bg-[var(--bg-primary)] focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none cursor-pointer"
          style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
        >
          <option value="plan">plan</option>
          <option value="ask">ask</option>
          <option value="act">act</option>
          <option value="yolo">yolo</option>
        </select>
        <button
          type="button"
          onClick={() => void handleCheck()}
          disabled={!command.trim() || running}
          className="flex items-center gap-1 px-3 py-1.5 text-xs rounded-[6px] font-medium hover:opacity-90 active:scale-[0.97] motion-reduce:scale-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none cursor-pointer"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          <Play size={12} />
          <span>{t('settings.permissions.dryrun_run', 'Check')}</span>
        </button>
      </div>

      {error && (
        <p className="mt-2.5 text-xs" style={{ color: 'var(--danger, var(--text-primary))' }}>
          {error}
        </p>
      )}

      {result && (
        <div
          className="mt-3 rounded-[6px] border p-2.5 text-xs space-y-1 font-mono"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span>{t('settings.permissions.dryrun_decision', 'Decision')}</span>
            <strong style={{ color: 'var(--text-primary)' }}>{result.decision}</strong>
          </div>
          {result.matchedRule && (
            <div className="text-[11px] break-all">
              {t('settings.permissions.dryrun_rule', 'Rule')}: {result.matchedRule}
            </div>
          )}
          {result.reason && (
            <div className="text-[11px] font-sans" style={{ color: 'var(--text-muted)' }}>
              {result.reason}
            </div>
          )}
          {result.hint && (
            <div className="text-[11px] font-sans" style={{ color: 'var(--text-secondary)' }}>
              {result.hint}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
