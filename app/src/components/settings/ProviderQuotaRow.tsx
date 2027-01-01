import { useEffect, useState } from 'react'
import { Activity } from 'lucide-react'
import { t } from '@/utils/i18n'

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

/**
 * Read-only display of real upstream rate-limit headers for a provider.
 * Renders nothing when upstream has not returned quota headers (never fabricates data).
 */
export default function ProviderQuotaRow({ providerId }: { providerId: number }) {
  const [quota, setQuota] = useState<ProviderQuota | null>(null)

  useEffect(() => {
    let alive = true
    window.electronAPI?.provider?.quota?.(providerId)
      .then((res) => {
        if (alive && res && Array.isArray(res.windows) && res.windows.length > 0) {
          setQuota(res)
        }
      })
      .catch(() => {})
    return () => { alive = false }
  }, [providerId])

  if (!quota || quota.windows.length === 0) return null

  return (
    <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono tabular-nums pt-0.5" style={{ color: 'var(--text-muted)' }}>
      <Activity size={11} className="shrink-0" />
      <span>{tr('models.quota.label', 'Quota')}</span>
      {quota.windows.map((w) => {
        const rem = w.remaining != null ? String(w.remaining) : '—'
        const lim = w.limit != null ? String(w.limit) : '—'
        const label = w.name === 'tokens'
          ? tr('models.quota.tok', 'tok {0}/{1}', rem, lim)
          : tr('models.quota.req', 'req {0}/{1}', rem, lim)
        return (
          <span
            key={w.name}
            className="px-1.5 py-0.5 rounded-[4px] border"
            style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', backgroundColor: 'var(--content-bg)' }}
            title={w.resetAt ? tr('models.quota.reset', 'reset {0}', w.resetAt) : undefined}
          >
            {label}
          </span>
        )
      })}
    </div>
  )
}
