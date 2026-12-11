// Sidebar file tree: lazily lists the current session's workspace via a
// containment-checked fs:list-dir IPC. Clicking a file dispatches an
// 'aether:open-file' CustomEvent with the absolute path — ChatInput listens
// and inserts an @reference at the cursor.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, ChevronDown, ChevronRight, Copy, ExternalLink, File as FileIcon, Folder, FolderOpen, RefreshCw } from 'lucide-react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'

function parentDirOf(p: string): string | null {
  const clean = p.replace(/[\\/]+$/, '')
  if (!clean || clean === '/' || /^[a-zA-Z]:$/.test(clean)) return null
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (idx < 0) return null
  const parent = clean.slice(0, idx)
  if (/^[a-zA-Z]:$/.test(parent)) return parent + '\\'
  return parent || '/'
}

interface FsEntry {
  name: string
  isDir: boolean
}

function baseName(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

export interface FileTreeProps {
  rootPath?: string | null
  alwaysOpen?: boolean
  showHeader?: boolean
  className?: string
}

export default function FileTree({
  rootPath,
  alwaysOpen = false,
  showHeader = true,
  className = '',
}: FileTreeProps = {}) {
  const currentSessionId = useStore((s) => s.currentSessionId)
  const sessions = useStore((s) => s.sessions)
  const sessionConfigs = useStore((s) => s.sessionConfigs)
  const currentSession = sessions.find((s) => s.id === currentSessionId)
  const activeCwd = currentSession?.cwd || (currentSessionId ? sessionConfigs[currentSessionId]?.workspace : null) || null
  const isAlwaysOpen = Boolean(alwaysOpen)
  const [open, setOpen] = useState(isAlwaysOpen)
  const [root, setRoot] = useState<string | null>(null)
  const [cache, setCache] = useState<Map<string, FsEntry[]>>(new Map())
  const cacheRef = useRef<Map<string, FsEntry[]>>(new Map())
  const dirGenRef = useRef<Map<string, number>>(new Map())
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pathDraft, setPathDraft] = useState('')
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path: string } | null>(null)

  useEffect(() => {
    if (isAlwaysOpen) {
      setOpen(true)
    }
  }, [isAlwaysOpen])

  const loadDir = async (dir: string, force = false) => {
    if (!force && cacheRef.current.has(dir)) return
    const gen = (dirGenRef.current.get(dir) || 0) + 1
    dirGenRef.current.set(dir, gen)
    setLoading(true)
    setError(null)
    let entries: FsEntry[] = []
    let err: string | null = null
    try {
      // Pass undefined so FileTree can jump freely across directories without workspace confinement.
      const res = await window.electronAPI?.fs?.listDir(dir, undefined)
      if (dirGenRef.current.get(dir) !== gen) return
      if (res?.ok) entries = res.entries || []
      else err = res?.error || 'read_failed'
    } catch {
      if (dirGenRef.current.get(dir) !== gen) return
      err = 'read_failed'
    }
    setCache((prev) => {
      const next = new Map(prev)
      next.set(dir, entries)
      cacheRef.current = next
      return next
    })
    setError(err)
    setLoading(false)
  }

  const jumpToDir = (target: string) => {
    const clean = target.trim()
    if (!clean) return
    setRoot(clean)
    setPathDraft(clean)
    setExpanded({})
    loadDir(clean, true)
  }

  // Listen for cross-directory jump requests from chat messages/tool cards.
  useEffect(() => {
    const onBrowseDir = (e: Event) => {
      const dir = (e as CustomEvent<string>).detail
      if (dir) {
        setOpen(true)
        jumpToDir(dir)
      }
    }
    window.addEventListener('aether:browse-dir', onBrowseDir)
    return () => window.removeEventListener('aether:browse-dir', onBrowseDir)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Follow the initial session directory, while allowing free jumps afterward.
  useEffect(() => {
    let cancelled = false
    setRoot(null)
    cacheRef.current = new Map()
    setCache(new Map())
    setExpanded({})
    setError(null)
    const resolveRoot = async () => {
      if (rootPath) {
        if (!cancelled) {
          setRoot(rootPath)
          setPathDraft(rootPath)
          loadDir(rootPath)
        }
        return
      }
      try {
        const r = await window.electronAPI?.agent?.getWorkspace(currentSessionId ?? undefined)
        if (!cancelled) {
          const finalRoot = r || activeCwd || null
          if (finalRoot) {
            setRoot(finalRoot)
            setPathDraft(finalRoot)
            loadDir(finalRoot)
          }
        }
      } catch {
        if (!cancelled && activeCwd) {
          setRoot(activeCwd)
          setPathDraft(activeCwd)
          loadDir(activeCwd)
        }
      }
    }
    resolveRoot()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootPath, currentSessionId, activeCwd])

  // Close the context menu on any outside click.
  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close)
    }
  }, [ctxMenu])

  const toggleDir = (dir: string) => {
    setExpanded((prev) => ({ ...prev, [dir]: !prev[dir] }))
    loadDir(dir)
  }

  const onFile = (path: string) => {
    window.dispatchEvent(new CustomEvent('aether:open-file', { detail: path }))
  }

  const openFileExternally = (path: string) => {
    window.electronAPI?.system?.openPath?.(path)
  }

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path)
    } catch {}
  }

  const renderRows = (dir: string, depth: number): ReactNode[] => {
    if (depth > 8) return [] // guard against pathological nesting
    const entries = cache.get(dir) || []
    return entries.map((e) => {
      const full = `${dir}/${e.name}`
      if (!e.isDir) {
        return (
          <div
            key={full}
            className="flex items-center gap-1.5 pr-1 rounded-md cursor-pointer hover:bg-[var(--bg-secondary)] transition-colors"
            style={{ paddingLeft: depth * 12 + 6 }}
            onClick={() => onFile(full)}
            onDoubleClick={() => openFileExternally(full)}
            onContextMenu={(ev) => {
              ev.preventDefault()
              setCtxMenu({ x: ev.clientX, y: ev.clientY, path: full })
            }}
          >
            <span className="w-[12px] shrink-0" />
            <FileIcon size={13} className="shrink-0 text-[var(--text-muted)]" />
            <span className="truncate text-[12px]" style={{ color: 'var(--text-primary)' }}>{e.name}</span>
          </div>
        )
      }
      const isOpen = !!expanded[full]
      return (
        <div key={full}>
          <div
            className="flex items-center gap-1 pr-1 rounded-md cursor-pointer hover:bg-[var(--bg-secondary)] transition-colors"
            style={{ paddingLeft: depth * 12 + 6 }}
            onClick={() => toggleDir(full)}
            onContextMenu={(ev) => {
              ev.preventDefault()
              setCtxMenu({ x: ev.clientX, y: ev.clientY, path: full })
            }}
          >
            {isOpen ? (
              <ChevronDown size={12} className="shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight size={12} className="shrink-0 text-[var(--text-muted)]" />
            )}
            {isOpen ? (
              <FolderOpen size={13} className="shrink-0" style={{ color: 'var(--accent)' }} />
            ) : (
              <Folder size={13} className="shrink-0" style={{ color: 'var(--accent)' }} />
            )}
            <span className="truncate text-[12px]" style={{ color: 'var(--text-primary)' }}>{e.name}</span>
          </div>
          {isOpen && renderRows(full, depth + 1)}
        </div>
      )
    })
  }

  return (
    <div
      className={`file-tree-container ${isAlwaysOpen ? 'flex flex-col h-full min-h-0' : 'px-2 pt-1'} ${className}`}
      style={showHeader ? { borderBottom: '1px solid var(--border)' } : undefined}
    >
      {showHeader && (
        <div
          className="flex items-center gap-1 px-2 py-1.5 rounded-lg cursor-pointer select-none hover:bg-[var(--bg-secondary)] transition-colors"
          onClick={() => {
            if (!isAlwaysOpen) setOpen(!open)
          }}
        >
          <FolderOpen size={13} className="shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="flex-1 text-left truncate text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            {t('filetree.files', '项目文件')}
          </span>
          <button
            className="p-1 rounded hover:bg-[var(--border)] shrink-0"
            title={t('filetree.refresh')}
            onClick={(e) => {
              e.stopPropagation()
              cacheRef.current = new Map()
              setCache(new Map())
              if (root) loadDir(root, true)
            }}
          >
            <RefreshCw size={11} className="text-[var(--text-muted)]" />
          </button>
          {!isAlwaysOpen && (
            <ChevronDown
              size={12}
              className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
              style={{ color: 'var(--text-muted)' }}
            />
          )}
        </div>
      )}
      {(open || isAlwaysOpen) && (
        <div
          className={`${isAlwaysOpen ? 'flex-1 min-h-0 overflow-y-auto p-1.5' : 'max-h-56 overflow-y-auto mb-1.5'} rounded-lg border`}
          style={{ borderColor: 'var(--border)' }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              jumpToDir(pathDraft)
            }}
            className="flex items-center gap-1 px-1.5 py-1 border-b"
            style={{ borderColor: 'var(--border)' }}
          >
            {root && parentDirOf(root) && (
              <button
                type="button"
                onClick={() => {
                  const p = parentDirOf(root)
                  if (p) jumpToDir(p)
                }}
                title={t('filetree.parent_dir', '上级目录')}
                aria-label={t('filetree.parent_dir', '上级目录')}
                className="p-0.5 rounded hover:bg-[var(--bg-secondary)] text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer transition-colors motion-reduce:transition-none active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                <ArrowUp size={11} />
              </button>
            )}
            <input
              type="text"
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              placeholder={t('filetree.go_placeholder', '输入路径跳转…')}
              className="flex-1 min-w-0 bg-transparent text-[10.5px] font-mono outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </form>
          {loading && !root && (
            <div className="px-2 py-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>…</div>
          )}
          {!root && !loading && (
            <div className="px-2 py-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('filetree.no_workspace')}</div>
          )}
          {error && (
            <div className="px-2 py-1.5 text-[11px]" style={{ color: 'var(--error)' }}>
              {t('filetree.read_failed')}
            </div>
          )}
          {root && renderRows(root, 0)}
        </div>
      )}
      {ctxMenu && (
        <div
          className="fixed z-[120] rounded-lg border shadow-lg py-1 min-w-[160px]"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 180),
            top: Math.min(ctxMenu.y, window.innerHeight - 90),
            backgroundColor: 'var(--bg-primary)',
            borderColor: 'var(--border)',
          }}
        >
          <button
            onClick={() => {
              openFileExternally(ctxMenu.path)
              setCtxMenu(null)
            }}
            className="w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 hover:bg-[var(--bg-secondary)] transition-colors"
            style={{ color: 'var(--text-primary)' }}
          >
            <ExternalLink size={11} /> {t('filetree.open_file', '打开文件')}
          </button>
          <button
            onClick={() => {
              copyPath(ctxMenu.path)
              setCtxMenu(null)
            }}
            className="w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 hover:bg-[var(--bg-secondary)] transition-colors"
            style={{ color: 'var(--text-primary)' }}
          >
            <Copy size={11} /> {t('filetree.copy_path')}
          </button>
          <button
            onClick={async () => {
              await window.electronAPI?.system?.showItemInFolder?.(ctxMenu.path)
              setCtxMenu(null)
            }}
            className="w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 hover:bg-[var(--bg-secondary)] transition-colors"
            style={{ color: 'var(--text-primary)' }}
          >
            <ExternalLink size={11} /> {t('workspace.reveal_explorer')}
          </button>
        </div>
      )}
    </div>
  )
}