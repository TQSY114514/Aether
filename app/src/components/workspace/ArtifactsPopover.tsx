import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { t } from '@/utils/i18n'
import { useMotionTransitions } from '@/utils/motion'
import type { ExtractedArtifact, PreviewKind, PreviewTarget } from './workspaceState'

export interface ArtifactModifiedFile {
  path: string
  added?: number
  removed?: number
  status?: 'created' | 'modified' | 'deleted'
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

function isWindowsPath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || isWindowsPath(p)
}

function resolveFilePath(filePath: string, cwd: string | null): string {
  if (!cwd || isAbsolutePath(filePath)) return filePath
  const win = isWindowsPath(cwd)
  const sep = win ? '\\' : '/'
  const base = cwd.replace(win ? /[\\/]+$/ : /\/+$/, '')
  const rel = win
    ? filePath.replace(/^[\\/]+/, '').replace(/[\\/]/g, '\\')
    : filePath.replace(/^\/+/, '')
  return `${base}${sep}${rel}`
}

function getBasename(p: string, cwd: string | null): string {
  const isWin = isWindowsPath(p) || Boolean(cwd && isWindowsPath(cwd))
  const parts = isWin ? p.split(/[\\/]/) : p.split('/')
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i]) return parts[i]
  }
  return p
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
  const mt = useMotionTransitions()
  const [open, setOpen] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const closingRef = useRef(false)

  const totalCount = modifiedFiles.length + artifacts.length

  const closeMenu = useCallback((restoreFocus = false) => {
    closingRef.current = true
    setOpen(false)
    if (restoreFocus) {
      queueMicrotask(() => triggerRef.current?.focus())
    }
  }, [])

  const copyText = useCallback(async (text: string, label: string) => {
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
  }, [toast])

  useEffect(() => {
    if (totalCount === 0) {
      setOpen(false)
      setSelectedKey(null)
    }
  }, [totalCount])

  useEffect(() => {
    if (!open) {
      setSelectedKey(null)
      return
    }
    closingRef.current = false
    const focusFirst = () => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      first?.focus()
    }
    const raf = window.requestAnimationFrame(focusFirst)
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closeMenu(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu(true)
        return
      }
      if (!menuRef.current) return
      if (!rootRef.current?.contains(document.activeElement)) return
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const items = Array.from(
        menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      )
      if (items.length === 0) return
      e.preventDefault()
      const idx = items.indexOf(document.activeElement as HTMLButtonElement)
      let nextIdx = 0
      if (e.key === 'Home') nextIdx = 0
      else if (e.key === 'End') nextIdx = items.length - 1
      else if (e.key === 'ArrowDown') nextIdx = idx < 0 ? 0 : (idx + 1) % items.length
      else if (e.key === 'ArrowUp') nextIdx = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length
      items[nextIdx]?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, closeMenu])

  const resolvedFiles = useMemo(
    () =>
      modifiedFiles.map((f) => {
        const fAbs = (f as { absPath?: string }).absPath
        return {
          ...f,
          fullPath: fAbs || resolveFilePath(f.path, cwd),
          basename: getBasename(f.path, cwd),
        }
      }),
    [modifiedFiles, cwd]
  )

  if (totalCount === 0) return null

  const runActionOnce = (fn: () => void) => {
    if (closingRef.current) return
    closingRef.current = true
    fn()
    closeMenu(true)
  }

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onBlur={(e) => {
        if (open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) {
          closeMenu(false)
        }
      }}
    >
      <Tooltip text={t('outputs.tooltip')}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => (open ? closeMenu(false) : setOpen(true))}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t('outputs.aria', totalCount)}
          className="relative h-7 w-7 inline-flex items-center justify-center rounded-[6px] border cursor-pointer transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] hover:bg-[var(--bg-secondary)] active:opacity-85"
          style={
            open
              ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
              : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }
          }
        >
          <Layers size={12.5} aria-hidden="true" />
          <span
            className="absolute -top-1.5 -right-1.5 min-w-[15px] h-[15px] px-1 inline-flex items-center justify-center rounded-full text-[9.5px] font-mono font-semibold tabular-nums leading-none"
            style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-primary)' }}
          >
            {totalCount > 99 ? '99+' : totalCount}
          </span>
        </button>
      </Tooltip>

      <AnimatePresence>
        {open && (
          <m.div
            key="artifacts-popover"
            ref={menuRef}
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1, pointerEvents: 'auto', transition: mt.snappy }}
            exit={{ opacity: 0, y: -4, scale: 0.97, pointerEvents: 'none', transition: mt.exit }}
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
                {t('outputs.title')}
              </span>
              <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {totalCount}
              </span>
            </div>

            <div className="max-h-80 overflow-y-auto overscroll-contain p-1.5 space-y-1">
              {resolvedFiles.map((file) => {
                const key = `file:${file.path}`
                const expanded = selectedKey === key
                const isDeleted = file.status === 'deleted'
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
                      role="menuitem"
                      onClick={() => setSelectedKey((cur) => (cur === key ? null : key))}
                      aria-expanded={expanded}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-left cursor-pointer hover:bg-[var(--bg-secondary)] active:opacity-85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors"
                    >
                      <FileText
                        size={14}
                        className="shrink-0"
                        style={{ color: isDeleted ? 'var(--text-muted)' : 'var(--accent)' }}
                        aria-hidden="true"
                      />
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`text-[12px] font-semibold truncate ${isDeleted ? 'line-through opacity-75' : ''}`}
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {file.basename}
                          </span>
                          {isDeleted && (
                            <span
                              className="text-[9.5px] font-medium px-1 py-px rounded-[4px] border shrink-0"
                              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            >
                              {t('outputs.deleted')}
                            </span>
                          )}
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
                          animate={{ opacity: 1, y: 0, pointerEvents: 'auto', transition: mt.snappy }}
                          exit={{ opacity: 0, y: -2, pointerEvents: 'none', transition: mt.exit }}
                          className="px-1.5 pb-1.5 pt-0.5 space-y-0.5"
                        >
                          {!isDeleted && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => runActionOnce(() => onOpenFileInRail(file.fullPath))}
                                className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                <Eye size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                                <span>{t('outputs.preview')}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => runActionOnce(() => {
                                  window.electronAPI?.system?.openPath?.(file.fullPath, { sessionId })
                                    .then((res) => {
                                      if (res && res.ok === false) {
                                        toast(res.error || t('common.failed', 'Operation failed'), { type: 'error' })
                                      }
                                    })
                                    .catch((err) => {
                                      toast((err as Error)?.message || t('common.failed', 'Operation failed'), { type: 'error' })
                                    })
                                })}
                                className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                <ExternalLink size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                                <span>{t('outputs.open_default')}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => runActionOnce(() => {
                                  window.electronAPI?.system?.showItemInFolder?.(file.fullPath)
                                    .then((res) => {
                                      if (res && res.ok === false) {
                                        toast(res.error || t('common.failed', 'Operation failed'), { type: 'error' })
                                      }
                                    })
                                    .catch((err) => {
                                      toast((err as Error)?.message || t('common.failed', 'Operation failed'), { type: 'error' })
                                    })
                                })}
                                className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                <FolderOpen size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                                <span>{t('outputs.reveal')}</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => runActionOnce(() => { void copyText(file.fullPath, t('outputs.path_copied')) })}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Copy size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{t('outputs.copy_path')}</span>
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
                      role="menuitem"
                      onClick={() => setSelectedKey((cur) => (cur === key ? null : key))}
                      aria-expanded={expanded}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-left cursor-pointer hover:bg-[var(--bg-secondary)] active:opacity-85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors"
                    >
                      <Icon size={14} className="shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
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
                          animate={{ opacity: 1, y: 0, pointerEvents: 'auto', transition: mt.snappy }}
                          exit={{ opacity: 0, y: -2, pointerEvents: 'none', transition: mt.exit }}
                          className="px-1.5 pb-1.5 pt-0.5 space-y-0.5"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => runActionOnce(() => {
                              onOpenArtifact({
                                kind: art.kind,
                                title: art.title,
                                content: art.content,
                                language: art.language,
                                sourceMessageId: art.messageId,
                              })
                            })}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Eye size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{t('outputs.preview')}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => runActionOnce(() => { void copyText(art.content, t('outputs.content_copied')) })}
                            className="w-full flex items-center gap-2 px-2 py-1 rounded-[5px] text-[11.5px] cursor-pointer hover:bg-[var(--content-bg)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Copy size={12} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            <span>{t('outputs.copy_content')}</span>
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
