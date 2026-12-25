// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/PreviewPane.tsx
//
// Sandboxed artifact & file preview pane supporting HTML, SVG, Mermaid,
// Markdown, CSV tables, pretty-printed JSON, and raw code toggle, plus a
// 1-click selector for artifacts extracted from active session messages.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, Check, Code2, Copy, Eye, FileCode2, Layers, RotateCw, X,
} from 'lucide-react'
import { useStore } from '@/store'
import { renderMarkdown, subscribeHighlightReady } from '@/utils/markdown'
import { t } from '@/utils/i18n'
import {
  buildMermaidLocalSvg, buildPreviewSrcDoc, extractArtifactsFromMessages,
  getWorkspaceFsApi, parseCsv, prettyPrintJson, splitContentLines,
  type ExtractedArtifact, type PreviewTarget, type PreviewThemePalette,
} from './workspaceState'

export interface PreviewPaneProps {
  target: PreviewTarget | null
  sessionId?: number | null
  onTargetChange?: (target: PreviewTarget | null) => void
  onClose?: () => void
  className?: string
}

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

function readComputedPalette(): { isDark: boolean; palette: PreviewThemePalette } {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { isDark: false, palette: {} }
  }
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const get = (name: string) => cs.getPropertyValue(name).trim() || undefined
  return {
    isDark: root.getAttribute('data-theme') === 'dark',
    palette: {
      bg: get('--bg-primary'),
      cardBg: get('--bg-secondary'),
      border: get('--border'),
      accent: get('--accent'),
      fg: get('--text-primary'),
      muted: get('--text-secondary'),
    },
  }
}

function formatBadgeLabel(target: PreviewTarget): string {
  if (target.kind === 'code' || target.kind === 'file') {
    const lang = (target.language || '').toLowerCase()
    if (lang === 'json' || lang === 'jsonc' || /\.jsonc?$/i.test(target.filePath || '')) return 'JSON'
    return lang ? lang.toUpperCase().slice(0, 10) : 'CODE'
  }
  return target.kind === 'markdown' ? 'MD' : target.kind.toUpperCase()
}

const BTN_SUBTLE =
  'h-6 px-1.5 inline-flex items-center gap-1 rounded-[6px] border border-transparent text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none shrink-0'

export default function PreviewPane({
  target,
  sessionId: sessionIdProp,
  onTargetChange,
  onClose,
  className = '',
}: PreviewPaneProps) {
  const messages = useStore((s) => s.messages)
  const theme = useStore((s) => s.theme)
  const storeSessionId = useStore((s) => s.currentSessionId)
  const effectiveSessionId = sessionIdProp !== undefined ? sessionIdProp : storeSessionId

  const [viewMode, setViewMode] = useState<'rendered' | 'code'>('rendered')
  const [reloadNonce, setReloadNonce] = useState(0)
  const [loadedContent, setLoadedContent] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [hlVersion, setHlVersion] = useState(0)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const loadSeqRef = useRef(0)

  useEffect(() => subscribeHighlightReady(() => setHlVersion((v) => v + 1)), [])
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current) }, [])

  const artifacts = useMemo(() => extractArtifactsFromMessages(messages), [messages])

  const loadFromDisk = useCallback(async (filePath: string) => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setError(null)
    const fsApi = getWorkspaceFsApi()
    if (!fsApi?.readFile) {
      if (seq === loadSeqRef.current) {
        setError(tr('workspace.files.ipc_unavailable', 'File reader IPC is unavailable.'))
        setLoading(false)
      }
      return
    }
    try {
      const res = await fsApi.readFile(filePath, { sessionId: effectiveSessionId ?? undefined })
      if (seq !== loadSeqRef.current) return
      if (!res?.ok) {
        setError(res?.error || tr('filetree.read_failed', 'Failed to read file.'))
      } else if (res.binary) {
        setError(tr('workspace.files.binary_notice', 'Binary file cannot be previewed as text.'))
      } else {
        setLoadedContent(res.content ?? '')
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setError(err instanceof Error ? err.message : tr('filetree.read_failed', 'Failed to read file.'))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [effectiveSessionId])

  useEffect(() => {
    setError(null)
    setLoadedContent(null)
    if (target && target.content === undefined && target.filePath) {
      loadFromDisk(target.filePath)
    }
  }, [target, loadFromDisk])

  const activeContent = loadedContent ?? target?.content ?? ''

  const selectedArtifactId = useMemo(() => {
    if (!target || target.filePath) return ''
    const match = artifacts.find(
      (a) => a.content === activeContent && a.kind === target.kind && (target.sourceMessageId === undefined || a.messageId === target.sourceMessageId)
    )
    return match?.id ?? ''
  }, [artifacts, target, activeContent])

  const selectArtifact = useCallback((art: ExtractedArtifact) => {
    setViewMode('rendered')
    setReloadNonce((n) => n + 1)
    onTargetChange?.({
      kind: art.kind,
      title: art.title,
      content: art.content,
      language: art.language,
      sourceMessageId: art.messageId,
    })
  }, [onTargetChange])

  const handleReload = useCallback(() => {
    setReloadNonce((n) => n + 1)
    if (target?.filePath) loadFromDisk(target.filePath)
  }, [target, loadFromDisk])

  const handleCopy = useCallback(async () => {
    if (!activeContent) return
    try {
      const res = await window.electronAPI?.system?.clipboardWrite?.(activeContent)
      if (!res?.ok) await navigator.clipboard.writeText(activeContent)
    } catch {
      try { await navigator.clipboard.writeText(activeContent) } catch { /* ignore */ }
    }
    setCopied(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1600)
  }, [activeContent])

  const handleClear = useCallback(() => {
    onTargetChange?.(null)
    onClose?.()
  }, [onTargetChange, onClose])

  const themeInfo = useMemo(() => readComputedPalette(), [theme])

  const isJson = Boolean(
    target &&
      (target.kind === 'code' || target.kind === 'file') &&
      ((target.language || '').toLowerCase() === 'json' ||
        (target.language || '').toLowerCase() === 'jsonc' ||
        /\.jsonc?$/i.test(target.filePath || ''))
  )

  const jsonResult = useMemo(
    () => (isJson && activeContent ? prettyPrintJson(activeContent) : null),
    [isJson, activeContent]
  )

  const markdownHtml = useMemo(
    () => (target?.kind === 'markdown' && viewMode === 'rendered' ? renderMarkdown(activeContent) : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [target?.kind, viewMode, activeContent, hlVersion]
  )

  const csvData = useMemo(
    () => (target?.kind === 'csv' && viewMode === 'rendered' ? parseCsv(activeContent) : null),
    [target?.kind, viewMode, activeContent]
  )

  const mermaidInfo = useMemo(
    () => (target?.kind === 'mermaid' && viewMode === 'rendered' ? buildMermaidLocalSvg(activeContent, themeInfo.isDark, themeInfo.palette) : null),
    [target?.kind, viewMode, activeContent, themeInfo]
  )

  const srcDoc = useMemo(() => {
    if (!target || viewMode !== 'rendered') return ''
    if (target.kind === 'html' || target.kind === 'svg' || target.kind === 'mermaid') {
      return buildPreviewSrcDoc({ ...target, content: activeContent }, themeInfo)
    }
    return ''
  }, [target, viewMode, activeContent, themeInfo])

  const codeLines = useMemo(() => {
    const raw = viewMode === 'rendered' && jsonResult ? jsonResult.formatted : activeContent
    return splitContentLines(raw)
  }, [viewMode, jsonResult, activeContent])

  const csvColCount = useMemo(() => {
    if (!csvData) return 0
    return Math.max(csvData.headers.length, ...csvData.rows.map((r) => r.length), 0)
  }, [csvData])

  const renderCodeView = (notice?: string) => (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-primary)]">
      {notice && (
        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] text-[11px] text-[var(--warning)] shrink-0">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="truncate">{notice}</span>
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-auto">
        {codeLines.length === 0 ? (
          <div className="p-4 text-[11px] text-[var(--text-muted)]">{tr('workspace.preview.empty_content', 'Empty content')}</div>
        ) : (
          <table className="w-full border-collapse text-[11.5px] leading-[1.55]" style={{ fontFamily: 'var(--font-mono)' }}>
            <tbody>
              {codeLines.map((line, i) => (
                <tr key={i + 1} className="hover:bg-[var(--bg-secondary)]">
                  <td className="w-10 px-2 py-0 select-none align-top text-right tabular-nums text-[10.5px] text-[var(--text-muted)] border-r border-[var(--border)]">
                    {i + 1}
                  </td>
                  <td className="px-2.5 py-0 whitespace-pre text-[var(--text-primary)]">{line || ' '}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )

  return (
    <div className={`flex flex-col h-full min-h-0 bg-[var(--bg-primary)] text-[var(--text-primary)] ${className}`}>
      {artifacts.length > 0 && (
        <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] shrink-0">
          <Layers size={12} className="shrink-0 text-[var(--accent)]" />
          <label htmlFor="workspace-artifact-select" className="sr-only">{tr('workspace.preview.recent_artifacts', 'Recent session artifacts')}</label>
          <select
            id="workspace-artifact-select"
            value={selectedArtifactId}
            onChange={(e) => { const found = artifacts.find((a) => a.id === e.target.value); if (found) selectArtifact(found) }}
            className="flex-1 min-w-0 h-6 px-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[11px] text-[var(--text-primary)] hover:border-[var(--accent)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none cursor-pointer"
          >
            <option value="">{tr('workspace.preview.pick_artifact', 'Session artifacts ({0})', artifacts.length)}</option>
            {artifacts.map((art) => (
              <option key={art.id} value={art.id}>[{art.kind.toUpperCase()}] {art.title}</option>
            ))}
          </select>
        </div>
      )}

      {target && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] shrink-0">
          <div className="min-w-0 flex items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-primary)] text-[10px] font-mono font-semibold text-[var(--text-secondary)] shrink-0">
              {formatBadgeLabel(target)}
            </span>
            <div className="min-w-0">
              <div className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate" title={target.filePath || target.title}>{target.title}</div>
              {target.filePath && <div className="text-[10px] text-[var(--text-muted)] truncate font-mono" title={target.filePath}>{target.filePath}</div>}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <div className="inline-flex items-center rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] p-0.5" role="group" aria-label={tr('workspace.preview.view_mode', 'Preview mode')}>
              {(['rendered', 'code'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  aria-pressed={viewMode === mode}
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded-[4px] text-[10.5px] font-medium active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer ${
                    viewMode === mode
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {mode === 'rendered' ? <Eye size={10} /> : <Code2 size={10} />}
                  <span>{mode === 'rendered' ? tr('workspace.preview.rendered', 'Rendered') : tr('workspace.preview.code', 'Code')}</span>
                </button>
              ))}
            </div>
            <button type="button" onClick={handleReload} disabled={loading} className={BTN_SUBTLE} title={tr('workspace.preview.reload', 'Reload preview')} aria-label={tr('workspace.preview.reload', 'Reload preview')}>
              <RotateCw size={11} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />
            </button>
            <button type="button" onClick={handleCopy} disabled={!activeContent} className={BTN_SUBTLE} title={tr('chat.copy', 'Copy source')} aria-label={tr('chat.copy', 'Copy source')}>
              {copied ? <Check size={11} className="text-[var(--success)]" /> : <Copy size={11} />}
            </button>
            <button type="button" onClick={handleClear} className={BTN_SUBTLE} title={tr('workspace.preview.clear', 'Clear preview')} aria-label={tr('workspace.preview.clear', 'Clear preview')}>
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      {!target ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-5 flex flex-col items-center justify-center gap-3 text-center">
          <Eye size={22} className="text-[var(--text-muted)]" />
          <div className="space-y-1 max-w-[260px]">
            <p className="text-xs font-medium text-[var(--text-secondary)]">{tr('workspace.preview.empty_title', 'No active preview')}</p>
            <p className="text-[11px] text-[var(--text-muted)]">
              {tr('workspace.preview.empty_hint', 'Open an HTML, SVG, Markdown, Mermaid, or CSV file from Files, or pick an assistant artifact below.')}
            </p>
          </div>
          {artifacts.length > 0 && (
            <div className="w-full max-w-[320px] space-y-1.5 pt-1 text-left">
              <div className="text-[10.5px] font-medium text-[var(--text-muted)]">{tr('workspace.preview.detected_in_chat', 'Artifacts in this session')}</div>
              {artifacts.slice(0, 6).map((art) => (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => selectArtifact(art)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] border border-[var(--border)] bg-[var(--bg-secondary)] hover:border-[var(--accent)] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer text-left"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <FileCode2 size={13} className="shrink-0 text-[var(--accent)]" />
                    <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">{art.title}</span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-primary)] text-[9.5px] font-mono text-[var(--text-secondary)] shrink-0">
                    {art.kind.toUpperCase()}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="flex-1 p-4 space-y-2.5" aria-busy="true">
          <div className="h-3 w-1/2 rounded-[4px] bg-[var(--bg-secondary)] animate-pulse motion-reduce:animate-none" />
          <div className="h-32 w-full rounded-[8px] bg-[var(--bg-secondary)] animate-pulse motion-reduce:animate-none" />
        </div>
      ) : error ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2.5">
          <AlertTriangle size={22} className="text-[var(--error)]" />
          <p className="text-xs font-medium text-[var(--text-primary)]">{target.title}</p>
          <p className="text-[11px] text-[var(--error)] max-w-[280px] break-words">{error}</p>
          {target.filePath && (
            <button
              type="button"
              onClick={() => loadFromDisk(target.filePath!)}
              disabled={loading}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none"
            >
              <RotateCw size={11} />
              <span>{tr('workspace.files.retry', 'Retry')}</span>
            </button>
          )}
        </div>
      ) : viewMode === 'code' ? (
        renderCodeView()
      ) : target.kind === 'html' || target.kind === 'svg' ? (
        <div className="flex-1 min-h-0 bg-[var(--bg-primary)]">
          <iframe
            key={`${target.kind}-${target.title}-${reloadNonce}`}
            title={target.title}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            className="w-full h-full border-0 block"
          />
        </div>
      ) : target.kind === 'mermaid' ? (
        srcDoc ? (
          <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-primary)]">
            {mermaidInfo && (
              <div className="px-3 py-1 border-b border-[var(--border)] bg-[var(--bg-secondary)] text-[10.5px] text-[var(--text-muted)] tabular-nums shrink-0">
                {mermaidInfo.diagramType} · {mermaidInfo.nodeCount} nodes · {mermaidInfo.edgeCount} links
              </div>
            )}
            <iframe
              key={`mermaid-${target.title}-${reloadNonce}`}
              title={target.title}
              sandbox=""
              srcDoc={srcDoc}
              className="flex-1 w-full border-0 block"
            />
          </div>
        ) : (
          renderCodeView(tr('workspace.preview.mermaid_fallback', 'Offline diagram preview supports flowchart and sequence diagrams. Showing Mermaid source.'))
        )
      ) : target.kind === 'markdown' ? (
        <div
          className="flex-1 min-h-0 overflow-y-auto p-4 mc bg-[var(--bg-primary)] text-[var(--text-primary)]"
          dangerouslySetInnerHTML={{ __html: markdownHtml }}
        />
      ) : target.kind === 'csv' && csvData ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-primary)]">
          <div className="flex items-center justify-between gap-2 px-3 py-1 border-b border-[var(--border)] bg-[var(--bg-secondary)] text-[10.5px] text-[var(--text-muted)] tabular-nums shrink-0">
            <span>{csvData.totalRows} rows · {csvColCount} columns</span>
            {csvData.truncated && (
              <span className="text-[var(--warning)]">{tr('workspace.preview.csv_truncated', 'Showing first {0} rows', csvData.rows.length)}</span>
            )}
          </div>
          {csvData.headers.length === 0 ? (
            <div className="p-4 text-[11px] text-[var(--text-muted)]">{tr('workspace.preview.empty_csv', 'CSV contains no rows.')}</div>
          ) : (
            <div className="flex-1 min-h-0 overflow-auto">
              <table className="w-full border-collapse text-[11.5px]">
                <thead className="sticky top-0 bg-[var(--bg-secondary)]">
                  <tr>
                    <th className="px-2 py-1.5 text-right font-mono text-[10px] text-[var(--text-muted)] border-b border-r border-[var(--border)] w-9">#</th>
                    {Array.from({ length: csvColCount }).map((_, cIdx) => (
                      <th key={cIdx} className="px-2.5 py-1.5 text-left font-semibold text-[var(--text-primary)] border-b border-r last:border-r-0 border-[var(--border)] whitespace-nowrap">
                        {csvData.headers[cIdx] ?? `Col ${cIdx + 1}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {csvData.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[var(--bg-secondary)]">
                      <td className="px-2 py-1 text-right font-mono tabular-nums text-[10px] text-[var(--text-muted)] border-b border-r border-[var(--border)]">
                        {rIdx + 1}
                      </td>
                      {Array.from({ length: csvColCount }).map((_, cIdx) => (
                        <td key={cIdx} className="px-2.5 py-1 text-[var(--text-primary)] border-b border-r last:border-r-0 border-[var(--border)] align-top whitespace-pre-wrap break-words max-w-[260px]">
                          {row[cIdx] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        renderCodeView(jsonResult && !jsonResult.ok ? `JSON parse warning: ${jsonResult.error}` : undefined)
      )}
    </div>
  )
}
