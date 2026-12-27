// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/FileWorkspacePane.tsx
//
// Integrated workspace file explorer + inline file viewer & quick-editor.
// Composes existing FileTree with a resizable split view, line-numbered code
// inspection, clickable/selectable line-range @references, and safe read/write.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, AtSign, Check, ChevronRight, Copy, ExternalLink, Eye,
  FileCode2, FileWarning, FolderOpen, PanelTopClose, PanelTopOpen, Pencil,
  RotateCw, Save, X,
} from 'lucide-react'
import FileTree from '@/components/sidebar/FileTree'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import {
  detectLanguageFromPath, detectPreviewKindFromPath, formatFileSize,
  formatLineReference, getWorkspaceFsApi, isRichPreviewableKind,
  splitContentLines, splitFileBreadcrumbs, stripLineSuffix, type PreviewTarget,
} from './workspaceState'

export interface FileWorkspacePaneProps {
  sessionId?: number | null
  rootPath?: string | null
  previewFilePath?: string | null
  onPreviewFile?: (target: PreviewTarget) => void
  className?: string
}

interface LoadedFile {
  path: string; content: string; size?: number; truncated: boolean; binary: boolean; language: string
}

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

function getSelectedCodeLines(container: HTMLElement | null): { start: number; end: number } | null {
  if (!container || typeof window === 'undefined') return null
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) return null
  if (!container.contains(sel.anchorNode) || !container.contains(sel.focusNode)) return null
  const findLine = (node: Node): number | null => {
    let el: HTMLElement | null = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement
    while (el && el !== container) {
      const attr = el.getAttribute('data-line')
      if (attr) { const n = Number(attr); return Number.isFinite(n) && n > 0 ? n : null }
      el = el.parentElement
    }
    return null
  }
  const a = findLine(sel.anchorNode)
  const b = findLine(sel.focusNode)
  return a !== null && b !== null ? { start: Math.min(a, b), end: Math.max(a, b) } : null
}

const BTN_SUBTLE =
  'h-6 px-1.5 inline-flex items-center gap-1 rounded-[6px] border border-transparent text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none shrink-0'

const BTN_OUTLINE =
  'h-7 px-2.5 inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--border)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none'

const BTN_ACCENT =
  'h-6 px-2 inline-flex items-center gap-1 rounded-[6px] text-[11px] font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none'

export default function FileWorkspacePane({
  sessionId: sessionIdProp, rootPath, previewFilePath, onPreviewFile, className = '',
}: FileWorkspacePaneProps) {
  const storeSessionId = useStore((s) => s.currentSessionId)
  const effectiveSessionId = sessionIdProp !== undefined ? sessionIdProp : storeSessionId
  const effectiveSessionCwd = useStore((s) =>
    effectiveSessionId != null
      ? (s.sessions.find((x) => x.id === effectiveSessionId)?.cwd ?? null)
      : null,
  )

  const [treeCollapsed, setTreeCollapsed] = useState(false)
  const [treeHeightPct, setTreeHeightPct] = useState(36)
  const [draggingSplit, setDraggingSplit] = useState(false)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [file, setFile] = useState<LoadedFile | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveFeedback, setSaveFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [selRange, setSelRange] = useState<{ anchor: number; end: number } | null>(null)
  const [flash, setFlash] = useState<'copied' | 'ref' | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const codeScrollRef = useRef<HTMLDivElement>(null)
  const loadSeqRef = useRef(0)
  const selfDispatchingRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const splitDragCleanupRef = useRef<(() => void) | null>(null)

  const scheduleClear = useCallback((fn: () => void, ms: number) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(fn, ms)
  }, [])

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    splitDragCleanupRef.current?.()
  }, [])

  const loadFile = useCallback(async (rawPath: string, initial?: { start?: number; end?: number }) => {
    const parsed = stripLineSuffix(rawPath)
    if (!parsed.path) return
    const seq = ++loadSeqRef.current
    setSelectedPath(parsed.path)
    setLoading(true)
    setError(null)
    setEditing(false)
    setSaveFeedback(null)
    const startLine = initial?.start ?? parsed.startLine
    setSelRange(startLine ? { anchor: startLine, end: initial?.end ?? parsed.endLine ?? startLine } : null)

    const fsApi = getWorkspaceFsApi()
    if (!fsApi?.readFile) {
      if (seq === loadSeqRef.current) {
        setFile(null)
        setError(tr('workspace.files.ipc_unavailable', 'File reader IPC is unavailable. Restart the app to enable inline viewing.'))
        setLoading(false)
      }
      return
    }
    try {
      const res = await fsApi.readFile(parsed.path, { sessionId: effectiveSessionId ?? undefined })
      if (seq !== loadSeqRef.current) return
      if (!res?.ok) {
        setFile(null)
        setError(res?.error || tr('filetree.read_failed', 'Failed to read file.'))
      } else {
        const content = typeof res.content === 'string' ? res.content : ''
        setFile({
          path: parsed.path, content, size: res.size,
          truncated: Boolean(res.truncated), binary: Boolean(res.binary),
          language: res.language || detectLanguageFromPath(parsed.path),
        })
        setDraft(content)
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setFile(null)
      setError(err instanceof Error ? err.message : tr('filetree.read_failed', 'Failed to read file.'))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [effectiveSessionId])

  const dirtyPathRef = useRef<string | null>(null)
  const lastSessionIdRef = useRef<number | null | undefined>(effectiveSessionId)
  const lastSessionCwdRef = useRef<string | null>(effectiveSessionCwd)
  dirtyPathRef.current = editing && file && draft !== file.content ? selectedPath : null
  useEffect(() => {
    const sessionChanged = lastSessionIdRef.current !== effectiveSessionId
    const cwdChanged = lastSessionCwdRef.current !== effectiveSessionCwd
    lastSessionIdRef.current = effectiveSessionId
    lastSessionCwdRef.current = effectiveSessionCwd
    const workspaceChanged = sessionChanged || cwdChanged
    if (workspaceChanged && !previewFilePath) {
      loadSeqRef.current += 1
      setSelectedPath(null)
      setFile(null)
      setEditing(false)
      setDraft('')
      setError(null)
      setLoading(false)
      setSaveFeedback(null)
      setSelRange(null)
      return
    }
    if (!previewFilePath) return
    if (!workspaceChanged && dirtyPathRef.current && stripLineSuffix(previewFilePath).path === dirtyPathRef.current) return
    loadFile(previewFilePath)
  }, [previewFilePath, effectiveSessionId, effectiveSessionCwd, loadFile])

  useEffect(() => {
    if (!file || !selRange || !codeScrollRef.current) return
    codeScrollRef.current.querySelector<HTMLElement>(`[data-line="${Math.min(selRange.anchor, selRange.end)}"]`)?.scrollIntoView?.({ block: 'center' })
  }, [file, selRange])

  useEffect(() => {
    const onViewFile = (e: Event) => {
      const d = (e as CustomEvent<string | { path?: string; line?: number; endLine?: number }>).detail
      if (typeof d === 'string' && d.trim()) loadFile(d)
      else if (d && typeof d === 'object' && typeof d.path === 'string' && d.path.trim()) loadFile(d.path, { start: d.line, end: d.endLine })
    }
    const onOpenFile = (e: Event) => {
      if (selfDispatchingRef.current) return
      const d = (e as CustomEvent<string>).detail
      if (typeof d === 'string' && d.trim()) loadFile(d)
    }
    window.addEventListener('aether:view-file', onViewFile)
    window.addEventListener('aether:open-file', onOpenFile)
    return () => { window.removeEventListener('aether:view-file', onViewFile); window.removeEventListener('aether:open-file', onOpenFile) }
  }, [loadFile])

  const handleSplitPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    splitDragCleanupRef.current?.()
    setDraggingSplit(true)
    const onMove = (ev: PointerEvent) => {
      const rect = containerRef.current?.getBoundingClientRect()
      if (rect && rect.height > 0) setTreeHeightPct(Math.round(Math.min(70, Math.max(18, ((ev.clientY - rect.top) / rect.height) * 100))))
    }
    const stopDrag = (updateState: boolean) => {
      if (updateState) setDraggingSplit(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      if (splitDragCleanupRef.current === unmountCleanup) splitDragCleanupRef.current = null
    }
    const onEnd = () => stopDrag(true)
    const unmountCleanup = () => stopDrag(false)
    splitDragCleanupRef.current = unmountCleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }, [])

  const handleSplitKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); setTreeHeightPct((v) => Math.max(18, v - 4)) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setTreeHeightPct((v) => Math.min(70, v + 4)) }
    else if (e.key === 'Home') { e.preventDefault(); setTreeHeightPct(36) }
  }, [])

  const lines = useMemo(() => (file && !file.binary ? splitContentLines(file.content) : []), [file])
  const breadcrumbs = useMemo(() => (selectedPath ? splitFileBreadcrumbs(selectedPath) : []), [selectedPath])
  const fileName = breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1].label : selectedPath || ''
  const previewKind = useMemo(() => detectPreviewKindFromPath(selectedPath), [selectedPath])
  const canPreview = Boolean(file && !file.binary && isRichPreviewableKind(previewKind))
  const isDirty = editing && file !== null && draft !== file.content
  const normalizedRange = useMemo(
    () => (selRange ? { start: Math.min(selRange.anchor, selRange.end), end: Math.max(selRange.anchor, selRange.end) } : null),
    [selRange]
  )

  const handleCopyPath = useCallback(async () => {
    if (!selectedPath) return
    try {
      const res = await window.electronAPI?.system?.clipboardWrite?.(selectedPath)
      if (!res?.ok) await navigator.clipboard.writeText(selectedPath)
    } catch { try { await navigator.clipboard.writeText(selectedPath) } catch { /* ignore */ } }
    setFlash('copied')
    scheduleClear(() => setFlash(null), 1600)
  }, [selectedPath, scheduleClear])

  const handleReferenceClick = useCallback(() => {
    if (!selectedPath) return
    const range = normalizedRange ?? getSelectedCodeLines(codeScrollRef.current)
    const refString = range ? formatLineReference(selectedPath, range.start, range.end) : selectedPath
    try {
      selfDispatchingRef.current = true
      window.dispatchEvent(new CustomEvent('aether:open-file', { detail: refString }))
    } finally { selfDispatchingRef.current = false }
    setFlash('ref')
    scheduleClear(() => setFlash(null), 1600)
  }, [selectedPath, normalizedRange, scheduleClear])

  const handleLineClick = useCallback((lineNum: number, shiftKey: boolean) => {
    setSelRange((prev) => {
      if (shiftKey && prev) return { anchor: prev.anchor, end: lineNum }
      return prev && prev.anchor === lineNum && prev.end === lineNum ? null : { anchor: lineNum, end: lineNum }
    })
  }, [])

  const handlePreviewClick = useCallback(() => {
    if (!file || !selectedPath) return
    const target: PreviewTarget = { kind: previewKind, title: fileName, content: editing ? draft : file.content, filePath: selectedPath, language: file.language }
    if (onPreviewFile) onPreviewFile(target)
    else window.dispatchEvent(new CustomEvent('aether:open-preview', { detail: target }))
  }, [file, selectedPath, previewKind, fileName, editing, draft, onPreviewFile])

  const handleOpenExternal = useCallback(() => {
    if (selectedPath) window.electronAPI?.system?.openPath?.(selectedPath, { sessionId: effectiveSessionId ?? undefined })
  }, [selectedPath, effectiveSessionId])

  const handleSave = useCallback(async () => {
    if (!selectedPath || !file || file.binary || file.truncated || saving) return
    const fsApi = getWorkspaceFsApi()
    if (!fsApi?.writeFile) { setSaveFeedback({ kind: 'err', text: tr('workspace.files.write_unavailable', 'File write IPC is unavailable.') }); return }
    setSaving(true)
    setSaveFeedback(null)
    try {
      const res = await fsApi.writeFile(selectedPath, draft, { sessionId: effectiveSessionId ?? undefined })
      if (!res?.ok) {
        setSaveFeedback({ kind: 'err', text: res?.error || tr('workspace.files.save_failed', 'Failed to save file.') })
      } else {
        setFile((prev) => (prev ? { ...prev, content: draft, size: new Blob([draft]).size } : prev))
        setEditing(false)
        setSaveFeedback({ kind: 'ok', text: tr('workspace.files.saved', 'Saved') })
        scheduleClear(() => setSaveFeedback(null), 2000)
      }
    } catch (err) {
      setSaveFeedback({ kind: 'err', text: err instanceof Error ? err.message : tr('workspace.files.save_failed', 'Failed to save file.') })
    } finally { setSaving(false) }
  }, [selectedPath, file, saving, draft, effectiveSessionId, scheduleClear])

  const rangeLabel = normalizedRange
    ? normalizedRange.start === normalizedRange.end
      ? `L${normalizedRange.start}`
      : `L${normalizedRange.start}-L${normalizedRange.end}`
    : null

  return (
    <div ref={containerRef} className={`flex flex-col h-full min-h-0 bg-[var(--bg-primary)] text-[var(--text-primary)] ${className}`}>
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] shrink-0">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] truncate">
          <FolderOpen size={12} className="shrink-0 text-[var(--accent)]" />
          {tr('filetree.files', 'Project Files')}
        </span>
        <button
          type="button"
          onClick={() => setTreeCollapsed((v) => !v)}
          className={BTN_SUBTLE}
          aria-expanded={!treeCollapsed}
          title={treeCollapsed ? tr('workspace.files.show_tree', 'Show file tree') : tr('workspace.files.hide_tree', 'Hide file tree')}
        >
          {treeCollapsed ? <PanelTopOpen size={12} /> : <PanelTopClose size={12} />}
          <span>{treeCollapsed ? tr('workspace.files.tree', 'Tree') : tr('workspace.files.hide', 'Hide')}</span>
        </button>
      </div>

      {!treeCollapsed && (
        <>
          <div className="min-h-[96px] overflow-hidden px-1.5 py-1 shrink-0" style={{ height: `${treeHeightPct}%` }}>
            <FileTree rootPath={rootPath} alwaysOpen showHeader={false} className="h-full" />
          </div>
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label={tr('workspace.files.resize_split', 'Resize file tree and viewer')}
            aria-valuemin={18}
            aria-valuemax={70}
            aria-valuenow={treeHeightPct}
            onPointerDown={handleSplitPointerDown}
            onDoubleClick={() => setTreeHeightPct(36)}
            onKeyDown={handleSplitKeyDown}
            className="h-1.5 shrink-0 cursor-row-resize border-y border-[var(--border)] bg-[var(--bg-secondary)] hover:bg-[var(--border)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none"
            style={draggingSplit ? { backgroundColor: 'color-mix(in srgb, var(--accent) 28%, var(--bg-secondary))' } : undefined}
          />
        </>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {selectedPath && (
          <div className="border-b border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1.5 shrink-0 space-y-1">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-0.5 min-w-0 overflow-hidden text-[11px]" title={selectedPath}>
                {breadcrumbs.slice(-3).map((seg, idx, arr) => (
                  <span key={seg.fullPath} className="inline-flex items-center gap-0.5 min-w-0">
                    {idx > 0 && <ChevronRight size={10} className="shrink-0 text-[var(--text-muted)]" />}
                    <span className={`truncate ${idx === arr.length - 1 ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}`}>
                      {seg.label}
                    </span>
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
                {file?.language && (
                  <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-secondary)]">
                    {file.language}
                  </span>
                )}
                {file?.size !== undefined && <span>{formatFileSize(file.size)}</span>}
                {isDirty && (
                  <span className="px-1.5 py-0.5 rounded-[4px] font-sans font-medium text-[var(--warning)]" style={{ backgroundColor: 'color-mix(in srgb, var(--warning) 14%, transparent)' }}>
                    {tr('workspace.files.unsaved', 'Unsaved')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center flex-wrap gap-1">
              <button type="button" onClick={handleCopyPath} className={BTN_SUBTLE} title={tr('filetree.copy_path', 'Copy path')}>
                {flash === 'copied' ? <Check size={11} className="text-[var(--success)]" /> : <Copy size={11} />}
                <span>{flash === 'copied' ? tr('chat.copied', 'Copied') : tr('workspace.files.copy_path', 'Copy Path')}</span>
              </button>
              <button type="button" onClick={handleReferenceClick} className={BTN_SUBTLE} title={tr('workspace.files.ref_tooltip', 'Insert @file reference into chat composer')}>
                {flash === 'ref' ? <Check size={11} className="text-[var(--success)]" /> : <AtSign size={11} />}
                <span>{rangeLabel ?? tr('workspace.files.reference', 'Reference')}</span>
              </button>
              {canPreview && (
                <button type="button" onClick={handlePreviewClick} className={BTN_SUBTLE} title={tr('workspace.files.preview_tooltip', 'Open rendered preview')}>
                  <Eye size={11} className="text-[var(--accent)]" />
                  <span>{tr('workspace.tab.preview', 'Preview')}</span>
                </button>
              )}
              <button type="button" onClick={handleOpenExternal} className={BTN_SUBTLE} title={tr('workspace.files.open_external', 'Open in external app')}>
                <ExternalLink size={11} />
                <span>{tr('workspace.files.open', 'Open')}</span>
              </button>
              <button type="button" onClick={() => loadFile(selectedPath)} disabled={loading || isDirty} className={BTN_SUBTLE} title={tr('filetree.refresh', 'Reload file')}>
                <RotateCw size={11} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />
              </button>

              <div className="ml-auto flex items-center gap-1">
                {!editing ? (
                  <button
                    type="button"
                    disabled={!file || file.binary || file.truncated || loading}
                    onClick={() => { if (file) { setDraft(file.content); setEditing(true); setSaveFeedback(null) } }}
                    className={BTN_SUBTLE}
                    title={file?.truncated ? tr('workspace.files.edit_disabled_truncated', 'Editing disabled for truncated large files') : tr('chat.edit', 'Edit file')}
                  >
                    <Pencil size={11} />
                    <span>{tr('chat.edit', 'Edit')}</span>
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={() => { setDraft(file?.content ?? ''); setEditing(false); setSaveFeedback(null) }} disabled={saving} className={BTN_SUBTLE}>
                      <X size={11} />
                      <span>{tr('workspace.files.discard', 'Discard')}</span>
                    </button>
                    <button type="button" onClick={handleSave} disabled={saving || !isDirty} className={BTN_ACCENT}>
                      <Save size={11} />
                      <span>{saving ? tr('workspace.files.saving', 'Saving...') : tr('workspace.files.save', 'Save')}</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {saveFeedback && (
              <div
                className="text-[11px] px-2 py-1 rounded-[6px] border bg-[var(--bg-primary)]"
                style={{
                  borderColor: saveFeedback.kind === 'ok' ? 'var(--success)' : 'var(--error)',
                  color: saveFeedback.kind === 'ok' ? 'var(--success)' : 'var(--error)',
                }}
              >
                {saveFeedback.text}
              </div>
            )}
          </div>
        )}

        {file?.truncated && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] text-[11px] text-[var(--warning)] shrink-0">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <AlertTriangle size={12} className="shrink-0" />
              <span className="truncate">{tr('workspace.files.truncated_notice', 'File exceeds size cap and is truncated. Inline edit is disabled.')}</span>
            </span>
            <button type="button" onClick={handleOpenExternal} className={BTN_SUBTLE}>
              <ExternalLink size={11} />
              <span>{tr('workspace.files.open_external', 'Open External')}</span>
            </button>
          </div>
        )}

        {!editing && file && !file.binary && rangeLabel && selectedPath && (
          <div className="flex items-center justify-between gap-2 px-3 py-1 border-b border-[var(--border)] bg-[var(--bg-secondary)] text-[11px] shrink-0">
            <span className="font-mono tabular-nums text-[var(--text-secondary)]">{rangeLabel}</span>
            <div className="flex items-center gap-1">
              <button type="button" onClick={handleReferenceClick} className={BTN_ACCENT}>
                <AtSign size={10} />
                <span>{tr('workspace.files.insert_line_ref', 'Insert @ref')}</span>
              </button>
              <button type="button" onClick={() => setSelRange(null)} className={BTN_SUBTLE} aria-label={tr('workspace.files.clear_selection', 'Clear line selection')}>
                <X size={11} />
              </button>
            </div>
          </div>
        )}

        {!selectedPath ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2">
            <FileCode2 size={22} className="text-[var(--text-muted)]" />
            <p className="text-xs font-medium text-[var(--text-secondary)]">{tr('workspace.files.empty_title', 'No file selected')}</p>
            <p className="text-[11px] text-[var(--text-muted)] max-w-[240px]">
              {tr('workspace.files.empty_hint', 'Choose a file from the tree above to inspect line numbers, reference ranges in chat, or make quick edits.')}
            </p>
          </div>
        ) : loading ? (
          <div className="flex-1 p-4 space-y-2.5" aria-busy="true">
            <div className="h-3 w-2/3 rounded-[4px] bg-[var(--bg-secondary)] animate-pulse motion-reduce:animate-none" />
            <div className="h-3 w-full rounded-[4px] bg-[var(--bg-secondary)] animate-pulse motion-reduce:animate-none" />
            <div className="h-3 w-5/6 rounded-[4px] bg-[var(--bg-secondary)] animate-pulse motion-reduce:animate-none" />
            <div className="h-3 w-3/4 rounded-[4px] bg-[var(--bg-secondary)] animate-pulse motion-reduce:animate-none" />
          </div>
        ) : error || file?.binary ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2.5">
            <FileWarning size={22} className={error ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'} />
            <p className="text-xs font-medium text-[var(--text-primary)]">{fileName}</p>
            <p className={`text-[11px] max-w-[280px] break-words ${error ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}`}>
              {error ?? `${tr('workspace.files.binary_notice', 'Binary file cannot be displayed or edited as text.')}${file?.size !== undefined ? ` (${formatFileSize(file.size)})` : ''}`}
            </p>
            <div className="flex items-center gap-2 pt-1">
              {error ? (
                <button type="button" onClick={() => loadFile(selectedPath)} className={BTN_OUTLINE}>
                  <RotateCw size={11} />
                  <span>{tr('workspace.files.retry', 'Retry')}</span>
                </button>
              ) : (
                <button type="button" onClick={() => window.electronAPI?.system?.showItemInFolder?.(selectedPath)} className={BTN_OUTLINE}>
                  <FolderOpen size={11} />
                  <span>{tr('workspace.reveal_explorer', 'Reveal in Folder')}</span>
                </button>
              )}
              <button type="button" onClick={handleOpenExternal} className={BTN_OUTLINE}>
                <ExternalLink size={11} />
                <span>{tr('workspace.files.open_external', 'Open External')}</span>
              </button>
            </div>
          </div>
        ) : editing ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); handleSave() } }}
            spellCheck={false}
            aria-label={tr('workspace.files.editor_label', 'File editor')}
            className="flex-1 w-full resize-none border-0 outline-none p-3 text-[12px] leading-[1.6] bg-[var(--bg-primary)] text-[var(--text-primary)] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
            style={{ fontFamily: 'var(--font-mono)' }}
          />
        ) : (
          <div
            ref={codeScrollRef}
            onMouseUp={() => { const r = getSelectedCodeLines(codeScrollRef.current); if (r) setSelRange({ anchor: r.start, end: r.end }) }}
            className="flex-1 min-h-0 overflow-auto bg-[var(--bg-primary)]"
          >
            {lines.length === 0 ? (
              <div className="p-4 text-[11px] text-[var(--text-muted)]">{tr('workspace.files.empty_file', 'File is empty (0 lines).')}</div>
            ) : (
              <table className="w-full border-collapse text-[11.5px] leading-[1.55]" style={{ fontFamily: 'var(--font-mono)' }}>
                <tbody>
                  {lines.map((lineText, idx) => {
                    const lineNum = idx + 1
                    const isSelected = normalizedRange !== null && lineNum >= normalizedRange.start && lineNum <= normalizedRange.end
                    return (
                      <tr
                        key={lineNum}
                        data-line={lineNum}
                        className="hover:bg-[var(--bg-secondary)]"
                        style={isSelected ? { backgroundColor: 'color-mix(in srgb, var(--accent) 12%, transparent)' } : undefined}
                      >
                        <td className="w-11 select-none align-top text-right border-r border-[var(--border)] p-0">
                          <button
                            type="button"
                            onClick={(e) => handleLineClick(lineNum, e.shiftKey)}
                            title={tr('workspace.files.line_click_hint', 'Click to select line; Shift+click for range')}
                            className={`w-full px-2 py-0 text-right tabular-nums text-[10.5px] cursor-pointer active:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)] ${
                              isSelected ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {lineNum}
                          </button>
                        </td>
                        <td className="px-2.5 py-0 whitespace-pre text-[var(--text-primary)]">{lineText || ' '}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
