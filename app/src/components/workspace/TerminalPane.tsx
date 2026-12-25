// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/workspace/TerminalPane.tsx
//
// Integrated workspace terminal tab backed by terminal:* IPC.
// Supports auto-attach/spawn, monospace streaming output with auto-follow,
// command history (Up/Down), Ctrl+C interrupt, Restart/Kill/Clear/Copy, and
// Send to Chat snippet quoting. Strictly theme-token compliant per ui-design.md.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check, Copy, Eraser, MessageSquarePlus, Play, RotateCw, Square, Terminal as TerminalIcon,
} from 'lucide-react'
import { t } from '@/utils/i18n'

export interface TerminalPaneProps {
  sessionId?: number | null
  cwd?: string | null
  className?: string
}

interface ActiveTerminal {
  id: string
  cwd: string
  shell: string
  status: 'running' | 'exited'
  exitCode: number | null
}

const MAX_RENDER_CHARS = 120_000
const MAX_CMD_HISTORY = 100
const QUOTE_TAIL_CHARS = 4000
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g

const tr = (key: string, fallback: string, ...args: (string | number)[]) => {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}
const stripAnsi = (raw: string) => (raw ? raw.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n') : '')
const clampOutput = (text: string) => (text.length <= MAX_RENDER_CHARS ? text : text.slice(text.length - MAX_RENDER_CHARS))
const compactCwd = (dir: string) => {
  if (!dir) return ''
  const norm = dir.replace(/\\/g, '/')
  const parts = norm.split('/').filter(Boolean)
  return parts.length <= 2 ? norm : `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none'
const TOOL_BTN = `h-6 px-1.5 inline-flex items-center gap-1 rounded-[6px] border border-transparent text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] hover:text-[var(--text-primary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer select-none shrink-0 ${FOCUS_RING}`
const ICON_BTN = `h-6 w-6 inline-flex items-center justify-center rounded-[6px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] hover:text-[var(--text-primary)] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 ${FOCUS_RING}`

export default function TerminalPane({ sessionId, cwd, className = '' }: TerminalPaneProps) {
  const [term, setTerm] = useState<ActiveTerminal | null>(null)
  const [output, setOutput] = useState('')
  const [command, setCommand] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [autoFollow, setAutoFollow] = useState(true)

  const termIdRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLPreElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const historyRef = useRef<string[]>([])
  const historyIdxRef = useRef(-1)
  const draftCmdRef = useRef('')
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const spawnSeqRef = useRef(0)
  const autoFollowRef = useRef(true)

  useEffect(() => { termIdRef.current = term?.id ?? null }, [term?.id])
  useEffect(() => { autoFollowRef.current = autoFollow }, [autoFollow])
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current) }, [])

  useEffect(() => {
    if (autoFollowRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [output])

  useEffect(() => {
    const api = window.electronAPI?.terminal
    if (!api) return
    const offData = api.onData((payload) => {
      if (!payload || payload.id !== termIdRef.current) return
      const cleaned = stripAnsi(payload.chunk)
      if (cleaned) setOutput((prev) => clampOutput(prev + cleaned))
    })
    const offExit = api.onExit((payload) => {
      if (!payload || payload.id !== termIdRef.current) return
      setTerm((prev) => (prev && prev.id === payload.id ? { ...prev, status: 'exited', exitCode: payload.code } : prev))
    })
    return () => { offData?.(); offExit?.() }
  }, [])

  const applyAttached = useCallback((rec: { id: string; cwd?: string; shell?: string; status?: 'running' | 'exited'; exitCode?: number | null; buffer?: string }) => {
    termIdRef.current = rec.id
    setTerm({
      id: rec.id,
      cwd: rec.cwd || cwd || '',
      shell: rec.shell || 'shell',
      status: rec.status || 'running',
      exitCode: rec.exitCode ?? null,
    })
    setOutput(clampOutput(stripAnsi(rec.buffer || '')))
    setAutoFollow(true)
  }, [cwd])

  const spawnTerminal = useCallback(async (opts?: { reuse?: boolean; clearOutput?: boolean }) => {
    const api = window.electronAPI?.terminal
    if (!api) {
      setError(tr('workspace.terminal.ipc_unavailable', 'Terminal IPC is unavailable. Restart the app to enable it.'))
      return
    }
    const seq = ++spawnSeqRef.current
    setLoading(true)
    setError(null)
    if (opts?.clearOutput) setOutput('')

    try {
      if (opts?.reuse !== false && sessionId != null) {
        const listed = await api.list({ sessionId })
        if (seq !== spawnSeqRef.current) return
        const running = Array.isArray(listed) ? listed.find((item) => item.status === 'running') : null
        if (running) { applyAttached(running); return }
      }
      const res = await api.spawn({ sessionId: sessionId ?? undefined, cwd: cwd ?? undefined, reuse: opts?.reuse !== false })
      if (seq !== spawnSeqRef.current) return
      if (!res?.ok || !res.id) {
        setError(res?.error || tr('workspace.terminal.spawn_failed', 'Failed to start terminal session.'))
        return
      }
      applyAttached({ ...res, id: res.id })
    } catch (err) {
      if (seq !== spawnSeqRef.current) return
      setError(err instanceof Error ? err.message : tr('workspace.terminal.spawn_failed', 'Failed to start terminal session.'))
    } finally {
      if (seq === spawnSeqRef.current) setLoading(false)
    }
  }, [sessionId, cwd, applyAttached])

  useEffect(() => { void spawnTerminal({ reuse: true }) }, [sessionId, spawnTerminal])

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (el) setAutoFollow(el.scrollHeight - el.scrollTop - el.clientHeight <= 24)
  }, [])

  const writeData = useCallback(async (data: string) => {
    const api = window.electronAPI?.terminal
    const id = termIdRef.current
    if (!api || !id) return false
    try {
      const res = await api.write({ id, data })
      if (!res?.ok) {
        setError(res?.error || tr('workspace.terminal.write_failed', 'Unable to send input to terminal.'))
        return false
      }
      setError(null)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('workspace.terminal.write_failed', 'Unable to send input to terminal.'))
      return false
    }
  }, [])

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    if (!term || term.status !== 'running') return
    const raw = command
    const trimmed = raw.trim()
    if (trimmed) {
      const hist = historyRef.current
      if (hist[hist.length - 1] !== trimmed) {
        hist.push(trimmed)
        if (hist.length > MAX_CMD_HISTORY) hist.shift()
      }
    }
    historyIdxRef.current = -1
    draftCmdRef.current = ''
    setCommand('')
    setAutoFollow(true)
    if (await writeData(`${raw}\n`)) {
      setOutput((prev) => clampOutput(`${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}$ ${raw}\n`))
    }
  }, [term, command, writeData])

  const handleInterrupt = useCallback(() => {
    if (term?.status === 'running') void writeData('\x03')
  }, [term, writeData])

  const handleKill = useCallback(async () => {
    const api = window.electronAPI?.terminal
    const id = termIdRef.current
    if (!api || !id) return
    try { await api.kill({ id }) } catch {}
    setTerm((prev) => (prev && prev.id === id ? { ...prev, status: 'exited', exitCode: null } : prev))
    termIdRef.current = null
  }, [])

  const handleRestart = useCallback(async () => {
    const api = window.electronAPI?.terminal
    const id = termIdRef.current
    if (api && id) { try { await api.kill({ id }) } catch {} }
    termIdRef.current = null
    await spawnTerminal({ reuse: false, clearOutput: true })
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [spawnTerminal])

  const handleCopy = useCallback(async () => {
    if (!output) return
    try {
      if (window.electronAPI?.system?.clipboardWrite) await window.electronAPI.system.clipboardWrite(output)
      else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(output)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 1600)
    } catch {}
  }, [output])

  const handleSendToChat = useCallback(() => {
    const trimmed = output.trim()
    if (!trimmed) return
    const tail = trimmed.length > QUOTE_TAIL_CHARS ? trimmed.slice(trimmed.length - QUOTE_TAIL_CHARS) : trimmed
    const header = term?.cwd ? `Terminal (${compactCwd(term.cwd)})` : 'Terminal output'
    window.dispatchEvent(new CustomEvent('aether:quote-message', {
      detail: { content: `${header}\n\`\`\`text\n${tail}\n\`\`\`` },
    }))
  }, [output, term?.cwd])

  const handleInputKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      if (e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
        e.preventDefault()
        handleInterrupt()
      }
      return
    }
    const hist = historyRef.current
    if (e.key === 'ArrowUp' && hist.length > 0) {
      e.preventDefault()
      if (historyIdxRef.current === -1) {
        draftCmdRef.current = command
        historyIdxRef.current = hist.length - 1
      } else if (historyIdxRef.current > 0) historyIdxRef.current -= 1
      setCommand(hist[historyIdxRef.current] ?? '')
    } else if (e.key === 'ArrowDown' && historyIdxRef.current !== -1) {
      e.preventDefault()
      if (historyIdxRef.current < hist.length - 1) {
        historyIdxRef.current += 1
        setCommand(hist[historyIdxRef.current] ?? '')
      } else {
        historyIdxRef.current = -1
        setCommand(draftCmdRef.current)
      }
    }
  }, [command, handleInterrupt])

  const isRunning = term?.status === 'running'
  const statusColor = isRunning ? 'var(--success)' : 'var(--error)'
  const statusLabel = isRunning
    ? tr('workspace.terminal.running', 'Running')
    : term
      ? tr('workspace.terminal.exited', 'Exited{0}', term.exitCode != null ? ` (${term.exitCode})` : '')
      : tr('workspace.terminal.idle', 'Idle')

  return (
    <div className={`h-full flex flex-col min-h-0 bg-[var(--bg-primary)] text-[var(--text-primary)] ${className}`}>
      <div className="shrink-0 flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isRunning ? 'animate-pulse motion-reduce:animate-none' : ''}`} style={{ backgroundColor: statusColor }} aria-hidden="true" />
          <span className="text-[11px] font-medium text-[var(--text-primary)] shrink-0">{term?.shell || tr('workspace.tab.terminal', 'Terminal')}</span>
          <span className="text-[10.5px] font-mono text-[var(--text-muted)] truncate" title={term?.cwd || cwd || ''}>
            {compactCwd(term?.cwd || cwd || '') || statusLabel}
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button type="button" onClick={handleSendToChat} disabled={!output.trim()} className={TOOL_BTN} title={tr('workspace.terminal.send_to_chat', 'Send output to chat')} aria-label={tr('workspace.terminal.send_to_chat', 'Send output to chat')}>
            <MessageSquarePlus size={12} />
            <span className="hidden sm:inline">{tr('workspace.terminal.quote_short', 'Chat')}</span>
          </button>
          <button type="button" onClick={handleCopy} disabled={!output} className={ICON_BTN} title={tr('common.copy', 'Copy output')} aria-label={tr('common.copy', 'Copy output')}>
            {copied ? <Check size={12} style={{ color: 'var(--success)' }} /> : <Copy size={12} />}
          </button>
          <button type="button" onClick={() => setOutput('')} disabled={!output} className={ICON_BTN} title={tr('workspace.terminal.clear', 'Clear output')} aria-label={tr('workspace.terminal.clear', 'Clear output')}>
            <Eraser size={12} />
          </button>
          <button type="button" onClick={handleRestart} disabled={loading} className={ICON_BTN} title={tr('workspace.terminal.restart', 'Restart terminal')} aria-label={tr('workspace.terminal.restart', 'Restart terminal')}>
            <RotateCw size={12} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />
          </button>
          <button type="button" onClick={handleKill} disabled={!isRunning} className={ICON_BTN} title={tr('workspace.terminal.kill', 'Kill terminal')} aria-label={tr('workspace.terminal.kill', 'Kill terminal')}>
            <Square size={11} />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="shrink-0 px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] text-[11px] flex items-center justify-between gap-2" style={{ color: 'var(--error)' }}>
          <span className="truncate">{error}</span>
          <button type="button" onClick={() => void spawnTerminal({ reuse: false })} className={`px-2 py-0.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.98] cursor-pointer shrink-0 ${FOCUS_RING}`}>
            {tr('common.retry', 'Retry')}
          </button>
        </div>
      )}

      <pre ref={scrollRef} onScroll={handleScroll} className="flex-1 min-h-0 overflow-auto p-3 m-0 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words bg-[var(--bg-primary)] text-[var(--text-primary)] select-text">
        {loading && !output ? (
          <span className="text-[var(--text-muted)]">{tr('workspace.terminal.starting', 'Starting shell session...')}</span>
        ) : output ? output : (
          <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
            <TerminalIcon size={12} className="shrink-0" />
            <span>{tr('workspace.terminal.empty', 'Shell ready. Type a command below to run it in this workspace.')}</span>
          </span>
        )}
      </pre>

      <form onSubmit={handleSubmit} className="shrink-0 flex items-center gap-1.5 px-2.5 py-2 border-t border-[var(--border)] bg-[var(--bg-secondary)]">
        <span className="font-mono text-[11.5px] font-semibold text-[var(--accent)] select-none shrink-0" aria-hidden="true">$</span>
        <input
          ref={inputRef}
          type="text"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleInputKeyDown}
          disabled={!isRunning}
          spellCheck={false}
          autoComplete="off"
          placeholder={isRunning
            ? tr('workspace.terminal.placeholder', 'Enter command (Up/Down history)')
            : tr('workspace.terminal.exited_placeholder', 'Terminal exited. Restart to run commands.')}
          aria-label={tr('workspace.terminal.input_label', 'Terminal command input')}
          className={`flex-1 min-w-0 h-7 px-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] font-mono text-[11.5px] disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
        />
        <button
          type="button"
          onClick={handleInterrupt}
          disabled={!isRunning}
          title={tr('workspace.terminal.interrupt', 'Send interrupt (Ctrl+C)')}
          aria-label={tr('workspace.terminal.interrupt', 'Send interrupt (Ctrl+C)')}
          className={`h-7 px-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg-primary)] text-[10.5px] font-mono font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 ${FOCUS_RING}`}
        >
          Ctrl+C
        </button>
        {isRunning ? (
          <button
            type="submit"
            disabled={!command.trim()}
            title={tr('workspace.terminal.run', 'Run command')}
            aria-label={tr('workspace.terminal.run', 'Run command')}
            className={`h-7 w-7 inline-flex items-center justify-center rounded-[6px] border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 ${FOCUS_RING}`}
          >
            <Play size={11} />
          </button>
        ) : (
          <button
            type="button"
            onClick={handleRestart}
            disabled={loading}
            className={`h-7 px-2 rounded-[6px] border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium hover:opacity-90 active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 ${FOCUS_RING}`}
          >
            {tr('workspace.terminal.restart_short', 'Start')}
          </button>
        )}
      </form>
    </div>
  )
}
