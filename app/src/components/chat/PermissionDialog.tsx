import { useEffect, useRef } from 'react'
import { useStore } from '@/store'
import { usePresence } from '@/utils/usePresence'
import { ShieldAlert, FileText, Globe, FileEdit, Terminal, ShieldCheck, RotateCcw, FileDiff, Check } from 'lucide-react'
import { t } from '@/utils/i18n'

// ───────────────────────────────────────────────────────────────────────────
// Permission gate for dangerous agent tools — enhanced with explanation card.
//
// Mirrors Claude Code's permission UX: risky actions never run silently.
// Now shows WHY the agent needs this, WHAT it will do, ROLLBACK options,
// and ALTERNATIVE approaches.
// ───────────────────────────────────────────────────────────────────────────

const TOOL_META: Record<string, { icon: typeof FileText; labelKey: string }> = {
  read_file: { icon: FileText, labelKey: 'tool.read_file' },
  list_dir: { icon: FileText, labelKey: 'tool.list_dir' },
  glob_find: { icon: FileText, labelKey: 'tool.glob_find' },
  grep_search: { icon: FileText, labelKey: 'tool.grep_search' },
  web_search: { icon: Globe, labelKey: 'tool.web_search' },
  web_fetch: { icon: Globe, labelKey: 'tool.web_fetch' },
  write_file: { icon: FileEdit, labelKey: 'tool.write_file' },
  edit_file: { icon: FileEdit, labelKey: 'tool.edit_file' },
  run_command: { icon: Terminal, labelKey: 'tool.run_command' },
  git_status: { icon: Terminal, labelKey: 'tool.git_status' },
  git_diff: { icon: Terminal, labelKey: 'tool.git_diff' },
  git_commit: { icon: Terminal, labelKey: 'tool.git_commit' },
  apply_patch: { icon: FileEdit, labelKey: 'tool.edit_file' },
  use_skill: { icon: FileText, labelKey: 'tool.unknown' },
  delegate_task: { icon: ShieldCheck, labelKey: 'tool.unknown' },
  debug_loop: { icon: ShieldCheck, labelKey: 'tool.unknown' },
  memory_save: { icon: FileText, labelKey: 'tool.memory_save' },
  memory_list: { icon: FileText, labelKey: 'tool.memory_list' },
}

const RISK_TAG_LABELS: Record<string, string> = {
  writes_files: t('risk.writes_files'),
  network_or_install: t('risk.network_or_install'),
  installs_deps: t('risk.installs_deps'),
  deletes_files: t('risk.deletes_files'),
  long_process: t('risk.long_process'),
  read_only: t('risk.read_only'),
}

const SEVERITY_COLORS: Record<string, string> = {
  high: 'var(--error)',
  medium: 'var(--warning)',
  low: 'var(--success)',
}

function summarizeArgs(name: string, args: unknown): string {
  if (!args || typeof args !== 'object') return String(args ?? '')
  const a = args as Record<string, unknown>
  if (name === 'write_file') return `${a.path}\n(${String(a.content ?? '').length} ${t('tool.chars')})`
  if (name === 'run_command') return `${a.command}${a.cwd ? '  @' + a.cwd : ''}`
  return Object.entries(a).map(([k, v]) => `${k}: ${String(v).slice(0, 120)}`).join('\n')
}

/** Render pending tool-permission requests and their available decisions. */
export default function PermissionDialog() {
  const requests = useStore((s) => s.permissionRequests)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const resolve = useStore((s) => s.resolvePermission)
  const activeReq = requests.find((r) => r.sessionId == null || r.sessionId === currentSessionId) || null
  const lastReqRef = useRef(activeReq)
  useEffect(() => {
    if (activeReq) lastReqRef.current = activeReq
  }, [activeReq])
  const { mounted, state } = usePresence(Boolean(activeReq), 150)
  const req = activeReq || (mounted ? lastReqRef.current : null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const activeReqId = activeReq?.reqId ?? null
  useEffect(() => {
    if (!activeReqId || !mounted || state === 'exiting') return
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    return () => { prev?.focus?.() }
  }, [activeReqId, mounted, state])
  if (!mounted || !req) return null
  const meta = TOOL_META[req.name] || { icon: ShieldAlert, labelKey: 'tool.unknown' }
  const Icon = meta.icon
  const impact = (req as any).impact as { summary?: string; severity?: string; affectedFiles?: string[]; command?: string; riskTags?: string[]; rollback?: string; alternatives?: string } | undefined
  const severityColor = impact?.severity ? SEVERITY_COLORS[impact.severity] || 'var(--text-muted)' : 'var(--text-muted)'
  // P0-2 人话透传：策略层原因（capability 轴 ask 等）
  const reasonRaw = (req as any).reason as string | undefined
  const axisMatch = reasonRaw ? reasonRaw.match(/^capability policy: (\w+) axis requires approval$/) : null

  const isTainted = (req as any).isTainted === true
  const taintReason = (req as any).taintReason as string | undefined

  const handleDeny = () => resolve(req.reqId, false, false)
  const handleAllowSession = () => resolve(req.reqId, true, 'session')
  const handleAllowRemember = () => resolve(req.reqId, true, 'remember')
  const handleAllowOnce = () => resolve(req.reqId, true, false)

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('agent.permission.title')} className="fixed inset-0 z-[101] flex items-center justify-center p-4 outline-none" inert={state === 'exiting'}>
      <div className="absolute inset-0 bg-black/40 presence-backdrop" data-state={state} onClick={() => resolve(req.reqId, false)} />
      <div className="relative w-full max-w-lg rounded-lg border shadow-xl p-5 presence-dialog" data-state={state}
        style={{ backgroundColor: 'var(--bg-primary)', borderColor: isTainted ? 'var(--error)' : 'var(--border)' }}>
        <div className="flex items-center gap-2.5 mb-3">
          <div className="w-8 h-8 rounded-md flex items-center justify-center shrink-0" style={{ backgroundColor: isTainted ? 'rgba(239,68,68,0.15)' : 'rgba(220,38,38,0.1)' }}>
            <Icon size={16} style={{ color: 'var(--error)' }} />
          </div>
          <div>
            <h3 className="text-sm font-semibold font-heading" style={{ color: 'var(--text-primary)' }}>{t('agent.permission.title')}</h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t(meta.labelKey)} · {t('tool.risk.high')}</p>
          </div>
        </div>

        {/* Taint Alert: Untrusted External Input (QVD-2026-57410 defense) */}
        {isTainted && (
          <div className="rounded-lg p-3 mb-3 text-xs border"
            style={{ backgroundColor: 'rgba(239,68,68,0.08)', borderColor: 'rgba(239,68,68,0.4)', color: 'var(--error)' }}>
            <div className="flex items-center gap-1.5 font-semibold mb-1">
              <ShieldAlert size={14} className="shrink-0" />
              <span>{t('agent.permission.taint_warning_title')}</span>
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {t('agent.permission.taint_warning_desc')}
            </p>
            {taintReason && (
              <div className="mt-1 text-[10px] font-mono opacity-85 truncate" style={{ color: 'var(--text-muted)' }}>
                {taintReason}
              </div>
            )}
          </div>
        )}

        {/* Axis policy attribution — capability.<axis> = ask */}
        {axisMatch && (
          <div className="rounded-lg px-3 py-2 mb-3 text-[11px] font-medium"
            style={{ backgroundColor: 'rgba(217,119,6,0.12)', border: '1px solid rgba(217,119,6,0.35)', color: '#d97706' }}>
            {t('agent.permission.axis_ask').replace('{0}', t(`capability.axis.${axisMatch[1]}`))}
          </div>
        )}

        {/* Receipt-style Explanation Card */}
        <div className="rounded-lg border p-3.5 mb-3 space-y-2.5" style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border)' }}>
          {/* Receipt Grid: Action Verb & Target */}
          <div className="grid grid-cols-2 gap-2 pb-2 border-b text-[11px]" style={{ borderColor: 'var(--border)' }}>
            <div>
              <span className="text-[10px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                {t('agent.permission.receipt_action', '操作动词')}
              </span>
              <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                {req.name.toUpperCase()}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                {t('agent.permission.receipt_target', '精确作用目标')}
              </span>
              <span className="font-mono truncate block" style={{ color: 'var(--text-secondary)' }} title={impact?.affectedFiles?.join(', ') || impact?.command || ''}>
                {impact?.affectedFiles && impact.affectedFiles.length > 0
                  ? impact.affectedFiles.filter(Boolean).join(', ')
                  : impact?.command
                  ? impact.command.slice(0, 35) + (impact.command.length > 35 ? '...' : '')
                  : (req.args as any)?.path || summarizeArgs(req.name, req.args).split('\n')[0]}
              </span>
            </div>
          </div>

          {/* Receipt Grid: Security & Rollback Status */}
          <div className="grid grid-cols-2 gap-2 pb-2 border-b text-[11px]" style={{ borderColor: 'var(--border)' }}>
            <div>
              <span className="text-[10px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                {t('agent.permission.receipt_security', '安全上下文')}
              </span>
              <span className={`inline-flex items-center gap-1 font-medium ${isTainted ? 'text-red-500' : 'text-emerald-600'}`}>
                {isTainted ? (
                  <>
                    <ShieldAlert size={12} className="shrink-0 text-red-500" />
                    <span>受污染 (Tainted)</span>
                  </>
                ) : (
                  <>
                    <Check size={12} className="shrink-0 text-emerald-600" />
                    <span>洁净执行上下文</span>
                  </>
                )}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                {t('agent.permission.receipt_rollback', '回滚方案')}
              </span>
              <span className="inline-flex items-center gap-1 font-mono text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                <RotateCcw size={10} className="shrink-0" />
                {impact?.rollback || '支持快照撤销 (Timeline Rollback)'}
              </span>
            </div>
          </div>

          {/* What */}
          {impact?.summary && (
            <div>
              <div className="text-[10px] font-medium mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('agent.permission.what')}</div>
              <p className="text-xs whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>{impact.summary}</p>
            </div>
          )}
          {/* Severity badge */}
          {impact?.severity && (
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>{t('agent.permission.impact')}:</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: severityColor + '20', color: severityColor }}>{impact.severity === 'high' ? t('agent.permission.high_impact') : impact.severity === 'medium' ? t('agent.permission.medium_impact') : t('agent.permission.low_impact')}</span>
            </div>
          )}
          {/* Risk tags */}
          {impact?.riskTags && impact.riskTags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {impact.riskTags.map(tag => (
                <span key={tag} className="text-[9px] px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: 'rgba(234,179,8,0.15)', color: 'var(--warning)' }}>
                  {RISK_TAG_LABELS[tag] || tag}
                </span>
              ))}
            </div>
          )}
          {/* Affected files */}
          {impact?.affectedFiles && impact.affectedFiles.length > 0 && impact.affectedFiles.some(f => f) && (
            <div>
              <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>{t('agent.permission.affected_files')}:</span>
              <div className="flex flex-wrap gap-1 mt-0.5">
                {impact.affectedFiles.filter(f => f).map(f => (
                  <span key={f} className="text-[10px] px-1.5 py-0.5 rounded font-mono" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}>{f}</span>
                ))}
              </div>
            </div>
          )}
          {/* Command preview for run_command */}
          {impact?.command && (
            <div>
              <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>{t('agent.permission.command')}:</span>
              <pre className="text-[10px] font-mono mt-0.5 px-2 py-1 rounded break-all" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-secondary)' }}>{impact.command}</pre>
            </div>
          )}
          {/* Alternatives */}
          {impact?.alternatives && (
            <div>
              <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>{t('agent.permission.alternatives')}:</span>
              <p className="text-[10px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{impact.alternatives}</p>
            </div>
          )}
        </div>

        <pre className="text-xs font-mono whitespace-pre-wrap break-all rounded-lg p-2.5 mb-3 max-h-24 overflow-y-auto overscroll-contain"
          style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}>{summarizeArgs(req.name, req.args)}</pre>

        {/* Unified Diff preview for file-touching tools */}
        {['write_file', 'edit_file', 'apply_patch'].includes(req.name) && (() => {
          const rawDiff = (req as any).diff as string | undefined
          const args = req.args as Record<string, string> | undefined
          let diffLines: string[] = []
          if (rawDiff) {
            diffLines = rawDiff.split('\n')
          } else if (args) {
            if (req.name === 'apply_patch') {
              diffLines = (args.patch || '').split('\n')
            } else if (req.name === 'edit_file') {
              const oldLines = (args.old_string || '').split('\n').map(l => '-' + l)
              const newLines = (args.new_string || '').split('\n').map(l => '+' + l)
              diffLines = [...oldLines, ...newLines]
            } else if (req.name === 'write_file') {
              diffLines = (args.content || '').split('\n').map(l => '+' + l)
            }
          }
          if (!diffLines || diffLines.length === 0) return null
          const maxShow = 80
          const displayLines = diffLines.slice(0, maxShow)
          return (
            <div className="rounded-lg border mb-3 overflow-hidden text-left" style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] font-medium" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-muted)', borderBottom: '1px solid var(--border)' }}>
                <FileDiff size={12} /> {t('agent.permission.diff_preview')} {diffLines.length > maxShow ? `(${maxShow}/${diffLines.length} lines)` : `(${diffLines.length} lines)`}
              </div>
              <div className="text-[11px] font-mono max-h-52 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]">
                {displayLines.map((line, i) => {
                  const isAdd = line.startsWith('+') && !line.startsWith('+++')
                  const isDel = line.startsWith('-') && !line.startsWith('---')
                  const isHdr = line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++')
                  const bg = isAdd ? 'rgba(34,197,94,0.08)' : isDel ? 'rgba(239,68,68,0.08)' : isHdr ? 'rgba(59,130,246,0.08)' : 'transparent'
                  const color = isAdd ? 'var(--success)' : isDel ? 'var(--error)' : isHdr ? 'var(--accent)' : 'var(--text-secondary)'
                  return (
                    <div key={i} className="flex px-2 py-0.5" style={{ backgroundColor: bg }}>
                      <span className="shrink-0 w-8 select-none text-[10px] text-right pr-2 opacity-50" style={{ color: 'var(--text-muted)' }}>{i + 1}</span>
                      <span className="whitespace-pre-wrap break-all" style={{ color }}>{line}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}
        <p className="text-[11px] mb-4" style={{ color: 'var(--text-muted)' }}>
          {t('agent.permission.desc')}
        </p>
        <div className="flex justify-end gap-2 flex-wrap">
          <button onClick={handleDeny} className="px-3.5 py-1.5 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-[background-color,transform] motion-reduce:transition-none press-scale"
            style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>{t('agent.permission.deny')}</button>
          <button onClick={handleAllowSession}
            className="px-3.5 py-1.5 text-xs rounded-md border transition-[opacity,transform] motion-reduce:transition-none press-scale hover:opacity-90"
            style={{ borderColor: 'var(--warning)', color: 'var(--warning)' }}>{t('agent.permission.allow_session')}</button>
          <button onClick={handleAllowRemember}
            className="px-3.5 py-1.5 text-xs rounded-md border transition-[opacity,transform] motion-reduce:transition-none press-scale hover:opacity-90"
            style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>{t('agent.permission.allow_remember')}</button>
          <button onClick={handleAllowOnce}
            className="px-3.5 py-1.5 text-xs rounded-md text-[var(--error-fg)] transition-[opacity,transform] motion-reduce:transition-none press-scale hover:opacity-90 shadow-sm"
            style={{ backgroundColor: 'var(--error)' }}>{t('agent.permission.allow_once')}</button>
        </div>
      </div>
    </div>
  )
}
