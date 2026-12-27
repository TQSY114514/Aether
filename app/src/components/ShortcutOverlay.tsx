import { useEffect } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { SHORTCUTS } from '@/shortcuts'
import { useMotionTransitions } from '@/utils/motion'
import { t } from '@/utils/i18n'

const GROUPS = ['global', 'chat', 'navigation'] as const

function KeyBadge({ label }: { label: string }) {
  return (
    <kbd className="inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 text-[10px] font-medium rounded border"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-secondary)', boxShadow: '0 1px 0 var(--border)' }}>
      {label}
    </kbd>
  )
}

/** Render the keyboard-shortcut reference overlay. */
export default function ShortcutOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const mt = useMotionTransitions()
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4" onClick={onClose}>
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: mt.snappy }}
            exit={{ opacity: 0, transition: mt.exit }}
            className="absolute inset-0 bg-black/50"
          />
          <m.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0, transition: mt.snappy }}
            exit={{ opacity: 0, scale: 0.97, y: 4, transition: mt.exit }}
            className="relative w-full max-w-md rounded-lg border shadow-xl p-6"
            style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('shortcuts.title')}</h2>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-md hover:bg-[var(--border)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer"
              >
                <kbd className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>ESC</kbd>
              </button>
            </div>
            <div className="space-y-4">
              {GROUPS.map((g) => (
                <div key={g}>
                  <h3 className="text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>{t(`shortcuts.group.${g}`)}</h3>
                  {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                    <div key={s.id} className="flex items-center justify-between py-1.5">
                      <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{s.desc}</span>
                      <div className="flex items-center gap-1">
                        {s.combos.map((c) => <KeyBadge key={c} label={c.replace('ArrowLeft', '←').replace('ArrowRight', '→')} />)}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <p className="text-[10px] mt-4 text-center" style={{ color: 'var(--text-muted)' }}>Press <kbd className="px-1 rounded border" style={{ borderColor: 'var(--border)' }}>Ctrl+?</kbd> or <kbd className="px-1 rounded border" style={{ borderColor: 'var(--border)' }}>Ctrl+/</kbd> to toggle</p>
          </m.div>
        </div>
      )}
    </AnimatePresence>
  )
}
