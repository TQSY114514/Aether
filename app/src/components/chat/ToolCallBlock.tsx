import { useState, useEffect, useMemo } from 'react'
import { Wrench, ChevronDown, ChevronRight, Check, AlertCircle, ShieldAlert, ShieldCheck, RotateCcw, Info, FileDiff, FileText, Terminal, Sparkles, Copy, Folder, HelpCircle, ExternalLink } from 'lucide-react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { cleanDiffLines, countDiffLines } from '@/utils/diff'
import { showConfirm } from '@/components/ui/feedback'
import ImageLightboxModal, { type LightboxImage } from './ImageLightboxModal'
import MessageImageGrid from './MessageImageGrid'

export function stripAnsi(text: string): string {
  if (!text) return ''
  return String(text).replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g, '')
}

type ToolCall = {
  name: string
  args: unknown
  result: string | null
  error: string | null
  failureKind?: string | null
  recoveryHint?: { action?: string; hint?: string } | null
  risk?: string | null
  latencyMs?: number | null
  startedAt?: number | null
  checkpointId?: number | null
  diff?: string | null
  afterSnapshot?: { path: string; content: string; truncated: boolean } | null
  liveOutput?: string
  liveOutputDone?: boolean
  exitCode?: number | null
  commandFailed?: boolean
  timedOut?: boolean
  added?: number | null
  removed?: number | null
}

const FAILURE_LABELS: Record<string, string> = {
  timeout: 'tool.failure.timeout',
  permission_denied: 'tool.failure.permission_denied',
  env_missing_dependency: 'tool.failure.env_missing_dependency',
  test_failure: 'tool.failure.test_failure',
  model_invalid_args: 'tool.failure.model_invalid_args',
  command_failed: 'tool.failure.command_failed',
  unknown: 'tool.failure.unknown',
}

function detectCommandFailure(tool: ToolCall): { failed: boolean; exitCode?: number; reason: string } {
  if (tool.name !== 'run_command' && !tool.name.includes('exec') && !tool.name.includes('terminal')) {
    return { failed: false, reason: '' }
  }
  if (tool.exitCode != null && tool.exitCode !== 0) {
    return { failed: true, exitCode: tool.exitCode, reason: `exit ${tool.exitCode}` }
  }
  const text = (tool.error || tool.result || '') + ''
  const exitMatch = text.match(/(?:\[FAILED:\s*exit\s+|exit\s+code:\s*)(-?\d+)/i)
  if (exitMatch) {
    const code = parseInt(exitMatch[1], 10)
    if (code !== 0) return { failed: true, exitCode: code, reason: `exit ${code}` }
  }
  if (text.includes('[TIMED OUT]') || tool.timedOut) {
    return { failed: true, reason: 'timeout' }
  }
  if (text.includes('[COMMAND NOT FOUND]')) {
    return { failed: true, exitCode: 127, reason: 'command not found' }
  }
  if (tool.commandFailed) {
    return { failed: true, reason: 'failed' }
  }
  return { failed: false, reason: '' }
}

// Human-phrased status label for a tool call: "Reading api.md", "Searching the
// web for …", "Running git status", etc. Falls back to the raw tool name when
// there is no specific phrasing or the primary arg is missing. The raw name is
// kept as the title attribute so it's still discoverable.
function toolLabel(tool: ToolCall): string {
  const a = (tool.args && typeof tool.args === 'object' ? tool.args : {}) as any
  const basename = (p: string) => { try { return String(p).replace(/\\/g, '/').split('/').pop() } catch { return p } }
  const first = (s: string, n = 40) => { const x = String(s || '').trim().replace(/\s+/g, ' '); return x.length > n ? x.slice(0, n) + '…' : x }
  switch (tool.name) {
    case 'read_file': return a.path ? `${t('tool.read_file')} ${basename(a.path)}` : t('tool.read_file')
    case 'list_dir': return a.path ? `${t('tool.list_dir')} ${basename(a.path)}` : t('tool.list_dir')
    case 'glob_find': return a.pattern ? `${t('tool.glob_find')} ${first(a.pattern, 30)}` : t('tool.glob_find')
    case 'grep_search': return a.pattern ? `${t('tool.grep_search')} ${first(a.pattern, 30)}` : t('tool.grep_search')
    case 'web_search': return a.query ? `${t('tool.web_search')} ${first(a.query)}` : t('tool.web_search')
    case 'web_fetch': return a.url ? `${t('tool.web_fetch')} ${first(a.url, 40)}` : t('tool.web_fetch')
    case 'agent_browser': {
      const act = a.action ? `[${a.action}]` : ''
      const target = a.url ? ` ${first(a.url, 35)}` : (a.ref ? ` ${a.ref}` : (a.selector ? ` ${first(a.selector, 25)}` : ''))
      return `${t('tool.agent_browser') || 'Browser'} ${act}${target}`.trim()
    }
    case 'write_file': return a.path ? `${t('tool.write_file')} ${basename(a.path)}` : t('tool.write_file')
    case 'edit_file': return a.path ? `${t('tool.edit_file')} ${basename(a.path)}` : t('tool.edit_file')
    case 'run_command': return a.command ? `${t('tool.run_command')} ${first((a.command + '').split(' ').slice(0, 3).join(' '), 30)}` : t('tool.run_command')
    case 'git_status': return t('tool.git_status')
    case 'git_diff': return t('tool.git_diff')
    case 'git_log': return a.count ? `${t('tool.git_log')} (${a.count})` : t('tool.git_log')
    case 'git_commit': return a.message ? `${t('tool.git_commit')}: ${first(a.message, 30)}` : t('tool.git_commit')
    case 'memory_save': return t('tool.memory_save')
    case 'memory_list': return t('tool.memory_list')
    case 'use_skill': return a.name ? `${t('tool.use_skill')} ${first(a.name, 30)}` : t('tool.use_skill')
    case 'ask_user': return t('tool.ask_user')
    case 'history_search': return a.query ? `${t('tool.history_search')}: ${first(a.query, 30)}` : t('tool.history_search')
    case 'todo_write': return t('tool.todo_write')
    default: return tool.name
  }
}

function argsCount(args: unknown): number {
  return (args && typeof args === 'object' && !Array.isArray(args) ? Object.keys(args as Record<string, unknown>).length : 0)
}

// Renders one tool invocation as a collapsible block: a human status label,
// expandable to show the arguments the model supplied and the result we got back.
// Shows a risk badge (dangerous vs safe), failure type, recovery hint, and the elapsed time when available.
export default function ToolCallBlock({ tool }: { tool: ToolCall }) {
  const [open, setOpen] = useState(false)
  const [rollbackState, setRollbackState] = useState<'idle' | 'running' | 'done' | 'error'>('idle')
  const running = tool.result == null && tool.error == null
  // Live elapsed timer while the tool is running (Feature C). Only ticks when a
  // startedAt timestamp is present; once the tool completes we fall back to the
  // server-reported latencyMs, so this state is just for the running phase.
  const [elapsed, setElapsed] = useState<number | null>(null)
  useEffect(() => {
    const started = tool.startedAt
    if (!running || started == null) { setElapsed(null); return }
    setElapsed(Math.max(0, Date.now() - started))
    const iv = setInterval(() => setElapsed(Math.max(0, Date.now() - started)), 500)
    return () => clearInterval(iv)
  }, [running, tool.startedAt])
  // Long results default to a collapsed single line with a click-to-expand
  // toggle (Feature C2). Short results render fully as before.
  const [collapsed, setCollapsed] = useState(true)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const rawRes = tool.result as any
  const extractedImages: LightboxImage[] = []
  let resultText = ''
  if (Array.isArray(rawRes)) {
    for (const part of rawRes) {
      if (part?.type === 'text' && part.text) resultText += part.text
      if (part?.type === 'image_url' && part.image_url?.url) {
        const idx = extractedImages.length + 1
        extractedImages.push({
          name: idx === 1 ? t('tool.browser_snapshot') : `${t('tool.browser_snapshot')} #${idx}`,
          preview: part.image_url.url,
        })
      }
    }
  } else {
    resultText = typeof rawRes === 'string' ? rawRes : String(rawRes ?? '')
  }
  const isLongResult = resultText.length > 300 || resultText.split('\n').length > 6
  const cmdFailure = detectCommandFailure(tool)
  const isFailed = !!tool.error || cmdFailure.failed
  const status = tool.error
    ? { icon: AlertCircle, color: 'var(--error)', label: t('tool.status.failed') }
    : cmdFailure.failed
    ? { icon: AlertCircle, color: 'var(--error)', label: cmdFailure.reason || t('tool.status.failed') }
    : tool.result != null
    ? { icon: Check, color: 'var(--success)', label: t('tool.status.done') }
    : { icon: Wrench, color: 'var(--text-muted)', label: t('tool.status.running') }
  const StatusIcon = status.icon
  const dangerous = tool.risk === 'dangerous'
  const label = toolLabel(tool)
  // Auto-expand when there's an error or command failure so the user can see what went wrong.
  useEffect(() => { if (tool.error || cmdFailure.failed) setOpen(true) }, [tool.error, cmdFailure.failed])
  const rollback = async (e?: React.MouseEvent) => {
    e?.stopPropagation()
    if (!tool.checkpointId || rollbackState === 'running' || rollbackState === 'done') return
    setRollbackState('running')
    try {
      let res = await window.electronAPI.agentCheckpoint.rollback({ id: tool.checkpointId })
      if (!res?.success && res?.conflict) {
        const ok = await showConfirm({
          title: t('tool.rollback_conflict_title', '回退冲突确认'),
          description: `${res.error}\n${t('tool.rollback_conflict_desc', '是否确认强制回退？')}`,
          confirmText: t('common.force_continue', 'Force undo anyway'),
          danger: true,
        })
        if (ok) {
          res = await window.electronAPI.agentCheckpoint.rollback({ id: tool.checkpointId, force: true })
        }
      }
      setRollbackState(res?.success ? 'done' : 'error')
      if (!res?.success) setOpen(true)
    } catch {
      setRollbackState('error')
      setOpen(true)
    }
  }
  const [copied, setCopied] = useState(false)
  const isCommand = tool.name === 'run_command' || Boolean(tool.args && typeof tool.args === 'object' && (tool.args as any).command)
  const cmdArgs = (tool.args && typeof tool.args === 'object' ? tool.args : {}) as any
  const cmdString = cmdArgs.command ? String(cmdArgs.command) : ''
  const cmdCwd = cmdArgs.cwd ? String(cmdArgs.cwd) : ''

  const handleCleanCopy = (e: React.MouseEvent) => {
    e.stopPropagation()
    const fullText = (tool.error || resultText || tool.liveOutput || '').trim()
    const clean = stripAnsi(fullText)
    navigator.clipboard.writeText(clean)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const handleExplain = (e: React.MouseEvent) => {
    e.stopPropagation()
    const cmd = cmdString || tool.name
    const fullText = stripAnsi((tool.error || resultText || tool.liveOutput || '').trim())
    const lines = fullText.split('\n')
    const snippet = lines.length > 25 ? lines.slice(-25).join('\n') : fullText
    const exitReason = cmdFailure.reason ? `(${cmdFailure.reason})` : ''

    const explainPrompt = `${t('tool.explain_error.prompt_prefix')}: \`${cmd}\` ${exitReason}\n\`\`\`\n${snippet}\n\`\`\`\n${t('tool.quick_fix.prompt_suffix')}`
    useStore.getState().sendMessage(explainPrompt)
  }

  const handleQuickFix = () => {
    const a = (tool.args && typeof tool.args === 'object' ? tool.args : {}) as any
    const cmd = a.command ? String(a.command) : tool.name
    const fullText = stripAnsi((tool.error || resultText || tool.liveOutput || '').trim())
    const lines = fullText.split('\n')
    const snippet = lines.length > 25 ? lines.slice(-25).join('\n') : fullText
    const exitReason = cmdFailure.reason ? `(${cmdFailure.reason})` : ''

    const fixPrompt = `${t('tool.quick_fix.prompt_prefix')}: \`${cmd}\` ${exitReason}\n\`\`\`\n${snippet}\n\`\`\`\n${t('tool.quick_fix.prompt_suffix')}`
    useStore.getState().sendMessage(fixPrompt)
  }
  const hasArgs = argsCount(tool.args) > 0
  const failureKey = tool.failureKind && FAILURE_LABELS[tool.failureKind] ? FAILURE_LABELS[tool.failureKind] : null
  const fallbackDiffCounts = useMemo(() => countDiffLines(tool.diff || ''), [tool.diff])
  const diffAdded = tool.added ?? fallbackDiffCounts.added
  const diffRemoved = tool.removed ?? fallbackDiffCounts.removed
  const isElevated = open || isFailed || dangerous || Boolean(tool.diff) || Boolean(tool.afterSnapshot)

  return (
    <div
      className={isElevated
        ? 'rounded-[8px] border mb-1.5 overflow-hidden transition-colors text-xs'
        : 'rounded-[6px] border border-transparent hover:bg-[var(--bg-secondary)]/70 mb-0.5 overflow-hidden transition-colors text-xs group/tool'
      }
      style={isElevated ? {
        borderColor: dangerous ? 'rgba(217,119,6,0.35)' : isFailed ? 'rgba(239,68,68,0.35)' : 'var(--border)',
        backgroundColor: 'var(--bg-secondary)',
      } : {}}
    >
      <div className="w-full flex items-center justify-between gap-2 px-1 text-xs">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex-1 flex items-center gap-1.5 min-w-0 px-1.5 py-1 text-xs transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-[5px] text-left"
          title={cmdString || tool.name}
        >
        {open ? <ChevronDown size={11} className="text-[var(--text-muted)] shrink-0" /> : <ChevronRight size={11} className="text-[var(--text-muted)] shrink-0 opacity-70 group-hover/tool:opacity-100" />}
        {isCommand ? (
          <Terminal size={11.5} className={isFailed ? "text-red-500 shrink-0" : running ? "text-amber-500 shrink-0" : "text-[var(--text-muted)] shrink-0"} />
        ) : dangerous ? (
          <ShieldAlert size={11.5} className="text-amber-500 shrink-0" />
        ) : null}
        <span
          className={`truncate text-left text-[11.5px] ${isCommand ? 'font-mono' : ''}`}
          style={{ color: isElevated ? 'var(--text-primary)' : 'var(--text-secondary)' }}
        >
          {isCommand ? `$ ${cmdString || label}` : label}
        </span>
        {isCommand && cmdCwd && (
          <span className="flex items-center gap-0.5 text-[9px] font-mono px-1 py-0.2 rounded border border-[var(--border)] bg-[var(--bg-primary)] opacity-70 truncate max-w-[120px]" title={cmdCwd}>
            <Folder size={9} />
            {cmdCwd.replace(/\\/g, '/').split('/').pop()}
          </span>
        )}
        {dangerous && (
          <span className="text-[9px] px-1.5 py-0.2 rounded-[2px] font-mono font-medium shrink-0 border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400">{t('tool.risk.dangerous')}</span>
        )}
        {isCommand && cmdFailure.exitCode != null && (
          <span className={`text-[9px] px-1.5 py-0.2 rounded-[2px] font-mono font-medium shrink-0 border ${cmdFailure.exitCode === 0 ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'}`}>
            exit {cmdFailure.exitCode}
          </span>
        )}
        {failureKey && tool.error && !isCommand && (
          <span className="text-[9px] px-1.5 py-0.2 rounded-[2px] font-mono font-medium shrink-0 border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400">{t(failureKey)}</span>
        )}
        {cmdFailure.failed && !tool.error && !cmdFailure.exitCode && (
          <span className="text-[9px] px-1.5 py-0.2 rounded-[2px] font-mono font-medium shrink-0 border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400">{cmdFailure.reason || t('tool.failure.command_failed')}</span>
        )}
        {(diffAdded > 0 || diffRemoved > 0) && (
          <span className="flex items-center gap-1 font-mono text-[10px] font-semibold shrink-0 ml-1">
            {diffAdded > 0 && (
              <span className="px-1 py-0.2 rounded text-emerald-600 dark:text-emerald-400 bg-emerald-500/10">
                +{diffAdded}
              </span>
            )}
            {diffRemoved > 0 && (
              <span className="px-1 py-0.2 rounded text-rose-600 dark:text-rose-400 bg-rose-500/10">
                −{diffRemoved}
              </span>
            )}
          </span>
        )}
        </button>
        <div className="flex items-center gap-1.5 shrink-0 pr-1.5 py-1">
          {isCommand && (
            <button
              type="button"
              onClick={handleCleanCopy}
              title={t('tool.clean_copy')}
              className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg-primary)] hover:bg-[var(--border)]/40 transition-colors"
            >
              {copied ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} className="text-[var(--text-muted)]" />}
              <span className="hidden sm:inline">{copied ? t('tool.clean_copied') : t('tool.clean_copy')}</span>
            </button>
          )}
          {isCommand && isFailed && (
            <>
              <button
                type="button"
                onClick={handleExplain}
                title={t('tool.explain_error')}
                className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 transition-colors"
              >
                <HelpCircle size={10} />
                <span className="hidden sm:inline">{t('tool.explain_error')}</span>
              </button>
              <button
                type="button"
                onClick={handleQuickFix}
                title={t('tool.quick_fix.tooltip')}
                className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 transition-colors"
              >
                <Sparkles size={10} />
                <span className="hidden sm:inline">{t('tool.quick_fix')}</span>
              </button>
            </>
          )}
          {tool.result != null && tool.latencyMs != null && (
            <span className="text-[10px] font-mono tabular-nums opacity-60" style={{ color: 'var(--text-muted)' }}>{tool.latencyMs < 1000 ? `[${tool.latencyMs}ms]` : `[${(tool.latencyMs/1000).toFixed(1)}s]`}</span>
          )}
          {typeof cmdArgs.path === 'string' && cmdArgs.path.trim() && ['read_file', 'edit_file', 'write_file', 'list_dir'].includes(tool.name) && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); window.electronAPI?.system?.openPath?.(String(cmdArgs.path).trim(), { sessionId: useStore.getState().currentSessionId }) }}
              title={t('tool.open_file', '打开文件/目录')}
              aria-label={t('tool.open_file', '打开文件/目录')}
              className="p-0.5 rounded hover:bg-[var(--border)]/60 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors motion-reduce:transition-none active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            >
              <ExternalLink size={10.5} />
            </button>
          )}
          {running && elapsed != null && (
            <span className="text-[10px] font-mono tabular-nums opacity-60" style={{ color: 'var(--text-muted)' }}>[{(elapsed/1000).toFixed(1)}s]</span>
          )}
          <span className="flex items-center gap-1 font-mono text-[10px]" style={{ color: status.color }}>
            <StatusIcon size={11} />{status.label}
          </span>
        </div>
      </div>
      {/* Inline red/green Diff card directly visible in the chat stream with top-right Revert */}
      {tool.diff && !tool.error && (
        <div className="px-2 pb-2 pt-1 border-t border-[var(--border)]" style={{ backgroundColor: 'var(--content-bg)' }}>
          <DiffPreview
            diff={tool.diff}
            toolName={tool.name}
            filePath={(tool.args && typeof tool.args === 'object' ? (tool.args as any).path : '') || ''}
            checkpointId={tool.checkpointId}
            rollbackState={rollbackState}
            onRevert={rollback}
          />
        </div>
      )}
      <div
        className="transition-[grid-template-rows] duration-250 ease-out"
        style={{
          display: 'grid',
          gridTemplateRows: open ? '1fr' : '0fr',
        }}
      >
        <div className="overflow-hidden">
          <div className="px-2.5 pb-2 pt-1 border-t border-[var(--border)] space-y-1.5" style={{ backgroundColor: 'var(--content-bg)' }}>
            {hasArgs && !isCommand ? (
              <div>
                <div className="text-[10px] font-mono mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('tool.args')}</div>
                <pre className="text-[11px] font-mono p-1.5 rounded-[2px] border border-[var(--border)] whitespace-pre-wrap break-all bg-[var(--bg-secondary)]" style={{ color: 'var(--text-secondary)' }}>{JSON.stringify(tool.args, null, 2)}</pre>
              </div>
            ) : null}
            {/* Warp Terminal Block Drawer */}
            {isCommand && (
              <div className="rounded-[2px] border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                <div className="flex items-center justify-between px-2 py-1 text-[10px] font-mono border-b" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)' }}>
                  <span className="flex items-center gap-1.5 truncate">
                    <Terminal size={10} className="text-emerald-400" />
                    <span className="font-semibold text-emerald-400">$</span>
                    <span className="truncate text-[var(--text-primary)]">{cmdString || tool.name}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleCleanCopy}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[var(--text-secondary)] hover:bg-[var(--border)] transition-colors"
                    title={t('tool.clean_copy')}
                  >
                    {copied ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />}
                    <span>{copied ? t('tool.clean_copied') : t('tool.clean_copy')}</span>
                  </button>
                </div>
                <pre className="text-[11px] font-mono p-2.5 whitespace-pre-wrap break-all max-h-56 overflow-y-auto leading-relaxed text-[var(--text-primary)]">
                  {stripAnsi(running && !tool.liveOutputDone
                    ? (tool.liveOutput || tool.result || tool.error || '')
                    : (tool.error || tool.result || tool.liveOutput || ''))}
                  {running && !tool.liveOutputDone && <span className="animate-pulse text-emerald-400">▋</span>}
                </pre>
              </div>
            )}
            {/* Non-command Live terminal output */}
            {!isCommand && tool.liveOutput && (
              <div>
                <div className="flex items-center gap-1.5 text-[10px] font-mono mb-0.5" style={{ color: 'var(--text-muted)' }}>
                  <Terminal size={10} />
                  <span>stdout</span>
                  {running && !tool.liveOutputDone && <span className="animate-pulse" style={{ color: 'var(--accent)' }}>▋</span>}
                </div>
                <pre className="text-[11px] font-mono p-2 rounded-[2px] border whitespace-pre-wrap break-all max-h-48 overflow-y-auto leading-relaxed" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)', borderColor: 'var(--border)' }}>{tool.liveOutput}{running && !tool.liveOutputDone && <span className="animate-pulse" style={{ color: 'var(--accent)' }}>▋</span>}</pre>
              </div>
            )}
            {!isCommand && tool.result != null && (
              <div>
                <div className="text-[10px] mb-0.5" style={{ color: 'var(--text-muted)' }}>{t('tool.result')}</div>
                {isLongResult && collapsed ? (
                  <>
                    <pre className="text-[11px] font-mono whitespace-nowrap overflow-hidden text-ellipsis" style={{ color: 'var(--text-secondary)' }} title={resultText}>{resultText.split('\n')[0]}</pre>
                    <button
                      type="button"
                      onClick={() => setCollapsed(false)}
                      className="inline-flex items-center gap-1 mt-1 text-[10px] hover:text-[var(--text-primary)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <ChevronDown size={10} />{t('tool.result.expand')}
                    </button>
                  </>
                ) : (
                  <>
                    <pre className="text-[11px] font-mono whitespace-pre-wrap break-all max-h-40 overflow-y-auto" style={{ color: 'var(--text-secondary)' }}>{resultText}</pre>
                    {isLongResult && (
                      <button
                        type="button"
                        onClick={() => setCollapsed(true)}
                        className="inline-flex items-center gap-1 mt-1 text-[10px] hover:text-[var(--text-primary)]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <ChevronRight size={10} />{t('tool.result.collapse')}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {extractedImages.length > 0 && (
              <div className="mt-2">
                <MessageImageGrid images={extractedImages} variant="tool" onOpen={setLightboxIndex} />
              </div>
            )}
            {lightboxIndex !== null && extractedImages.length > 0 && (
              <ImageLightboxModal
                images={extractedImages}
                initialIndex={lightboxIndex}
                onClose={() => setLightboxIndex(null)}
              />
            )}
            {/* After-snapshot — shows the file's current content after the tool ran */}
            {tool.afterSnapshot && !tool.error && (
              <AfterSnapshotView snapshot={tool.afterSnapshot} />
            )}
            {/* Actions: Rollback (if no inline Diff card) and One-Click Fix */}
            {((tool.checkpointId && !tool.diff) || tool.error || cmdFailure.failed) && (
              <div className="flex items-center gap-2 pt-1 flex-wrap">
                {tool.checkpointId && !tool.diff && (
                  <button
                    type="button"
                    onClick={rollback}
                    disabled={rollbackState === 'running' || rollbackState === 'done'}
                    className="inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 text-[11px] disabled:opacity-60 transition-colors"
                    style={{ borderColor: 'var(--border)', color: rollbackState === 'error' ? 'var(--error)' : 'var(--text-secondary)' }}
                  >
                    <RotateCcw size={12} />
                    {rollbackState === 'running' ? t('tool.rollback.running') : rollbackState === 'done' ? t('tool.rollback.done') : rollbackState === 'error' ? t('tool.rollback.error') : t('tool.rollback')}
                  </button>
                )}
                {(tool.error || cmdFailure.failed) && (
                  <button
                    type="button"
                    onClick={handleQuickFix}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-[2px] border transition-colors bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20 active:scale-[0.98]"
                    title={t('tool.quick_fix.tooltip')}
                  >
                    <Sparkles size={11} />
                    <span>{t('tool.quick_fix')}</span>
                  </button>
                )}
              </div>
            )}
            {tool.error && (
              <div>
                <div className="text-[10px] mb-0.5" style={{ color: 'var(--error)' }}>{t('tool.error')}</div>
                <pre className="text-[11px] font-mono whitespace-pre-wrap break-all" style={{ color: 'var(--error)' }}>{tool.error}</pre>
              </div>
            )}
            {tool.recoveryHint && tool.recoveryHint.hint && (
              <div className="flex items-start gap-1.5 rounded border p-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
                <Info size={11} className="mt-0.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{tool.recoveryHint.hint}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Diff Preview (Inline Chat Card with Top-Right One-Click Revert) ────────
// Shows a unified diff for write_file / edit_file / apply_patch results.
// Green (+) for additions, red (-) for deletions, gray for context.

function DiffPreview({
  diff,
  toolName,
  filePath,
  checkpointId,
  rollbackState,
  onRevert,
}: {
  diff: string
  toolName: string
  filePath?: string
  checkpointId?: number | null
  rollbackState?: 'idle' | 'running' | 'done' | 'error'
  onRevert?: (e?: React.MouseEvent) => void
}) {
  const [showFull, setShowFull] = useState(false)
  const cleanLines = useMemo(() => cleanDiffLines(diff), [diff])
  const maxShow = 60
  const isTruncated = cleanLines.length > maxShow
  const displayLines = showFull || !isTruncated ? cleanLines : cleanLines.slice(0, maxShow)

  const { added: addedCount, removed: removedCount } = useMemo(() => countDiffLines(diff), [diff])

  return (
    <div className="rounded-[4px] border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 border-b" style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border)' }}>
        <FileDiff size={12} style={{ color: 'var(--accent)' }} className="shrink-0" />
        <span className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }} title={filePath || undefined}>
          {toolName === 'write_file' ? t('diff.title_write') : toolName === 'apply_patch' ? t('diff.title_patch') : t('diff.title_edit')}
          {filePath ? ` · ${filePath.replace(/\\/g, '/').split('/').pop()}` : ''}
        </span>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <span className="text-[10px] font-mono flex items-center gap-1">
            {addedCount > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{addedCount}</span>}
            {removedCount > 0 && <span className="text-rose-600 dark:text-rose-400">−{removedCount}</span>}
          </span>
          {checkpointId && onRevert && (
            <button
              type="button"
              onClick={onRevert}
              disabled={rollbackState === 'running' || rollbackState === 'done'}
              className="inline-flex items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[10px] font-medium transition-colors duration-150 motion-reduce:transition-none active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-60 hover:bg-[var(--bg-primary)]"
              style={{
                borderColor: rollbackState === 'done' ? 'var(--success)' : rollbackState === 'error' ? 'var(--error)' : 'var(--border)',
                color: rollbackState === 'done' ? 'var(--success)' : rollbackState === 'error' ? 'var(--error)' : 'var(--text-primary)',
              }}
              title={t('diff.revert_turn_tooltip', '一键撤回本轮修改')}
            >
              <RotateCcw size={10} />
              <span>
                {rollbackState === 'running'
                  ? t('tool.rollback.running')
                  : rollbackState === 'done'
                  ? t('tool.rollback.done')
                  : rollbackState === 'error'
                  ? t('tool.rollback.error')
                  : t('diff.revert_turn', 'Revert / 一键撤回本轮修改')}
              </span>
            </button>
          )}
        </div>
      </div>
      <div className="overflow-x-auto max-h-60 overflow-y-auto p-1 leading-relaxed" style={{ backgroundColor: 'var(--bg-primary)' }}>
        <pre className="font-mono text-[11px]">
          {displayLines.map((line: string, i: number) => {
            if (line.startsWith('+')) {
              return (
                <div key={i} className="border-l-2 border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 whitespace-pre">
                  {line}
                </div>
              )
            }
            if (line.startsWith('-')) {
              return <div key={i} className="border-l-2 border-rose-500 bg-rose-500/10 text-rose-700 dark:text-rose-400 px-2 py-0.5 whitespace-pre">{line}</div>
            }
            if (line.startsWith('@@')) {
              return <div key={i} className="text-[10px] text-[var(--accent)] bg-[var(--bg-secondary)] px-2 py-0.5 rounded-[2px] opacity-80 my-0.5 font-semibold whitespace-pre">{line}</div>
            }
            return <div key={i} className="border-l-2 border-transparent px-2 py-0.5 text-[var(--text-secondary)] whitespace-pre">{line || ' '}</div>
          })}
        </pre>
      </div>
      {isTruncated && (
        <button type="button" onClick={() => setShowFull(true)} className="w-full text-[10px] py-1 border-t hover:bg-[var(--border)]/40 transition-colors" style={{ color: 'var(--text-muted)', borderColor: 'var(--border)' }}>
          {t('diff.expand_all_lines', cleanLines.length)}
        </button>
      )}
    </div>
  )
}

// ─── After Snapshot ─────────────────────────────────────────────────────────
// Shows the file's content after the tool ran (for verification).

function AfterSnapshotView({ snapshot }: { snapshot: { path: string; content: string; truncated: boolean } }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-[2px] border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}>
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-[var(--border)] transition-colors" style={{ backgroundColor: 'var(--bg-secondary)' }}>
        <FileText size={11} style={{ color: 'var(--text-muted)' }} />
        <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
          {t('tool.after_snapshot', '执行后快照')}: {snapshot.path.split('/').pop()?.split('\\').pop()}
        </span>
        <span className="text-[10px] ml-auto font-mono" style={{ color: 'var(--text-muted)' }}>
          {snapshot.content.length.toLocaleString()} chars {snapshot.truncated && '…'}
        </span>
        {open ? <ChevronDown size={10} style={{ color: 'var(--text-muted)' }} /> : <ChevronRight size={10} style={{ color: 'var(--text-muted)' }} />}
      </button>
      {open && (
        <pre className="text-[10px] font-mono whitespace-pre-wrap break-all max-h-48 overflow-y-auto p-2.5 leading-relaxed" style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-primary)' }}>
          {snapshot.content.slice(0, 4000)}{snapshot.truncated ? '\n\n[… content truncated …]' : ''}
        </pre>
      )}
    </div>
  )
}
