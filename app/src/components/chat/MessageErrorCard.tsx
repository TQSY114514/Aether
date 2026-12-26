import { useState, useMemo } from 'react'
import { AlertCircle, ChevronRight, RefreshCw } from 'lucide-react'
import { t } from '@/utils/i18n'

export interface ParsedErrorInfo {
  headline: string
  statusBadge: string | null
  raw: string
  hint: string | null
}

/** Extract a concise, human-readable message from raw adapter/JSON error strings. */
export function parseErrorMessage(raw: string): ParsedErrorInfo {
  const trimmed = String(raw || '').trim()
  const unwrapped = trimmed.replace(/^\[agent error:\s*/i, '').replace(/\]$/, '').trim()
  const httpMatch = unwrapped.match(/HTTP\s+(\d{3})/i)
  const statusCode = httpMatch ? httpMatch[1] : null

  let headline = unwrapped
  const jsonStart = unwrapped.indexOf('{')
  if (jsonStart >= 0) {
    const candidate = unwrapped.slice(jsonStart)
    try {
      const parsed = JSON.parse(candidate) as { error?: { message?: string } | string; message?: string }
      const msg =
        (typeof parsed?.error === 'object' && parsed.error?.message) ||
        (typeof parsed?.error === 'string' && parsed.error) ||
        parsed?.message
      if (msg) headline = String(msg).trim()
    } catch {
      const msgMatch = candidate.match(/"message"\s*:\s*"((?:\\.|[^"\\])*)/)
      if (msgMatch?.[1]) {
        try {
          headline = JSON.parse(`"${msgMatch[1]}"`).trim()
        } catch {
          headline = msgMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim()
        }
      }
    }
  }

  let hint: string | null = null
  if (/no available channel|get_channel_fail/i.test(unwrapped)) {
    hint = t('chat.error.hint_channel', '中转上游暂无可用通道，可稍后重试或切换直连模型。')
  } else if (/insufficient_quota|quota[_ ]exceeded|billing/i.test(unwrapped)) {
    hint = null
  } else if (statusCode === '429' || /rate[_ ]?limit/i.test(unwrapped)) {
    hint = t('chat.error.hint_rate_limit', '请求频率受限，稍等片刻后重试。')
  } else if (statusCode && Number(statusCode) >= 500) {
    hint = t('chat.error.hint_upstream', '上游服务临时异常，通常重试即可恢复。')
  } else if (/insufficient tool messages|tool_call_id/i.test(unwrapped)) {
    hint = t('chat.error.hint_tool_pairing', '工具消息配对异常，可点击重试继续。')
  }

  return {
    headline: headline || t('chat.error_short'),
    statusBadge: statusCode ? `HTTP ${statusCode}` : null,
    raw: trimmed,
    hint,
  }
}

export interface MessageErrorCardProps {
  errorMessage: string
  onRetry?: () => void
  showRetry?: boolean
}

/** Semantic, theme-consistent error callout rendered below any valid partial reply. */
export default function MessageErrorCard({ errorMessage, onRetry, showRetry = false }: MessageErrorCardProps) {
  const [expanded, setExpanded] = useState(false)
  const info = useMemo(() => parseErrorMessage(errorMessage), [errorMessage])

  return (
    <div
      role="alert"
      className="mt-3 rounded-[10px] border p-3 space-y-2 transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none animate-spring-up motion-reduce:animate-none"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--error) 6%, var(--bg-secondary))',
        borderColor: 'color-mix(in srgb, var(--error) 28%, var(--border))',
      }}
    >
      <div className="flex items-start justify-between gap-2.5 min-w-0">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <AlertCircle size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--error)' }} aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              {info.statusBadge && (
                <span
                  className="font-mono text-[10px] font-medium tabular-nums px-1.5 py-0.5 rounded-[4px] border shrink-0"
                  style={{
                    color: 'var(--error)',
                    borderColor: 'color-mix(in srgb, var(--error) 30%, transparent)',
                    backgroundColor: 'color-mix(in srgb, var(--error) 10%, transparent)',
                  }}
                >
                  {info.statusBadge}
                </span>
              )}
              <span className="min-w-0 text-[12.5px] leading-snug font-medium break-words" style={{ color: 'var(--text-primary)' }}>
                {info.headline}
              </span>
            </div>
            {info.hint && (
              <p className="text-[11.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                {info.hint}
              </p>
            )}
          </div>
        </div>

        {showRetry && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 inline-flex items-center gap-1 h-7 px-2.5 rounded-[6px] border text-[11px] font-medium cursor-pointer transition-[background-color,border-color,opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none hover:bg-[var(--bg-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--content-bg)',
              borderColor: 'color-mix(in srgb, var(--error) 32%, var(--border))',
              color: 'var(--error)',
            }}
          >
            <RefreshCw size={11} aria-hidden="true" />
            <span>{t('chat.retry')}</span>
          </button>
        )}
      </div>

      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] rounded-[4px] px-1 -ml-1 py-0.5 cursor-pointer transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none hover:bg-[var(--bg-primary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        style={{ color: 'var(--text-muted)' }}
      >
        <ChevronRight
          size={11}
          aria-hidden="true"
          className="transition-transform duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none"
          style={{ transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)' }}
        />
        <span>{t('chat.error.detail')}</span>
      </button>

      <div className="disclosure-grid" data-open={expanded ? 'true' : 'false'} aria-hidden={!expanded}>
        <div style={{ visibility: expanded ? 'visible' : 'hidden' }}>
          <pre
            className="text-[11px] leading-relaxed font-mono whitespace-pre-wrap break-all rounded-[6px] border p-2.5 overflow-x-auto max-h-48"
            style={{
              backgroundColor: 'var(--bg-primary)',
              borderColor: 'var(--border)',
              color: 'var(--text-secondary)',
            }}
          >
            {info.raw}
          </pre>
        </div>
      </div>
    </div>
  )
}
