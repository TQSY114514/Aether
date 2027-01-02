import { useState, useEffect, useRef } from 'react'
import { useStore } from '@/store'
import { Plus, Trash2, Download, Upload, Search, Tag, AlertTriangle, Check, X, Brain, FileText, RefreshCw, Layers } from 'lucide-react'
import { t } from '@/utils/i18n'
import { useUI } from '@/components/ui/feedback'
import { useVirtualizer } from '@tanstack/react-virtual'
import { parseMemoryImport } from '@/utils/memoryImport'

const TYPE_COLORS: Record<string, string> = {
  entity: '#2563EB', fact: '#16A34A', context: '#D97706', relation: '#0284C7', project: '#0D9488', digest: 'var(--badge-digest)',
}

// 记忆来源 → 展示标签/颜色。origin 由自动记忆链路写入：user=手动添加、
// assistant=agent 自动提取、external=外部内容(不可信,注入时降权)。
const ORIGIN_META: Record<string, { label: string; color: string }> = {
  assistant: { label: 'AI 提取', color: '#16A34A' },
  user: { label: '手动', color: '#6B7280' },
  external: { label: '外部内容', color: '#D97706' },
}

export default function MemoryPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [entries, setEntries] = useState<{ id: number; content: string; type: string; created_at: string; access_count: number; last_accessed_at: string | null; source_session_id: number | null; confidence: number; conflicts_with: number | null; origin: string; workspace?: string | null }[]>([])
  const [newContent, setNewContent] = useState('')
  const [newType, setNewType] = useState('fact')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editContent, setEditContent] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  // Project Brain: 作用域过滤 —— all=全部 / global=非项目作用域记忆 /
  // project=带 workspace 的项目记忆。列表已在服务端按当前 workspace 预限定
  // （memory.list({workspace})），这里只做展示层二次过滤。
  const [scopeFilter, setScopeFilter] = useState<'all' | 'global' | 'project'>('all')
  const [conflicts, setConflicts] = useState<{ memoryId: number; content: string; conflictingId: number; conflictingContent: string }[]>([])
  const [showConflicts, setShowConflicts] = useState(false)
  const [resolving, setResolving] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [deleted, setDeleted] = useState<{ content: string; type: string; source_session_id: number | null; workspace: string | null } | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { toast, confirm } = useUI()

  // Active session's workspace (session.config `workspace`, falling back to
  // the global agent_workspace_root). memory.list({workspace}) pre-scopes at
  // the source so rows from *other* workspaces never reach this page —
  // the all/global/project pills only shape what is already scoped.
  const [activeWorkspace, setActiveWorkspace] = useState<string | null>(null)
  const [fileStatus, setFileStatus] = useState<{ exists: boolean; path: string; mtime: number | null; lineCount: number } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [consolidating, setConsolidating] = useState(false)

  const loadFileStatus = async (workspace: string | null) => {
    if (!workspace) {
      setFileStatus(null)
      return
    }
    try {
      const status = await window.electronAPI.memory.fileStatus(workspace)
      setFileStatus(status)
    } catch {
      setFileStatus(null)
    }
  }

  const loadEntries = async () => {
    let workspace: string | null = null
    try {
      const sessionId = useStore.getState().currentSessionId
      if (sessionId) workspace = (await window.electronAPI.agent.getWorkspace(sessionId)) || null
    } catch { /* no workspace context — fall back to global list */ }
    setActiveWorkspace(workspace)
    loadFileStatus(workspace)
    const memories = await window.electronAPI.memory.list(workspace ? { workspace } : undefined)
    setEntries(memories || [])
    const conf = await window.electronAPI.memory.conflicts()
    setConflicts(conf)
    setLoading(false)
  }

  const handleProjectWorkspace = async () => {
    if (!activeWorkspace) return
    setSyncing(true)
    try {
      const res = await window.electronAPI.memory.projectWorkspace(activeWorkspace)
      if (res.success) {
        toast(t('memory.project_success', res.count), { type: 'success' })
        await loadFileStatus(activeWorkspace)
      } else {
        toast(res.error || t('memory.export_failed'), { type: 'error' })
      }
    } catch (err: any) {
      toast(err?.message || t('memory.export_failed'), { type: 'error' })
    } finally {
      setSyncing(false)
    }
  }

  const handleSyncFromFile = async () => {
    if (!activeWorkspace) return
    setSyncing(true)
    try {
      const res = await window.electronAPI.memory.syncFromFile(activeWorkspace)
      if (res.success) {
        toast(t('memory.sync_success', res.added, res.removed), { type: 'success' })
        await loadEntries()
      } else {
        toast(res.error || t('memory.sync_failed'), { type: 'error' })
      }
    } catch (err: any) {
      toast(err?.message || t('memory.sync_failed'), { type: 'error' })
    } finally {
      setSyncing(false)
    }
  }

  useEffect(() => { loadEntries() }, [])

  const handleAdd = async () => {
    if (!newContent.trim()) return
    const currentSessionId = useStore.getState().currentSessionId
    await window.electronAPI.memory.create({
      content: newContent.trim(),
      type: newType,
      source_session_id: currentSessionId || null,
      workspace: activeWorkspace || null,
    })
    setNewContent('')
    setNewType('fact')
    loadEntries()
  }

  const handleEdit = async (id: number) => {
    if (!editContent.trim()) return
    await window.electronAPI.memory.update(id, { content: editContent.trim() })
    setEditingId(null)
    loadEntries()
  }

  const handleDelete = async (id: number) => {
    const target = entries.find(e => e.id === id)
    await window.electronAPI.memory.delete(id)
    if (target) {
      // Keep the workspace scope in the undo payload: recreating a project
      // memory as global would silently change injection behavior.
      setDeleted({ content: target.content, type: target.type, source_session_id: target.source_session_id ?? null, workspace: target.workspace ?? null })
      if (undoTimer.current) clearTimeout(undoTimer.current)
      undoTimer.current = setTimeout(() => setDeleted(null), 8000)
    }
    loadEntries()
  }

  const handleUndo = async () => {
    if (!deleted) return
    try {
      await window.electronAPI.memory.create({
        content: deleted.content,
        type: deleted.type,
        source_session_id: deleted.source_session_id ?? undefined,
        workspace: deleted.workspace ?? undefined,
      })
      toast('已恢复删除的记忆')
    } catch { toast('恢复失败', { type: 'error' }) }
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setDeleted(null)
    loadEntries()
  }

  const handleResolveConflict = async (keepId: number, removeId: number) => {
    setResolving(removeId)
    await window.electronAPI.memory.conflictResolve(keepId, removeId)
    setResolving(null)
    toast('冲突已解决')
    loadEntries()
  }

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'aetherai-memory.json'
    a.click(); URL.revokeObjectURL(a.href)
  }

  const handleImport = () => {
    const input = document.createElement('input')
    input.type = 'file'; input.accept = '.json'
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (!file) return
      try {
        const items = parseMemoryImport(await file.text())
        for (const item of items) {
          await window.electronAPI.memory.create({ content: item.content, type: item.type, workspace: item.workspace ?? null })
        }
        loadEntries()
      } catch { toast('Invalid JSON file', { type: 'error' }) }
    }
    input.click()
  }

  const handleDedupe = async () => {
    try {
      const res = await window.electronAPI.memory.dedupe()
      toast(`合并了 ${res?.removed ?? 0} 条完全重复的记忆`, { type: 'success' })
      loadEntries()
    } catch { toast('合并重复失败', { type: 'error' }) }
  }

  const handleConsolidate = async () => {
    if (consolidating) return
    setConsolidating(true)
    try {
      let consolidateOpts: { scopeKeys?: (string | null)[] } | undefined
      if (activeWorkspace) {
        if (scopeFilter === 'global') consolidateOpts = { scopeKeys: [null] }
        else if (scopeFilter === 'project') consolidateOpts = { scopeKeys: [activeWorkspace] }
        else consolidateOpts = { scopeKeys: [activeWorkspace, null] }
      } else if (scopeFilter === 'global') {
        consolidateOpts = { scopeKeys: [null] }
      } else if (scopeFilter === 'project') {
        const projectScopes = Array.from(new Set(entries.map(e => e.workspace || null))).filter((w): w is string => Boolean(w))
        if (projectScopes.length > 1) {
          const confirmed = await confirm({
            title: t('memory.consolidate'),
            description: t('memory.consolidate_all_confirm', projectScopes.length),
            confirmText: t('memory.consolidate'),
          })
          if (!confirmed) return
        }
        consolidateOpts = { scopeKeys: projectScopes }
      } else {
        const allScopes = Array.from(new Set(entries.map(e => e.workspace || null)))
        if (allScopes.length > 1) {
          const confirmed = await confirm({
            title: t('memory.consolidate'),
            description: t('memory.consolidate_all_confirm', allScopes.length),
            confirmText: t('memory.consolidate'),
          })
          if (!confirmed) return
        }
      }

      const res = await window.electronAPI.memory.consolidate(consolidateOpts)
      const errSummary = res?.errors?.length
        ? res.errors.map(e => `${e.workspace || 'global'}: ${e.error}`).join('; ')
        : ''
      if (!res?.ok) {
        toast(t('memory.consolidate_failed', errSummary || res?.error || res?.skipped || 'error'), { type: 'error' })
      } else if (res.errors?.length && res.consolidated > 0) {
        toast(t('memory.consolidate_partial', res.consolidated, res.workspaces, res.errors.length), { type: 'warning' })
        loadEntries()
      } else if (res.consolidated > 0) {
        toast(t('memory.consolidate_done', res.consolidated, res.workspaces), { type: 'success' })
        loadEntries()
      } else {
        toast(t('memory.consolidate_noop'))
      }
    } catch (err: any) {
      toast(t('memory.consolidate_failed', err?.message || 'error'), { type: 'error' })
    } finally {
      setConsolidating(false)
    }
  }

  // Project Brain: 先按作用域筛(all/global/project)，再套搜索关键词。
  const scoped = scopeFilter === 'all' ? entries
    : scopeFilter === 'global' ? entries.filter(e => !e.workspace)
    : entries.filter(e => !!e.workspace)
  const filtered = searchQuery.trim()
    ? scoped.filter(e => e.content.toLowerCase().includes(searchQuery.toLowerCase()))
    : scoped

  const counts = entries.reduce((acc, e) => { acc[e.type] = (acc[e.type] || 0) + 1; return acc }, {} as Record<string, number>)
  const originCounts = entries.reduce((acc, e) => { const o = e.origin || 'user'; acc[o] = (acc[o] || 0) + 1; return acc }, {} as Record<string, number>)

  const scrollRef = useRef<HTMLDivElement>(null)
  
  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 100,
    overscan: 10,
    getItemKey: (index: number) => filtered[index].id,
  })

  return (
    <div ref={scrollRef} className={embedded ? "w-full" : "flex-1 overflow-y-auto"} style={embedded ? {} : { backgroundColor: 'var(--bg-primary)' }}>
      {loading ? (
        <div className="p-6 text-center text-xs" style={{ color: 'var(--text-secondary)' }}>Loading...</div>
      ) : (
      <div className={embedded ? "w-full space-y-3" : "max-w-2xl mx-auto px-6 py-8"}>
        <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
          {!embedded ? (
            <div>
              <h1 className="text-lg font-semibold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
                <Brain size={18} style={{ color: 'var(--accent)' }} />
                <span>{t('sidebar.nav.memory')}</span>
              </h1>
              <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>AI 会记住这些信息并在对话中参考 · 来源追踪 · 冲突检测</p>
            </div>
          ) : (
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              跨会话与项目级记忆条目 · 支持来源追踪、冲突消解与 MEMORY.md 同步
            </p>
          )}
          <div className="flex gap-1.5">
            <button
              onClick={handleConsolidate}
              disabled={consolidating}
              title={t('memory.consolidate_tip')}
              className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] active:scale-[0.98] motion-reduce:transform-none motion-reduce:transition-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              style={{ borderColor: 'var(--border)' }}
            >
              <Layers size={12} />{t('memory.consolidate')}
            </button>
            <button onClick={handleDedupe} className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-colors cursor-pointer" style={{ borderColor: 'var(--border)' }}>
              去重
            </button>
            <button onClick={handleImport} className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-colors cursor-pointer" style={{ borderColor: 'var(--border)' }}>
              <Upload size={12} />导入
            </button>
            <button onClick={handleExport} className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-colors cursor-pointer" style={{ borderColor: 'var(--border)' }}>
              <Download size={12} />导出
            </button>
          </div>
        </div>


        {/* Workspace MEMORY.md Banner */}
        {activeWorkspace && (
          <div className="mb-4 p-3 rounded-lg border flex items-center justify-between gap-3 text-xs"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
            <div className="flex items-center gap-2.5 min-w-0">
              <FileText size={16} className="shrink-0" style={{ color: 'var(--accent)' }} />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('memory.file_sync_title')}
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded font-mono border"
                    style={{
                      borderColor: fileStatus?.exists ? 'var(--accent)' : 'var(--border)',
                      color: fileStatus?.exists ? 'var(--accent)' : 'var(--text-muted)',
                      backgroundColor: 'var(--content-bg)'
                    }}>
                    MEMORY.md {fileStatus?.exists ? `(${t('memory.file_items', fileStatus.lineCount)})` : `(${t('memory.file_not_found')})`}
                  </span>
                </div>
                <p className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }} title={activeWorkspace}>
                  {activeWorkspace}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={handleSyncFromFile}
                disabled={syncing}
                className="flex items-center gap-1 px-2.5 py-1 text-xs rounded border hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] enabled:active:scale-[0.98] motion-reduce:enabled:active:scale-100 motion-reduce:transform-none motion-reduce:transition-none transition-[background-color,border-color,color,opacity,scale,transform] disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                title={t('memory.sync_from_file_tip')}
              >
                <RefreshCw size={11} className={syncing ? 'animate-spin motion-reduce:animate-none' : ''} />
                <span>{t('memory.sync_from_file')}</span>
              </button>
              <button
                onClick={handleProjectWorkspace}
                disabled={syncing}
                className="flex items-center gap-1 px-2.5 py-1 text-xs rounded border hover:bg-[var(--content-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] enabled:active:scale-[0.98] motion-reduce:enabled:active:scale-100 motion-reduce:transform-none motion-reduce:transition-none transition-[background-color,border-color,color,opacity,scale,transform] disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                title={t('memory.project_to_file_tip')}
              >
                <Download size={11} />
                <span>{t('memory.project_to_file')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Undo-delete banner */}
        {deleted && (
          <div className="w-full mb-4 rounded-lg border p-3 flex items-center justify-between text-sm transition-[background-color,border-color,opacity] motion-reduce:transition-none"
            style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)' }}>
            <span className="truncate mr-3" style={{ color: 'var(--text-secondary)' }}>
              已删除: "{deleted.content.slice(0, 40)}{deleted.content.length > 40 ? '…' : ''}"
            </span>
            <button onClick={handleUndo}
              className="shrink-0 px-3 py-1 text-xs rounded-lg border transition-colors hover:bg-[var(--bg-primary)]"
              style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
              撤销
            </button>
          </div>
        )}

        {/* Conflict banner */}
        {conflicts.length > 0 && (
          <button onClick={() => setShowConflicts(!showConflicts)}
            className="w-full mb-4 rounded-lg border-2 p-3 flex items-center gap-2 text-sm transition-colors"
            style={{ borderColor: 'var(--warning)', backgroundColor: 'rgba(234,179,8,0.05)' }}>
            <AlertTriangle size={16} style={{ color: 'var(--warning)' }} />
            <span style={{ color: 'var(--warning)' }}>{conflicts.length} 个记忆冲突需要解决</span>
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{showConflicts ? '▲' : '▼'}</span>
          </button>
        )}

        {showConflicts && conflicts.length > 0 && (
          <div className="mb-4 space-y-2">
            {conflicts.map((c) => (
              <div key={c.memoryId} className="rounded-lg border p-3" style={{ borderColor: 'var(--warning)', backgroundColor: 'var(--bg-secondary)' }}>
                <div className="text-[10px] font-medium mb-1.5" style={{ color: 'var(--warning)' }}>冲突记忆</div>
                <div className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>较新: "{c.content}"</div>
                <div className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>旧: "{c.conflictingContent}"</div>
                <div className="flex gap-2">
                  <button onClick={() => handleResolveConflict(c.memoryId, c.conflictingId)}
                    disabled={resolving === c.conflictingId}
                    className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg border transition-colors hover:bg-[var(--bg-primary)]"
                    style={{ borderColor: 'var(--success)', color: 'var(--success)' }}>
                    <Check size={10} /> 保留较新
                  </button>
                  <button onClick={() => handleResolveConflict(c.conflictingId, c.memoryId)}
                    disabled={resolving === c.conflictingId}
                    className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg border transition-colors hover:bg-[var(--bg-primary)]"
                    style={{ borderColor: 'var(--text-muted)', color: 'var(--text-secondary)' }}>
                    <X size={10} /> 保留较旧
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Type badges summary */}
        <div className="flex items-center flex-wrap gap-2 mb-4">
          {Object.entries(counts).map(([type, count]) => (
            <span key={type} className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: TYPE_COLORS[type] || '#999', color: '#fff' }}>
              <Tag size={8} />{type === 'digest' ? t('memory.type_digest') : type} · {count}
            </span>
          ))}
          {Object.entries(originCounts).map(([origin, count]) => {
            const meta = ORIGIN_META[origin]
            return meta ? (
              <span key={origin} className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: meta.color, color: '#fff' }}>
                {meta.label} · {count}
              </span>
            ) : null
          })}
          {entries.length > 0 && (
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{entries.length} total</span>
          )}
        </div>

        {/* Scope filter (Project Brain) */}
        <div className="flex gap-1 mb-3" role="group" aria-label="记忆作用域">
          {([['all', '全部'], ['global', '全局'], ['project', '项目']] as const).map(([v, label]) => (
            <button key={v} onClick={() => setScopeFilter(v)} disabled={scopeFilter === v}
              className="px-2.5 py-1 text-[11px] rounded-lg border transition-colors motion-reduce:transition-none active:opacity-70 hover:bg-[var(--bg-secondary)] disabled:opacity-60 disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 disabled:focus-visible:outline-none"
              style={scopeFilter === v
                ? { borderColor: 'var(--accent)', backgroundColor: 'var(--accent)', color: '#fff' }
                : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
              {label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--content-bg)] border text-sm mb-4" style={{ borderColor: 'var(--border)' }}>
          <Search size={14} className="text-gray-400 shrink-0" />
          <input value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="搜索记忆..." className="w-full bg-transparent outline-none text-sm" />
          {searchQuery && (
            <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
              {filtered.length} {filtered.length === 1 ? '条结果' : '条结果'}
            </span>
          )}
        </div>

        {/* Add new memory */}
        <div className="flex gap-2 mb-6">
          <select value={newType} onChange={e => setNewType(e.target.value)}
            className="text-xs border rounded-lg px-2 py-2 outline-none bg-[var(--content-bg)] shrink-0" style={{ borderColor: 'var(--border)' }}>
            <option value="entity">Entity</option>
            <option value="fact">Fact</option>
            <option value="context">Context</option>
            <option value="relation">Relation</option>
            <option value="project">Project</option>
          </select>
          <textarea value={newContent} onChange={(e) => setNewContent(e.target.value)}
            placeholder={t('memory.add_placeholder')}
            rows={2}
            className="flex-1 px-3 py-2 text-sm rounded-lg border outline-none resize-none bg-[var(--content-bg)]"
            style={{ borderColor: 'var(--border)' }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleAdd() } }} />
          <button onClick={handleAdd} className="px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] text-sm rounded-lg hover:opacity-90 active:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] shrink-0 self-end cursor-pointer">添加</button>
        </div>

        {/* Memory list */}
        <div className="relative w-full space-y-2">
          {filtered.length === 0 && (
            <div className="text-center py-12 text-sm" style={{ color: 'var(--text-muted)' }}>
              {searchQuery ? '没有匹配的记忆' : '还没有记忆，添加一条试试'}
            </div>
          )}
          {filtered.map((entry) => (
            <div key={entry.id} className="rounded-lg p-3" style={{ border: entry.conflicts_with ? '2px solid var(--warning)' : '1px solid var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
              {editingId === entry.id ? (
                <div className="space-y-2">
                  <textarea value={editContent} onChange={(e) => setEditContent(e.target.value)}
                    rows={2} className="w-full px-2 py-1 text-sm rounded border outline-none resize-none bg-[var(--content-bg)]"
                    style={{ borderColor: 'var(--accent)' }} />
                  <div className="flex gap-2">
                    <button onClick={() => handleEdit(entry.id)} className="px-3 py-1 bg-[var(--accent)] text-[var(--accent-fg)] text-xs rounded-lg cursor-pointer">保存</button>
                    <button onClick={() => setEditingId(null)} className="px-3 py-1 text-xs rounded-lg border cursor-pointer" style={{ borderColor: 'var(--border)' }}>取消</button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <span className="inline-flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full font-medium shrink-0 mt-0.5" style={{ backgroundColor: TYPE_COLORS[entry.type] || '#999', color: '#fff' }}>
                    {entry.type === 'digest' ? t('memory.type_digest') : entry.type}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>{entry.content}</p>
                    <div className="flex items-center flex-wrap gap-2 mt-1">
                      {(entry.origin === 'assistant' || entry.origin === 'external') && ORIGIN_META[entry.origin] && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded font-medium shrink-0" style={{ backgroundColor: ORIGIN_META[entry.origin].color, color: '#fff' }}>
                          {ORIGIN_META[entry.origin].label}
                        </span>
                      )}
                      {entry.workspace && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded font-medium shrink-0" title={entry.workspace}
                          style={{ border: '1px solid var(--accent)', color: 'var(--accent)' }}>
                          项目
                        </span>
                      )}
                      <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{entry.created_at?.slice(0, 16) || ''}</p>
                      {entry.source_session_id && (
                        <span className="text-[9px] px-1 rounded" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-muted)' }}>
                          会话 #{entry.source_session_id}
                        </span>
                      )}
                      {entry.access_count > 0 && (
                        <span className="text-[9px] px-1 rounded" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-muted)' }}>
                          {entry.access_count} 次引用
                        </span>
                      )}
                      {entry.conflicts_with && (
                        <span className="text-[9px] px-1 rounded" style={{ backgroundColor: 'rgba(234,179,8,0.15)', color: 'var(--warning)' }}>
                          冲突
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <button onClick={() => { setEditingId(entry.id); setEditContent(entry.content) }}
                      className="p-1 rounded hover:bg-[var(--border)] transition-colors">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-gray-400"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    </button>
                    <button onClick={() => handleDelete(entry.id)}
                      className="p-1 rounded hover:bg-[var(--border)] transition-colors">
                      <Trash2 size={12} className="text-gray-400" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      )}
    </div>
  )
}
