import { useState, useEffect } from 'react'
import {
  Sliders,
  Server,
  Shield,
  Blocks,
  Brain,
} from 'lucide-react'
import { t } from '@/utils/i18n'
import GeneralDomain from '@/components/settings/domains/GeneralDomain'
import ProvidersRoutingDomain from '@/components/settings/domains/ProvidersRoutingDomain'
import AgentRuntimeDomain from '@/components/settings/domains/AgentRuntimeDomain'
import ExtensionsMcpDomain from '@/components/settings/domains/ExtensionsMcpDomain'
import MemoryEvolutionDomain from '@/components/settings/domains/MemoryEvolutionDomain'

export type SettingsDomainKey =
  | 'general'
  | 'providers-routing'
  | 'agent-runtime'
  | 'extensions-mcp'
  | 'memory-evolution'

interface DomainTab {
  key: SettingsDomainKey
  icon: typeof Sliders
  labelKey: string
  fallback: string
}

const DOMAIN_TABS: DomainTab[] = [
  { key: 'general', icon: Sliders, labelKey: 'settings.tab.general', fallback: '通用' },
  { key: 'providers-routing', icon: Server, labelKey: 'settings.tab.providers', fallback: '模型与路由' },
  { key: 'agent-runtime', icon: Shield, labelKey: 'settings.tab.agent', fallback: 'Agent 执行' },
  { key: 'extensions-mcp', icon: Blocks, labelKey: 'settings.tab.extensions', fallback: '扩展与 MCP' },
  { key: 'memory-evolution', icon: Brain, labelKey: 'settings.tab.memory', fallback: '记忆与自进化' },
]

type PendingSettingsWindow = Window & {
  __aetherPendingSettingsTab?: SettingsDomainKey
  __aetherPendingSettingsScrollId?: string
}

export default function SettingPage({ initialDomain = 'general' }: { initialDomain?: SettingsDomainKey }) {
  const [activeDomain, setActiveDomain] = useState<SettingsDomainKey>(() => {
    const pending = (window as PendingSettingsWindow).__aetherPendingSettingsTab
    if (pending && DOMAIN_TABS.some((d) => d.key === pending)) {
      delete (window as PendingSettingsWindow).__aetherPendingSettingsTab
      return pending
    }
    return initialDomain
  })

  useEffect(() => {
    const pending = (window as PendingSettingsWindow).__aetherPendingSettingsTab
    if (pending && DOMAIN_TABS.some((d) => d.key === pending)) {
      delete (window as PendingSettingsWindow).__aetherPendingSettingsTab
      setActiveDomain(pending)
      return
    }
    setActiveDomain(initialDomain)
  }, [initialDomain])

  useEffect(() => {
    const win = window as PendingSettingsWindow
    const scrollId = win.__aetherPendingSettingsScrollId
    if (!scrollId) return
    delete win.__aetherPendingSettingsScrollId
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const tid = window.setTimeout(() => {
      document.getElementById(scrollId)?.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      })
    }, 30)
    return () => window.clearTimeout(tid)
  }, [activeDomain])

  useEffect(() => {
    const onSwitchTab = (e: Event) => {
      const domain = (e as CustomEvent<SettingsDomainKey>).detail
      if (domain && DOMAIN_TABS.some((d) => d.key === domain)) {
        setActiveDomain(domain)
      }
    }
    window.addEventListener('aether:settings-tab', onSwitchTab)
    return () => window.removeEventListener('aether:settings-tab', onSwitchTab)
  }, [])

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent relative overflow-hidden">
      {/* Header & Domain Navigation */}
      <div className="shrink-0 px-6 pt-5 pb-3 border-b z-10" style={{ borderColor: 'var(--border)' }}>
        <h1 className="text-lg font-semibold mb-3" style={{ color: 'var(--text-primary)' }}>
          {t('settings.title', '系统设置')}
        </h1>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {DOMAIN_TABS.map((tab) => {
            const Icon = tab.icon
            const active = activeDomain === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveDomain(tab.key)}
                className={`flex items-center gap-2 px-3 py-1.5 text-xs rounded-md border font-medium transition-[background-color,border-color,color,scale,transform] motion-reduce:transition-none motion-reduce:enabled:active:scale-100 motion-reduce:transform-none enabled:active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                    : 'hover:bg-[var(--bg-secondary)]'
                }`}
                style={!active ? { borderColor: 'var(--border)', color: 'var(--text-secondary)' } : {}}
              >
                <Icon size={14} />
                <span>{t(tab.labelKey as any, tab.fallback)}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Domain Content View (lazy-mount, keep alive to preserve scroll/state) */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 z-10 scroll-bounce">
        <div className="max-w-4xl">
          <div className={activeDomain === 'general' ? '' : 'hidden'}><GeneralDomain /></div>
          <div className={activeDomain === 'providers-routing' ? '' : 'hidden'}><ProvidersRoutingDomain /></div>
          <div className={activeDomain === 'agent-runtime' ? '' : 'hidden'}><AgentRuntimeDomain /></div>
          <div className={activeDomain === 'extensions-mcp' ? '' : 'hidden'}><ExtensionsMcpDomain /></div>
          <div className={activeDomain === 'memory-evolution' ? '' : 'hidden'}><MemoryEvolutionDomain /></div>
        </div>
      </div>
    </div>
  )
}
