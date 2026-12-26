// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/sidebar/SidebarFooterNav.tsx
//
// Calm, non-bouncy footer navigation extracted from Sidebar.tsx so the left
// sidebar exposes direct 1-click access to Workspace, Models, Memory, Plugins,
// Arena, and Settings (aligned with Alma / ZCode / DeepSeek Harness) while
// keeping Sidebar.tsx well under the 650-line component ratchet.
// ─────────────────────────────────────────────────────────────────────────────

import { Brain, Cpu, FlaskConical, MessageSquare, Puzzle, Settings } from 'lucide-react'
import { getLang, t } from '@/utils/i18n'

type NavView = 'chat' | 'arena' | 'models' | 'memory' | 'skills' | 'settings'

export interface SidebarFooterNavProps {
  currentView: string
  compact?: boolean
  onSelect: (view: NavView) => void
}

function tr(key: string, en: string, zh: string): string {
  const resolved = t(key)
  if (resolved !== key) return resolved
  return getLang().startsWith('zh') ? zh : en
}

const FOCUS_RING =
  'outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none'

export default function SidebarFooterNav({ currentView, compact = false, onSelect }: SidebarFooterNavProps) {
  const primaryItems: Array<{ id: NavView; icon: typeof MessageSquare; label: string }> = [
    { id: 'chat', icon: MessageSquare, label: t('sidebar.nav.chat') },
    { id: 'arena', icon: FlaskConical, label: t('sidebar.nav.arena') },
    { id: 'models', icon: Cpu, label: tr('sidebar.nav.models', 'Models', '模型') },
    { id: 'memory', icon: Brain, label: tr('sidebar.nav.memory', 'Memory', '记忆') },
    { id: 'skills', icon: Puzzle, label: tr('workspace.quick.plugins', 'Plugins', '插件') },
    { id: 'settings', icon: Settings, label: t('sidebar.nav.settings') },
  ]

  if (compact) {
    return (
      <div className="mt-auto flex flex-col items-center gap-1 w-full pb-2">
        {primaryItems.map(({ id, icon: ItemIcon, label }) => {
          const active = currentView === id || (id === 'chat' && currentView === 'workspace')
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              title={label}
              aria-label={label}
              aria-current={active ? 'page' : undefined}
              className={`relative p-2 rounded-[6px] cursor-pointer active:opacity-80 ${FOCUS_RING} ${
                active
                  ? 'text-[var(--accent)] bg-[var(--elevated-bg,var(--content-bg))] border border-[var(--border)]'
                  : 'text-[var(--text-secondary)] border border-transparent hover:bg-[var(--elevated-bg,var(--bg-primary))] hover:text-[var(--text-primary)]'
              }`}
            >
              <ItemIcon size={15} />
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <nav aria-label={tr('sidebar.nav.label', 'Workbench navigation', '工作台导航')} className="p-1.5 shrink-0 border-t border-[var(--border)] space-y-1">
      <div className="grid grid-cols-3 gap-1">
        {primaryItems.slice(0, 3).map(({ id, icon: ItemIcon, label }) => {
          const active = currentView === id || (id === 'chat' && currentView === 'workspace')
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? 'page' : undefined}
              className={`flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium rounded-[6px] border cursor-pointer active:opacity-80 ${FOCUS_RING} ${
                active
                  ? 'bg-[var(--elevated-bg,var(--content-bg))] border-[var(--accent)] text-[var(--text-primary)]'
                  : 'bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] hover:text-[var(--text-primary)]'
              }`}
            >
              <ItemIcon size={13} className="shrink-0" style={active ? { color: 'var(--accent)' } : undefined} />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {primaryItems.slice(3).map(({ id, icon: ItemIcon, label }) => {
          const active = currentView === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? 'page' : undefined}
              className={`flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium rounded-[6px] border cursor-pointer active:opacity-80 ${FOCUS_RING} ${
                active
                  ? 'bg-[var(--elevated-bg,var(--content-bg))] border-[var(--accent)] text-[var(--text-primary)]'
                  : 'bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--elevated-bg,var(--bg-primary))] hover:text-[var(--text-primary)]'
              }`}
            >
              <ItemIcon size={13} className="shrink-0" style={active ? { color: 'var(--accent)' } : undefined} />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
