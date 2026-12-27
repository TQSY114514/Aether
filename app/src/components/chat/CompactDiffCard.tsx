import { useMemo, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { ChevronDown, ChevronRight, FileDiff, RotateCcw, WrapText } from 'lucide-react'
import { cleanDiffLines, countDiffLines } from '@/utils/diff'
import { t } from '@/utils/i18n'
import { useMotionTransitions } from '@/utils/motion'

export interface ParsedDiffRow {
  kind: 'add' | 'del' | 'hunk' | 'ctx' | 'meta'
  oldLine: number | null
  newLine: number | null
  text: string
}

const DIFF_TRUNCATED_FOOTER_RE = /^\[(?:…|\.\.\.)\s*diff truncated.*\]$/i

export function parseDiffWithLineNumbers(diff: string, toolName?: string): ParsedDiffRow[] {
  const lines = cleanDiffLines(diff)
  const hasHunkHeader = lines.some((l) => l.startsWith('@@'))
  let footerStartIdx = lines.length
  let lastNonEmptyIdx = lines.length - 1
  while (lastNonEmptyIdx >= 0 && lines[lastNonEmptyIdx].trim() === '') lastNonEmptyIdx -= 1
  if (lastNonEmptyIdx >= 0 && DIFF_TRUNCATED_FOOTER_RE.test(lines[lastNonEmptyIdx].trim())) {
    footerStartIdx = lastNonEmptyIdx
    if (footerStartIdx > 0 && lines[footerStartIdx - 1].trim() === '') {
      footerStartIdx -= 1
    }
  }
  const rows: ParsedDiffRow[] = []
  let oldLn: number | null = toolName === 'write_file' && !hasHunkHeader ? 1 : null
  let newLn: number | null = toolName === 'write_file' && !hasHunkHeader ? 1 : null

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (i >= footerStartIdx) {
      rows.push({ kind: 'meta', oldLine: null, newLine: null, text: line || ' ' })
      continue
    }
    if (line.startsWith('\\')) {
      rows.push({ kind: 'meta', oldLine: null, newLine: null, text: line })
      continue
    }
    if (line.startsWith('@@')) {
      const match = /@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line)
      if (match) {
        oldLn = Number(match[1])
        newLn = Number(match[2])
      }
      rows.push({ kind: 'hunk', oldLine: null, newLine: null, text: line })
      continue
    }
    if (line.startsWith('+')) {
      rows.push({ kind: 'add', oldLine: null, newLine: newLn, text: line })
      if (newLn != null) newLn += 1
      continue
    }
    if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldLine: oldLn, newLine: null, text: line })
      if (oldLn != null) oldLn += 1
      continue
    }
    rows.push({ kind: 'ctx', oldLine: oldLn, newLine: newLn, text: line || ' ' })
    if (oldLn != null) oldLn += 1
    if (newLn != null) newLn += 1
  }

  return rows
}

function rowStyle(kind: 'add' | 'del') {
  const token = kind === 'add' ? 'var(--success)' : 'var(--error)'
  return {
    borderColor: token,
    backgroundColor: `color-mix(in srgb, ${token} 10%, transparent)`,
    color: token,
  }
}

export interface CompactDiffCardProps {
  diff: string
  toolName: string
  filePath?: string
  checkpointId?: number | null
  rollbackState?: 'idle' | 'running' | 'done' | 'error'
  onRevert?: (e?: React.MouseEvent) => void
  defaultOpen?: boolean
}

export default function CompactDiffCard({
  diff,
  toolName,
  filePath,
  checkpointId,
  rollbackState,
  onRevert,
  defaultOpen = true,
}: CompactDiffCardProps) {
  const mt = useMotionTransitions()
  const [open, setOpen] = useState(defaultOpen)
  const [showFull, setShowFull] = useState(false)
  const [wrap, setWrap] = useState(true)

  const parsedRows = useMemo(() => parseDiffWithLineNumbers(diff, toolName), [diff, toolName])
  const { added: addedCount, removed: removedCount } = useMemo(() => countDiffLines(diff), [diff])

  const maxShow = 60
  const isTruncated = parsedRows.length > maxShow
  const displayRows = showFull || !isTruncated ? parsedRows : parsedRows.slice(0, maxShow)
  const actionLabel =
    toolName === 'write_file'
      ? t('diff.title_write')
      : toolName === 'apply_patch'
      ? t('diff.title_patch')
      : t('diff.title_edit')

  return (
    <div
      className="rounded-[8px] border overflow-hidden"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}
    >
      <div
        className="flex items-center gap-1.5 px-2.5 py-1.5"
        style={{ backgroundColor: 'var(--bg-secondary)', borderBottom: open ? '1px solid var(--border)' : 'none' }}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex-1 flex items-center gap-1.5 min-w-0 text-left cursor-pointer rounded-[4px] px-1 py-0.5 -mx-1 hover:bg-[var(--content-bg)]/60 active:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          title={filePath || undefined}
        >
          <FileDiff size={12} style={{ color: 'var(--accent)' }} className="shrink-0" aria-hidden="true" />
          <span className="text-[11px] font-medium shrink-0" style={{ color: 'var(--text-secondary)' }}>
            {actionLabel}
          </span>
          {filePath && (
            <span className="text-[11px] font-mono truncate min-w-0" style={{ color: 'var(--text-primary)' }}>
              {filePath}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1.5 text-[10px] font-mono tabular-nums shrink-0 pl-2">
            {addedCount > 0 && <span style={{ color: 'var(--success)' }}>+{addedCount}</span>}
            {removedCount > 0 && <span style={{ color: 'var(--error)' }}>−{removedCount}</span>}
          </span>
          {open
            ? <ChevronDown size={12} className="shrink-0 opacity-65" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
            : <ChevronRight size={12} className="shrink-0 opacity-65" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />}
        </button>

        <button
          type="button"
          onClick={() => setWrap((v) => !v)}
          aria-pressed={wrap}
          title={wrap ? t('diff.wrap_to_scroll') : t('diff.wrap_to_soft')}
          aria-label={t('diff.wrap_toggle')}
          className="p-1 rounded-[4px] border border-transparent hover:bg-[var(--bg-primary)] active:opacity-80 cursor-pointer transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] shrink-0"
          style={{ color: wrap ? 'var(--accent)' : 'var(--text-muted)' }}
        >
          <WrapText size={11} aria-hidden="true" />
        </button>

        {checkpointId && onRevert && (
          <button
            type="button"
            onClick={onRevert}
            disabled={rollbackState === 'running' || rollbackState === 'done'}
            className="inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[10px] font-medium transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none enabled:active:scale-[0.98] motion-reduce:enabled:active:scale-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-60 disabled:cursor-not-allowed hover:bg-[var(--bg-primary)] cursor-pointer shrink-0"
            style={{
              borderColor: rollbackState === 'done' ? 'var(--success)' : rollbackState === 'error' ? 'var(--error)' : 'var(--border)',
              color: rollbackState === 'done' ? 'var(--success)' : rollbackState === 'error' ? 'var(--error)' : 'var(--text-primary)',
            }}
            title={t('diff.revert_turn_tooltip', '一键撤回本轮修改')}
          >
            <RotateCcw size={10} aria-hidden="true" />
            <span>
              {rollbackState === 'running'
                ? t('tool.rollback.running')
                : rollbackState === 'done'
                ? t('tool.rollback.done')
                : rollbackState === 'error'
                ? t('tool.rollback.error')
                : t('diff.revert_turn', 'Revert')}
            </span>
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <m.div
            key="diff-body"
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0, pointerEvents: 'auto', transition: mt.soft }}
            exit={{ opacity: 0, y: -2, pointerEvents: 'none', transition: mt.exit }}
          >
            <div className="relative">
              <div
                className="overflow-x-auto max-h-64 overflow-y-auto py-1 font-mono text-[11px] leading-[1.55]"
                style={{ backgroundColor: 'var(--bg-primary)' }}
              >
                {displayRows.map((row, i) => {
                  if (row.kind === 'hunk') {
                    return (
                      <div
                        key={i}
                        className={`px-2.5 py-0.5 text-[10px] font-semibold my-0.5 ${
                          wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                        }`}
                        style={{ color: 'var(--accent)', backgroundColor: 'var(--bg-secondary)' }}
                      >
                        {row.text}
                      </div>
                    )
                  }
                  if (row.kind === 'meta') {
                    return (
                      <div
                        key={i}
                        className="flex items-start px-2.5 py-px text-[10px] italic opacity-70"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span className="w-9 shrink-0" aria-hidden="true" />
                        <span className={wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}>{row.text}</span>
                      </div>
                    )
                  }
                  const lineNo = row.kind === 'del' ? row.oldLine : row.newLine
                  const isChanged = row.kind === 'add' || row.kind === 'del'
                  return (
                    <div
                      key={i}
                      className={`flex items-start border-l-2 ${isChanged ? '' : 'border-transparent'}`}
                      style={isChanged ? rowStyle(row.kind as 'add' | 'del') : { color: 'var(--text-secondary)' }}
                    >
                      <span className="w-9 shrink-0 text-right pr-2 select-none opacity-55 tabular-nums">
                        {lineNo != null ? lineNo : ''}
                      </span>
                      <span
                        className={`flex-1 min-w-0 pr-2.5 py-px ${
                          wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                        }`}
                      >
                        {row.text}
                      </span>
                    </div>
                  )
                })}
              </div>

              {isTruncated && !showFull && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-8"
                  style={{ background: 'linear-gradient(to top, var(--bg-primary), transparent)' }}
                />
              )}
            </div>

            {isTruncated && !showFull && (
              <button
                type="button"
                onClick={() => setShowFull(true)}
                className="w-full text-[10.5px] font-medium py-1.5 border-t hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer"
                style={{ color: 'var(--text-secondary)', borderColor: 'var(--border)' }}
              >
                {t('diff.expand_all_lines', parsedRows.length)}
              </button>
            )}
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}
