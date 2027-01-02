import { useState, useEffect, useMemo } from 'react'
import { Star, Check, Wrench, Loader2, FileText, AlertTriangle, Swords } from 'lucide-react'
import { arenaRoundToMarkdown, downloadText } from '@/utils/arenaExport'
import { t } from '@/utils/i18n'
import { useUI } from '@/components/ui/feedback'

export interface ArenaResultItem {
  model_id: number
  model_name: string
  provider_name: string
  content: string
  variant?: string | null
  latency_ms?: number
  usage?: { total_tokens: number; cost: number }
}

export interface ArenaResultsDeckProps {
  results: ArenaResultItem[]
  voted: boolean
  winnerId: number | null
  winnerVariant?: string | null
  cancelled?: boolean
  onVote: (winner: { model_id: number; model_name: string; variant?: string | null }, losers: { model_id: number; model_name: string }[]) => Promise<void>
  renderMarkdown: (md: string) => string
  prompt: string
  sessionId?: number | null
}

interface ValidatedPreview {
  filesModified: string[]
  beforeHashes: Record<string, string>
  sessionId: number | null
  content: string
  previewText?: string
}

function isPreviewComplete(preview: ValidatedPreview | null | undefined, sessionId: number | null | undefined, content: string): boolean {
  if (!preview) return false
  if (preview.sessionId !== (sessionId ?? null)) return false
  if (preview.content !== content) return false
  if (!Array.isArray(preview.filesModified) || preview.filesModified.length === 0) return false
  if (!preview.beforeHashes || typeof preview.beforeHashes !== 'object') return false
  return preview.filesModified.every((f) => {
    const norm = f.replace(/\\/g, '/')
    return Object.prototype.hasOwnProperty.call(preview.beforeHashes, norm) || Object.prototype.hasOwnProperty.call(preview.beforeHashes, f)
  })
}

export default function ArenaResultsDeck({
  results,
  voted,
  winnerId,
  winnerVariant = null,
  cancelled = false,
  onVote,
  renderMarkdown,
  prompt,
  sessionId,
}: ArenaResultsDeckProps) {
  const { toast } = useUI()
  const [revealed, setRevealed] = useState(new Set<string>())
  const [done, setDone] = useState(false)
  const [applying, setApplying] = useState<Record<string, boolean>>({})
  const [applied, setApplied] = useState<Record<string, string[]>>({})
  const [applyError, setApplyError] = useState<Record<string, string>>({})
  const [previews, setPreviews] = useState<Record<string, ValidatedPreview | null>>({})

  // Round summary: fastest and cheapest models (only when actual positive cost is known)
  const withLatency = useMemo(() => results.filter((r) => r.latency_ms != null), [results])
  const withCost = useMemo(() => results.filter((r) => r.usage?.cost != null && r.usage.cost > 0), [results])
  const fastest = useMemo(() => (withLatency.length >= 2 ? withLatency.reduce((a, b) => (a.latency_ms! < b.latency_ms! ? a : b)) : null), [withLatency])
  const cheapest = useMemo(() => (withCost.length >= 2 ? withCost.reduce((a, b) => (a.usage!.cost < b.usage!.cost ? a : b)) : null), [withCost])

  useEffect(() => {
    setRevealed(new Set())
    setDone(false)
  }, [results.length])

  useEffect(() => {
    setPreviews((prev) => {
      const next: Record<string, ValidatedPreview | null> = {}
      let changed = false
      for (const [k, v] of Object.entries(prev)) {
        if (!v) continue
        if (v.sessionId === (sessionId ?? null) && results.some((r) => r.content === v.content)) {
          next[k] = v
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [sessionId, results])

  useEffect(() => {
    if (results.length === 0 || done) return

    const modelIds = results.map(r => `${r.model_id}::${r.variant || 'default'}`)
    const toReveal = modelIds.filter(id => !revealed.has(id))
    if (toReveal.length === 0) {
      setDone(true)
      return
    }

    let idx = 0
    const interval = setInterval(() => {
      if (idx >= toReveal.length) {
        clearInterval(interval)
        setDone(true)
        return
      }
      setRevealed(prev => new Set([...prev, toReveal[idx]]))
      idx++
    }, 200)

    return () => clearInterval(interval)
  }, [results.length, revealed, done])

  const handlePreviewPatch = async (key: string, content: string) => {
    if (applying[key] || applied[key]) return
    setApplying(prev => ({ ...prev, [key]: true }))
    setApplyError(prev => ({ ...prev, [key]: '' }))
    try {
      const res = await window.electronAPI.arena.applyPatch({
        sessionId: sessionId ?? null,
        content,
        dryRun: true,
      })
      const candidate: ValidatedPreview = {
        filesModified: res.filesModified || [],
        beforeHashes: res.beforeHashes || {},
        sessionId: sessionId ?? null,
        content,
      }
      if (!res.ok || !isPreviewComplete(candidate, sessionId, content)) {
        const errMsg = res.conflicts?.join('; ') || res.error || t('chat.arena.patch_failed', t('chat.unknown_error'))
        setApplyError(prev => ({ ...prev, [key]: errMsg }))
        setPreviews(prev => ({ ...prev, [key]: null }))
        toast(errMsg, { type: 'error' })
      } else {
        setPreviews(prev => ({
          ...prev,
          [key]: candidate,
        }))
      }
    } catch (err: any) {
      const msg = err?.message || t('chat.arena.preview_error')
      setApplyError(prev => ({ ...prev, [key]: msg }))
      toast(msg, { type: 'error' })
    } finally {
      setApplying(prev => ({ ...prev, [key]: false }))
    }
  }

  const handleConfirmApplyPatch = async (key: string, content: string, modelName: string, meta?: { modelId?: number | string; providerName?: string }) => {
    const preview = previews[key]
    if (!isPreviewComplete(preview, sessionId, content) || applying[key] || applied[key]) return
    setApplying(prev => ({ ...prev, [key]: true }))
    setApplyError(prev => ({ ...prev, [key]: '' }))
    try {
      const res = await window.electronAPI.arena.applyPatch({
        sessionId: sessionId ?? null,
        content,
        expectedHashes: preview!.beforeHashes,
        modelId: meta?.modelId ?? null,
        modelName,
        providerName: meta?.providerName ?? null,
      })
      if (!res.ok) {
        const errMsg = res.error === 'stale_file_hash'
          ? t('chat.arena.patch_stale')
          : (res.conflicts?.join('; ') || res.error || t('chat.arena.patch_failed', t('chat.unknown_error')))
        setApplyError(prev => ({ ...prev, [key]: errMsg }))
        setPreviews(prev => ({ ...prev, [key]: null }))
        toast(errMsg, { type: 'error' })
      } else {
        const files = res.filesModified || []
        setApplied(prev => ({ ...prev, [key]: files }))
        setPreviews(prev => ({ ...prev, [key]: null }))
        toast(t('chat.arena.patch_applied', files.join(', ') || modelName), { type: 'success' })
      }
    } catch (err: any) {
      const msg = err?.message || t('chat.arena.apply_error')
      setApplyError(prev => ({ ...prev, [key]: msg }))
      toast(msg, { type: 'error' })
    } finally {
      setApplying(prev => ({ ...prev, [key]: false }))
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
          <Swords size={14} className="text-[var(--accent)]" />
          <span>{t('chat.arena.result')}</span>
        </div>
        {results.length > 0 && (
          <button
            type="button"
            onClick={() => {
              try {
                const md = arenaRoundToMarkdown(prompt, results)
                downloadText(`aether-arena-${Date.now()}.md`, md, 'text/markdown')
              } catch {}
            }}
            className="text-[11px] px-2 py-1 rounded-[6px] border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transition-none transition-colors flex items-center gap-1"
          >
            <FileText size={11} /> {t('chat.arena.export_report')}
          </button>
        )}
      </div>

      {(fastest || cheapest) && (
        <div className="flex items-center flex-wrap gap-3 rounded-[6px] border border-[var(--border)] px-3 py-1.5 text-[11px] bg-[var(--content-bg)] text-[var(--text-secondary)]">
          {fastest && (
            <span className="tabular-nums">
              {fastest.model_name} · {fastest.latency_ms}ms
            </span>
          )}
          {cheapest && (
            <span className="tabular-nums">
              {cheapest.model_name} · ${cheapest.usage!.cost.toFixed(4)}
            </span>
          )}
        </div>
      )}

      {results.map((r, idx) => {
        const key = `${r.model_id}::${r.variant || `slot-${(r as any).slot_index ?? idx}`}`
        const isRevealed = revealed.has(key) || revealed.has(`${r.model_id}::${r.variant || 'default'}`)
        const isWinner = voted && r.model_id === winnerId && (winnerVariant == null || (r.variant ?? null) === winnerVariant)
        const isLoser = voted && !isWinner
        const hasPatch = /(?:^|\n)--- (?:a\/)?\S+[^\n]*\n\+\+\+ (?:b\/)?\S+|<<<<<<< SEARCH\b/m.test(r.content)
        const isApplying = !!applying[key]
        const appliedFiles = applied[key]
        const preview = previews[key]
        const canConfirm = isPreviewComplete(preview, sessionId, r.content)
        const err = applyError[key]
        const hasKnownCost = r.usage?.cost != null && r.usage.cost > 0

        return (
          <div
            key={key}
            className="border rounded-[10px] overflow-hidden animate-blur-fade transition-[border-color,background-color,opacity] duration-200 motion-reduce:transition-none"
            style={{
              borderColor: isWinner ? 'var(--success)' : 'var(--border)',
              opacity: isLoser ? 0.6 : isRevealed ? 1 : 0,
              backgroundColor: isLoser ? 'var(--bg-secondary)' : 'var(--bg-primary)',
            }}
          >
            <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--bg-secondary)] flex items-center justify-between text-sm font-medium">
              <span style={{ color: isWinner ? 'var(--success)' : isLoser ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                {r.model_name}
                {r.variant ? <span className="text-[10px] ml-1.5 font-normal text-[var(--text-muted)]">{r.variant}</span> : null}
              </span>
              <span className="text-[10px] flex items-center gap-1.5 shrink-0 text-[var(--text-muted)]">
                <span>{r.provider_name}</span>
                {r.latency_ms != null && <span className="tabular-nums font-mono">{r.latency_ms}ms</span>}
                {r.usage?.total_tokens != null && <span className="tabular-nums font-mono">{r.usage.total_tokens} tok</span>}
                <span className="tabular-nums font-mono">
                  {hasKnownCost ? `$${r.usage!.cost.toFixed(4)}` : t('chat.arena.cost_unknown')}
                </span>
              </span>
            </div>

            <div className="p-3 text-sm leading-relaxed max-h-72 overflow-y-auto">
              <div className="mc" dangerouslySetInnerHTML={{ __html: renderMarkdown(r.content) }} />
            </div>

            <div className="px-3 py-2 border-t border-[var(--border)] bg-[var(--bg-secondary)] flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {!voted ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (cancelled) return
                      const uniqueLosers = Array.from(
                        new Map(
                          results
                            .filter((x) => x.model_id !== r.model_id)
                            .map((x) => [x.model_id, { model_id: x.model_id, model_name: x.model_name }])
                        ).values()
                      )
                      onVote({ model_id: r.model_id, model_name: r.model_name, variant: r.variant ?? null }, uniqueLosers)
                    }}
                    disabled={!done || cancelled}
                    title={done ? t('chat.arena.vote') : t('chat.arena.wait_all')}
                    className="inline-flex items-center gap-1 text-xs px-3 py-1 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)] hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transition-none transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Star size={12} /> {t('chat.arena.vote')}
                  </button>
                ) : isWinner ? (
                  <div className="text-xs flex items-center gap-1 font-medium" style={{ color: 'var(--success)' }}>
                    <Check size={12} /> {t('chat.arena.voted')}
                  </div>
                ) : null}

                {hasPatch && !appliedFiles && !preview && (
                  <button
                    type="button"
                    onClick={() => handlePreviewPatch(key, r.content)}
                    disabled={isApplying}
                    title={t('chat.arena.preview_patch')}
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)] hover:border-[var(--accent)] hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transition-none transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {isApplying ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Wrench size={12} />}
                    <span>{isApplying ? t('chat.arena.patch_applying') : t('chat.arena.preview_patch')}</span>
                  </button>
                )}

                {hasPatch && !appliedFiles && preview && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleConfirmApplyPatch(key, r.content, r.model_name, { modelId: r.model_id, providerName: r.provider_name })}
                      disabled={isApplying || !canConfirm}
                      className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-[6px] border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1 active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transition-none transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {isApplying ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Check size={12} />}
                      <span>{t('chat.arena.confirm_apply', preview.filesModified.join(', ') || r.model_name)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviews(prev => ({ ...prev, [key]: null }))}
                      disabled={isApplying}
                      className="inline-flex items-center text-xs px-2 py-1 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)] text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {t('chat.arena.cancel_preview')}
                    </button>
                  </div>
                )}

                {hasPatch && appliedFiles && (
                  <span
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-[6px] border border-[var(--border)] bg-[var(--content-bg)]"
                    style={{ color: 'var(--success)' }}
                  >
                    <Check size={12} />
                    <span>{t('chat.arena.patch_applied', appliedFiles.join(', '))}</span>
                  </span>
                )}
              </div>

              {err && (
                <div className="text-[11px] flex items-center gap-1 max-w-[50%] truncate" style={{ color: 'var(--error)' }} title={err}>
                  <AlertTriangle size={11} className="shrink-0" />
                  <span className="truncate">{err}</span>
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
