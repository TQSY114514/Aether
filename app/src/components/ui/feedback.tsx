import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Check, AlertCircle, AlertTriangle, Info, Bell, X, Sparkles } from 'lucide-react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { useMotionTransitions } from '@/utils/motion'

// ───────────────────────────────────────────────────────────────────────────
// Lightweight toast + confirm-dialog system (zero-dependency, shadcn-flavored).
//
// Exposes a singleton via `useUI()`:
//   toast(message, { type?: 'success'|'error'|'warning'|'info', duration?: 2500 })
//   confirm({ title, description, confirmText, danger }): Promise<boolean>
//
// Unifies the entire app's feedback:
//   - All toasts and task completion notices render in one single <Toaster />
//   - All confirms render in the accessible, keyboard-trapped <ConfirmHost />
// ───────────────────────────────────────────────────────────────────────────

export type ToastType = 'success' | 'error' | 'warning' | 'info'

export type ConfirmOptions = {
  title?: string
  description?: string
  message?: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

export type PromptOptions = {
  title?: string
  description?: string
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  cancelText?: string
}

type ConfirmState = (ConfirmOptions & { resolve: (v: boolean) => void }) | null
type PromptState = (PromptOptions & { resolve: (v: string | null) => void }) | null

export type UIApi = {
  toast: (message: string, opts?: { type?: ToastType; duration?: number }) => void
  confirm: (opts: ConfirmOptions) => Promise<boolean>
  prompt: (opts: PromptOptions) => Promise<string | null>
}

const UICtx = createContext<UIApi | null>(null)

let globalUI: UIApi | null = null

export function useUI(): UIApi {
  const ctx = useContext(UICtx)
  if (!ctx) {
    if (globalUI) return globalUI
    return {
      toast: (m, opts) => { useStore.getState().triggerToast(m, opts?.type || 'info') },
      confirm: (o) => Promise.resolve(window.confirm(o.title || o.description || o.message || '')),
      prompt: (o) => Promise.resolve(window.prompt(o.title || o.description || '', o.defaultValue || '')),
    }
  }
  return ctx
}

export function showToast(message: string, opts?: { type?: ToastType; duration?: number }) {
  if (globalUI) {
    globalUI.toast(message, opts)
  } else {
    useStore.getState().triggerToast(message, opts?.type || 'info')
  }
}

export function showConfirm(opts: ConfirmOptions): Promise<boolean> {
  if (globalUI) {
    return globalUI.confirm(opts)
  }
  return Promise.resolve(window.confirm(opts.title || opts.description || opts.message || ''))
}

export function showPrompt(opts: PromptOptions): Promise<string | null> {
  if (globalUI) {
    return globalUI.prompt(opts)
  }
  return Promise.resolve(window.prompt(opts.title || opts.description || '', opts.defaultValue || ''))
}

export function UIProvider({ children }: { children: ReactNode }) {
  const [confirmState, setConfirmState] = useState<ConfirmState>(null)
  const [promptState, setPromptState] = useState<PromptState>(null)

  const toast = useCallback((message: string, opts?: { type?: ToastType; duration?: number }) => {
    useStore.getState().triggerToast(message, opts?.type || 'info')
  }, [])

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ ...opts, resolve })
    })
  }, [])

  const prompt = useCallback((opts: PromptOptions) => {
    return new Promise<string | null>((resolve) => {
      setPromptState({ ...opts, resolve })
    })
  }, [])

  const closeConfirm = useCallback((val: boolean) => {
    if (confirmState) {
      confirmState.resolve(val)
      setConfirmState(null)
    }
  }, [confirmState])

  const closePrompt = useCallback((val: string | null) => {
    if (promptState) {
      promptState.resolve(val)
      setPromptState(null)
    }
  }, [promptState])

  const onConfirmYes = useCallback(() => closeConfirm(true), [closeConfirm])
  const onConfirmNo = useCallback(() => closeConfirm(false), [closeConfirm])

  useEffect(() => {
    globalUI = { toast, confirm, prompt }
    return () => { globalUI = null }
  }, [toast, confirm, prompt])

  return (
    <UICtx.Provider value={{ toast, confirm, prompt }}>
      {children}
      <Toaster />
      <ConfirmHost state={confirmState} onConfirm={onConfirmYes} onCancel={onConfirmNo} />
      <PromptHost state={promptState} onSubmit={closePrompt} />
    </UICtx.Provider>
  )
}

const ICONS = { success: Check, error: AlertCircle, warning: AlertTriangle, info: Info }
const ACCENTS = {
  success: 'var(--success)',
  error: 'var(--error)',
  warning: 'var(--warning)',
  info: 'var(--accent)',
}

function Toaster() {
  const mt = useMotionTransitions()
  const toasts = useStore((s) => s.toasts)
  const completionToasts = useStore((s) => s.completionToasts)
  const dismiss = useStore((s) => s.dismissToast)
  const selectSession = useStore((s) => s.selectSession)
  const setCurrentView = useStore((s) => s.setCurrentView)

  const handleSessionClick = (tItem: { id: number; sessionId: number; sessionTitle: string }) => {
    selectSession(tItem.sessionId)
    setCurrentView('chat')
    dismiss(tItem.id)
  }

  return (
    <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 pointer-events-none">
      <AnimatePresence initial={false}>
        {completionToasts.map((ct) => (
          <m.div
            key={`c-${ct.id}`}
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1, pointerEvents: 'auto', transition: mt.snappy }}
            exit={{ opacity: 0, y: 6, scale: 0.96, pointerEvents: 'none', transition: mt.exit }}
            onClick={() => handleSessionClick(ct)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                handleSessionClick(ct)
              }
            }}
            className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg border shadow-lg text-xs cursor-pointer transition-[opacity,background-color] duration-[var(--dur-fast)] motion-reduce:transition-none hover:opacity-95 active:opacity-85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] max-w-sm"
            style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--accent)', color: 'var(--text-primary)' }}
          >
            <Bell size={14} className="shrink-0" style={{ color: 'var(--accent)' }} />
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate">{t('chat.task_complete', '任务已完成')}</div>
              <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>{ct.sessionTitle || '会话'}</div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                dismiss(ct.id)
              }}
              className="w-5 h-5 inline-flex items-center justify-center rounded-[6px] opacity-60 hover:opacity-100 hover:bg-[var(--bg-secondary)] active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none shrink-0 cursor-pointer"
              aria-label={t('common.dismiss', '关闭')}
            >
              <X size={12} style={{ color: 'var(--text-muted)' }} />
            </button>
          </m.div>
        ))}

        {toasts.map((tItem) => {
          const type = tItem.type || 'info'
          const Icon = ICONS[type] || Info
          const isSpecial = tItem.message.includes('Self-improvement') || tItem.message.includes('Skill')

          return (
            <m.div
              key={`t-${tItem.id}`}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1, pointerEvents: 'auto', transition: mt.snappy }}
              exit={{ opacity: 0, y: 6, scale: 0.96, pointerEvents: 'none', transition: mt.exit }}
              className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg border shadow-lg text-xs max-w-sm"
              style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              {isSpecial ? (
                <Sparkles size={14} style={{ color: 'var(--accent)' }} className="shrink-0" />
              ) : (
                <Icon size={14} style={{ color: ACCENTS[type] }} className="shrink-0" />
              )}
              <span className="flex-1 font-medium leading-relaxed break-words">{tItem.message}</span>
              <button
                type="button"
                onClick={() => dismiss(tItem.id)}
                className="w-5 h-5 inline-flex items-center justify-center rounded-[6px] opacity-60 hover:opacity-100 hover:bg-[var(--bg-secondary)] active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none shrink-0 cursor-pointer"
                aria-label={t('common.dismiss', '关闭')}
              >
                <X size={12} style={{ color: 'var(--text-muted)' }} />
              </button>
            </m.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

// Accessible Confirm Modal with focus trap and Esc/Enter handling
function ConfirmHost({ state, onConfirm, onCancel }: { state: ConfirmState; onConfirm: () => void; onCancel: () => void }) {
  const confirmBtnRef = useRef<HTMLButtonElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!state) return

    // Auto-focus preferred button (cancel button if danger, confirm otherwise)
    if (state.danger) {
      cancelBtnRef.current?.focus()
    } else {
      confirmBtnRef.current?.focus()
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        if (document.activeElement === cancelBtnRef.current) {
          onCancel()
        } else {
          onConfirm()
        }
      } else if (e.key === 'Tab') {
        if (e.shiftKey) {
          if (document.activeElement === cancelBtnRef.current) {
            e.preventDefault()
            confirmBtnRef.current?.focus()
          }
        } else {
          if (document.activeElement === confirmBtnRef.current) {
            e.preventDefault()
            cancelBtnRef.current?.focus()
          }
        }
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state, onConfirm, onCancel])

  if (!state) return null
  const danger = state.danger
  const desc = state.description || state.message

  return (
    <div className="fixed inset-0 z-[101] flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50 modal-backdrop-fade" onClick={onCancel} />
      {/* Dialog */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="relative w-full max-w-sm rounded-lg border shadow-2xl p-5 animate-spring-up"
        style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
      >
        <h3 id="confirm-dialog-title" className="text-sm font-semibold font-heading mb-1.5" style={{ color: 'var(--text-primary)' }}>
          {state.title || t('common.confirm', '确认')}
        </h3>
        {desc && (
          <p className="text-xs leading-relaxed mb-4 whitespace-pre-line" style={{ color: 'var(--text-secondary)' }}>
            {desc}
          </p>
        )}
        <div className="flex justify-end gap-2 mt-4">
          <button
            ref={cancelBtnRef}
            onClick={onCancel}
            className="px-3.5 py-1.5 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-[background-color,transform] motion-reduce:transition-none press-scale"
            style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
          >
            {state.cancelText || t('common.cancel', '取消')}
          </button>
          <button
            ref={confirmBtnRef}
            onClick={onConfirm}
            className={`px-3.5 py-1.5 text-xs rounded-md ${danger ? 'text-[var(--error-fg)]' : 'text-[var(--accent-fg)]'} transition-[opacity,transform] motion-reduce:transition-none press-scale hover:opacity-90 shadow-sm font-medium`}
            style={{ backgroundColor: danger ? 'var(--error)' : 'var(--accent)' }}
          >
            {state.confirmText || t('common.confirm', '确定')}
          </button>
        </div>
      </div>
    </div>
  )
}

function PromptHost({ state, onSubmit }: { state: PromptState; onSubmit: (val: string | null) => void }) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit

  useEffect(() => {
    if (!state) return
    setValue(state.defaultValue || '')
    const previouslyFocused = document.activeElement as HTMLElement | null
    const timer = setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 0)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onSubmitRef.current(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
      previouslyFocused?.focus?.()
    }
  }, [state])

  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !formRef.current) return
    const nodes = Array.from(
      formRef.current.querySelectorAll<HTMLElement>(
        'input, button, [href], select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null)
    if (nodes.length === 0) return
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    const active = document.activeElement
    if (e.shiftKey && active === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  if (!state) return null

  return (
    <div className="fixed inset-0 z-[101] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={() => onSubmit(null)} />
      <form
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-dialog-title"
        onKeyDown={trapTab}
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit(value)
        }}
        className="relative w-full max-w-md rounded-lg border shadow-2xl p-5 animate-spring-up motion-reduce:animate-none"
        style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
      >
        <h3 id="prompt-dialog-title" className="text-sm font-semibold font-heading mb-1.5" style={{ color: 'var(--text-primary)' }}>
          {state.title || t('common.confirm', '确认')}
        </h3>
        {state.description && (
          <p className="text-xs leading-relaxed mb-3 whitespace-pre-line" style={{ color: 'var(--text-secondary)' }}>
            {state.description}
          </p>
        )}
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={state.placeholder || ''}
          className="w-full px-3 py-2 text-xs rounded-[6px] border outline-none bg-[var(--content-bg)] font-mono focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
        />
        <div className="flex justify-end gap-2 mt-4">
          <button
            type="button"
            onClick={() => onSubmit(null)}
            className="px-3.5 py-1.5 text-xs rounded-[6px] border hover:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
          >
            {state.cancelText || t('common.cancel', '取消')}
          </button>
          <button
            type="submit"
            className="px-3.5 py-1.5 text-xs rounded-[6px] text-[var(--accent-fg)] transition-opacity motion-reduce:transition-none hover:opacity-90 font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {state.confirmText || t('common.confirm', '确定')}
          </button>
        </div>
      </form>
    </div>
  )
}
