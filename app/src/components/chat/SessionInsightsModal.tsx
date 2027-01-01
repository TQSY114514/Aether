import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Activity, Copy, X } from 'lucide-react'
import { t } from '@/utils/i18n'
import { useStore } from '@/store'

interface InsightsPayload {
  ok: boolean
  disabled?: boolean
  size?: string
  metrics?: Record<string, number>
  findings?: { kind: string; severity: string; detail: string }[]
  suggestions?: string[]
  improvedPromptDraft?: string
  error?: string
}

interface SessionInsightsModalProps {
  open: boolean
  sessionId: number | null
  onClose: () => void
}

export default function SessionInsightsModal({ open, sessionId, onClose }: SessionInsightsModalProps) {
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<InsightsPayload | null>(null)

  useEffect(() => {
    if (!open || sessionId == null) return
    let cancelled = false
    setLoading(true)
    window.electronAPI?.session?.insights?.(sessionId)
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .catch((err) => {
        if (!cancelled) setData({ ok: false, error: err?.message || String(err) })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, sessionId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const copyDraft = async () => {
    const draft = data?.improvedPromptDraft || ''
    if (!draft) return
    try {
      await window.electronAPI?.system?.clipboardWrite?.(draft)
      useStore.getState().triggerToast(t('insights.copied', 'Copied improved prompt draft'), 'success')
    } catch {}
  }

  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center p-4"
      style={{ zIndex: 'var(--z-modal, 200)', backgroundColor: 'rgba(0,0,0,0.45)' }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      role="dialog"
      aria-modal="true"
      aria-label={t('insights.title', 'Session Insights')}
    >
      <div
        className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-[10px] border p-4 shadow-lg space-y-4"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-primary)' }}
      >
        <div className="flex items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2">
            <Activity size={16} style={{ color: 'var(--accent)' }} />
            <h2 className="text-sm font-medium">{t('insights.title', 'Session Insights')}</h2>
            {data?.size && (
              <span
                className="px-1.5 py-0.5 text-[11px] font-mono rounded border"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
              >
                {data.size}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="p-1 rounded hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        {loading && (
          <p className="text-xs py-6 text-center" style={{ color: 'var(--text-muted)' }}>
            {t('insights.loading', 'Analyzing session...')}
          </p>
        )}

        {!loading && data && !data.ok && (
          <div
            className="rounded-[6px] border p-3 text-xs"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}
          >
            {data.disabled
              ? t('insights.flag_disabled', 'Enable "Session Insights" in Settings > Feature Flags to use this panel.')
              : (data.error || t('insights.failed', 'Failed to compute session insights.'))}
          </div>
        )}

        {!loading && data?.ok && (
          <div className="space-y-4">
            {data.metrics && (
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-[6px] border p-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('insights.messages', 'Messages')}</div>
                  <div className="font-mono tabular-nums font-medium">{data.metrics.messageCount ?? 0}</div>
                </div>
                <div className="rounded-[6px] border p-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('insights.tool_calls', 'Tool Calls')}</div>
                  <div className="font-mono tabular-nums font-medium">{data.metrics.toolCalls ?? 0}</div>
                </div>
                <div className="rounded-[6px] border p-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('insights.success_rate', 'Success Rate')}</div>
                  <div className="font-mono tabular-nums font-medium">{Math.round((data.metrics.toolSuccessRate ?? 1) * 100)}%</div>
                </div>
              </div>
            )}

            {Array.isArray(data.findings) && data.findings.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('insights.findings', 'Friction Diagnostics')}
                </h3>
                {data.findings.map((f, i) => (
                  <div
                    key={i}
                    className="rounded-[6px] border p-2 text-xs"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}
                  >
                    <span className="font-mono text-[11px] uppercase mr-2" style={{ color: 'var(--accent)' }}>{f.severity}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>{f.detail}</span>
                  </div>
                ))}
              </div>
            )}

            {Array.isArray(data.suggestions) && data.suggestions.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-xs font-medium">{t('insights.suggestions', 'Suggestions')}</h3>
                <ul className="list-disc pl-4 text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
                  {data.suggestions.map((s, i) => <li key={i}>{s}</li>)}
                </ul>
              </div>
            )}

            {data.improvedPromptDraft && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-medium">{t('insights.prompt_draft', 'Improved Opening Prompt Draft')}</h3>
                  <button
                    type="button"
                    onClick={() => void copyDraft()}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] rounded border hover:bg-[var(--bg-secondary)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                  >
                    <Copy size={11} />
                    <span>{t('insights.copy', 'Copy')}</span>
                  </button>
                </div>
                <pre
                  className="rounded-[6px] border p-2.5 text-[11px] font-mono whitespace-pre-wrap"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}
                >
                  {data.improvedPromptDraft}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
