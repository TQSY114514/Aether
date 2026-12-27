import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import {
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  GitBranch,
  Layers,
  Sparkles,
} from 'lucide-react'
import Tooltip from '@/components/Tooltip'
import { useUI } from '@/components/ui/feedback'
import { getLang, t } from '@/utils/i18n'
import { FAST_EXIT, SPRING_SNAPPY } from '@/utils/motion'
import type { ExtractedArtifact, PreviewKind, PreviewTarget } from './workspaceState'

export interface ArtifactModifiedFile {
  path: string
  added?: number
  removed?: number
  summary?: string
}

export interface ArtifactsPopoverProps {
  sessionId: number | null
  cwd: string | null
  modifiedFiles: ArtifactModifiedFile[]
  artifacts: ExtractedArtifact[]
  onOpenArtifact: (target: PreviewTarget) => void
  onOpenFileInRail: (path: string) => void
}

function tr(en: string, zh: string): string {
  return getLang().startsWith('zh') ? zh : en
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

function resolveFilePath(filePath: string, cwd: string | null): string {
  const clean = filePath.trim()
  if (!cwd || isAbsolutePath(clean)) return clean
  const sep = cwd.includes('\\') && !cwd.includes('/') ? '\\' : '/'
  const base = cwd.replace(/[\\/]+$/, '')
  const rel = clean.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep)
  return `${base}${sep}${rel}`
}

function getBasename(p: string): string {
  const norm = p.replace(/\\/g, '/')
  return norm.split('/').filter(Boolean).pop() || p
}

function artifactIcon(kind: PreviewKind) {
  switch (kind) {
    case 'csv':
      return FileSpreadsheet
    case 'mermaid':
      return GitBranch
    case 'html':
    case 'svg':
    case 'code':
      return FileCode2
    default:
      return FileText
  }
}

export default function ArtifactsPopover({
  sessionId,
  cwd,
  modifiedFiles,
  artifacts,
  onOpenArtifact,
  onOpenFileInRail,
}: ArtifactsPopoverProps) {
  const { toast } = useUI()
  const [open, setOpen] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const totalCount = modifiedFiles.length + artifacts.length

  useEffect(() => {
    if (!open) {
      setSelectedKey(null)
      return
    }
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const resolvedFiles = useMemo(
    () =>
      modifiedFiles.map((f) => ({
        ...f,
        fullPath: resolveFilePath(f.path, cwd),
        basename: getBasename(f.path),
      })),
    [modifiedFiles, cwd]
  )

  if (totalCount === 0) return null

  const copyText = async (text: string, label: string) => {
    try {
      const write = window.electronAPI?.system?.clipboardWrite
      if (typeof write === 'function') {
        const res = await write(text)
        if (res && typeof res === 'object' && 'ok' in res && !res.ok) {
          throw new Error('clipboard failed')
        }
      } else {
        await navigator.clipboard.writeText(text)
      }
      toast(label, { type: 'success' })
    } catch {
      toast(t('common.copy_failed'), { type: 'error' })
    }
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Tooltip text={tr('Outputs & changed files', '产出与已修改文件')}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={tr(`Outputs (${totalCount})`, `产出（${totalCount}）`)}
          className="relative h-7 w-7 inline-flex items-center justify-center rounded-[6px] border cursor-pointer transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] hover:bg-[var(--bg-secondary)]"
          style={
            open
              ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
              : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }
          }
        >
          <Layers size={12.5} aria-hidden="true" />
          <span
            className="absolute -top-1.5 -right-1.5 min-w-[15px] h-[15px] px-1 inline-flex items-center justify-center rounded-full text-[9.5px] font-mono font-semibold tabular-nums leading-none"
            style={{
              backgroundColor: open ? 'var(--text-primary)' : 'var(--text-primary)',
              color: 'var(--bg-primary)',
            }}
          >
            {totalCount > 99 ? '99+' : totalCount}
          </span>
        </button>
      </Tooltip>

      <AnimatePresence>
        {open && (
          <m.div
            key="artifacts-popover"
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: SPRING_SNAPPY }}
            exit={{ opacity: 0, y: -4, scale: 0.97, transition: FAST_EXIT }}
            style={{
              backgroundColor: 'var(--elevated-bg, var(--bg-primary))',
              borderColor: 'var(--border)',
              boxShadow: 'var(--shadow-lg)',
              transformOrigin: 'top right',
            }}
            className="absolute right-0 top-full mt-1.5 w-72 rounded-[10px] border z-40 overflow-hidden"
          >
            <div
              className="flex items-center justify-between px-3 py-2 border-b"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
            >
              <span className="font-heading text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {tr('Outputs', '产出')}
              </span>
              <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {totalCount}
              </span>
            </div>

            <div className="max-h-80 overflow-y-auto overscroll-contain p-1.5 space-y-1">
              {resolvedFiles.map((file) => {
                const key = `file:${file.path}`
                const expanded = selectedKey === key
                const hasDiffCounts = Boolean((file.added && file.added > 0) || (file.removed && file.removed > 0))
                return (
                  <div
                    key={key}
                    className="rounded-[7px] border transition-colors"
                    style={{
                      borderColor: expanded ? 'var(--border)' : 'transparent',
                      backgroundColor: expanded ? 'var(--bg-secondary)' : 'transparent',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedKey((cur) => (cur === key ? null : key))}
                      aria-expanded={expanded}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-left cursor-pointer hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors"
                    >
                      <span
                        className="w-6 h-6 rounded-[5px] flex items-center justify-center shrink-0"
                        style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 12%, transparent)', color: 'var(--accent)' }}
                      >
                        <FileText size={12.5} aria-hidden="true" />
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {file.basename}
                          </span>
                          {hasDiffCounts && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-mono tabular-nums shrink-0">
                              {file.added ? <span style={{ color: 'var(--success)' }}>+{file.added}</span> : null}
                              {file.removed ? <span style={{ color: 'var(--error)' }}>−{file.removed}</span> : null}
                            </span>
                          )}
                        </span>
                        <span className="block text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {file.summary || file.path}
                        </span>
                      </span>
                      <ChevronRight
                        size={12}
                        className={`shrink-0 transition-transform duration-[var(--dur-fast)] motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
                        style={{ color: 'var(--text-muted)' }}
                        aria-hidden="true"
                      />
                    </button>

                    <AnimatePresence initial={false}>
                      {expanded && (
                        <m.div
                          initial={{ opacity: 0, y: -3 }}
                          animate={{ opacity: 1, y: 0, transition: SPRING_SNAPPY }}
                          exit={{ opacity: 0, y: -2, transition: FAST_EXIT }}
                          className="px-1.5 pb-1.5 pt-0.5 space-y-0.5"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => { onOpenFileInRail(file.fullPath); setOpen(false) }}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Eye size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{tr('Preview in rail', '在侧栏预览')}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              window.electronAPI?.system?.openPath?.(file.fullPath, { sessionId }).catch(() => {})
                              setOpen(false)
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <ExternalLink size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{tr('Open with default app', '用默认应用打开')}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              window.electronAPI?.system?.showItemInFolder?.(file.fullPath).catch(() => {})
                              setOpen(false)
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <FolderOpen size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{tr('Reveal in folder', '在资源管理器中显示')}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              void copyText(file.fullPath, tr('Path copied', '路径已复制'))
                              setOpen(false)
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Copy size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{tr('Copy path', '复制路径')}</span>
                          </button>
                        </m.div>
                      )}
                    </AnimatePresence>
                  </div>
                )
              })}

              {artifacts.map((art) => {
                const key = `art:${art.id}`
                const expanded = selectedKey === key
                const Icon = artifactIcon(art.kind)
                return (
                  <div
                    key={key}
                    className="rounded-[7px] border transition-colors"
                    style={{
                      borderColor: expanded ? 'var(--border)' : 'transparent',
                      backgroundColor: expanded ? 'var(--bg-secondary)' : 'transparent',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedKey((cur) => (cur === key ? null : key))}
                      aria-expanded={expanded}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-left cursor-pointer hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors"
                    >
                      <span
                        className="w-6 h-6 rounded-[5px] flex items-center justify-center shrink-0"
                        style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 12%, transparent)', color: 'var(--accent)' }}
                      >
                        <Icon size={12.5} aria-hidden="true" />
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {art.title}
                        </span>
                        <span className="flex items-center gap-1 text-[10.5px] font-mono uppercase truncate" style={{ color: 'var(--text-muted)' }}>
                          <Sparkles size={9.5} aria-hidden="true" />
                          <span>{art.language || art.kind}</span>
                        </span>
                      </span>
                      <ChevronRight
                        size={12}
                        className={`shrink-0 transition-transform duration-[var(--dur-fast)] motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
                        style={{ color: 'var(--text-muted)' }}
                        aria-hidden="true"
                      />
                    </button>

                    <AnimatePresence initial={false}>
                      {expanded && (
                        <m.div
                          initial={{ opacity: 0, y: -3 }}
                          animate={{ opacity: 1, y: 0, transition: SPRING_SNAPPY }}
                          exit={{ opacity: 0, y: -2, transition: FAST_EXIT }}
                          className="px-1.5 pb-1.5 pt-0.5 space-y-0.5"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onOpenArtifact({
                                kind: art.kind,
                                title: art.title,
                                content: art.content,
                                language: art.language,
                                sourceMessageId: art.messageId,
                              })
                              setOpen(false)
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Eye size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{tr('Preview in rail', '在侧栏预览')}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              void copyText(art.content, tr('Content copied', '内容已复制'))
                              setOpen(false)
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Copy size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{tr('Copy content', '复制内容')}</span>
                          </button>
                        </m.div>
                      )}
                    </AnimatePresence>
                  </div>
                )
              })}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}
