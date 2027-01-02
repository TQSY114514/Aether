import { useState, useMemo } from 'react'
import { ShieldCheck, Sparkles, RotateCcw, ChevronDown, ChevronUp, SlidersHorizontal, Search } from 'lucide-react'
import { t } from '@/utils/i18n'
import { useUI } from '@/components/ui/feedback'
import { useFlagsList, setFeatureFlag, refreshFeatureFlags } from '@/utils/featureFlags'

export default function FeatureFlagsCard() {
  const flags = useFlagsList()
  const { toast } = useUI()
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [showExperimental, setShowExperimental] = useState(false)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')

  const categories = useMemo(
    () => ['all', ...Array.from(new Set(flags.map((f) => f.category))).sort()],
    [flags]
  )
  const filteredFlags = useMemo(() => {
    const q = query.trim().toLowerCase()
    return flags.filter((f) => {
      if (category !== 'all' && f.category !== category) return false
      if (!q) return true
      const desc = t(`settings.flags.desc.${f.key}`, f.description).toLowerCase()
      return f.key.toLowerCase().includes(q) || desc.includes(q)
    })
  }, [flags, category, query])
  const isSearching = query.trim().length > 0
  const primaryFlags = useMemo(
    () => (isSearching ? filteredFlags : filteredFlags.filter((f) => f.default || f.enabled)),
    [filteredFlags, isSearching]
  )
  const experimentalFlags = useMemo(
    () => (isSearching ? [] : filteredFlags.filter((f) => !f.default && !f.enabled)),
    [filteredFlags, isSearching]
  )

  const nonDebugFlags = useMemo(() => flags.filter((f) => f.category !== 'debug'), [flags])
  const enabledNonDebugCount = useMemo(
    () => nonDebugFlags.filter((f) => f.enabled).length,
    [nonDebugFlags]
  )
  const isSafeModeActive = nonDebugFlags.length > 0 && nonDebugFlags.every((f) => (f.key === 'ux.firstRunWizard' ? true : !f.enabled))
  const isFullModeActive = nonDebugFlags.length > 0 && enabledNonDebugCount === nonDebugFlags.length

  const applySafePreset = async () => {
    if (busy) return
    setBusy(true)
    try {
      await window.electronAPI?.flags?.safeMode?.()
      await refreshFeatureFlags()
      toast(t('settings.flags.safe_applied', '已切换至安全模式（已关闭实验性特性）'), { type: 'info' })
    } catch {
      toast(t('settings.flags.update_failed', '特性开关更新失败'), { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const applyFullPreset = async () => {
    if (busy) return
    if (nonDebugFlags.length === 0) {
      toast(t('settings.flags.not_loaded', '特性列表尚未加载，请稍后重试'), { type: 'error' })
      return
    }
    setBusy(true)
    try {
      let failed = 0
      for (const f of nonDebugFlags) {
        if (!f.enabled) {
          const ok = await setFeatureFlag(f.key, true)
          if (!ok) failed++
        }
      }
      await refreshFeatureFlags()
      if (failed > 0) {
        toast(t('settings.flags.partial_failed', failed), { type: 'error' })
      } else {
        toast(t('settings.flags.full_applied'), { type: 'success' })
      }
    } catch {
      toast(t('settings.flags.update_failed'), { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const resetToSafeDefaults = async () => {
    if (busy) return
    if (flags.length === 0) {
      toast(t('settings.flags.not_loaded'), { type: 'error' })
      return
    }
    setBusy(true)
    try {
      let failed = 0
      for (const f of flags) {
        if (f.enabled !== f.default) {
          const ok = await setFeatureFlag(f.key, f.default)
          if (!ok) failed++
        }
      }
      await refreshFeatureFlags()
      if (failed > 0) {
        toast(t('settings.flags.partial_failed', failed), { type: 'error' })
      } else {
        toast(t('settings.flags.defaults_restored'), { type: 'info' })
      }
    } catch {
      toast(t('settings.flags.update_failed'), { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg p-4 space-y-3" style={{ border: '1px solid var(--border)' }}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <SlidersHorizontal size={14} style={{ color: 'var(--accent)' }} />
            <h2 className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {t('settings.flags', '特性开关 (Feature Flags)')}
            </h2>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('settings.flags.desc', '切换保守安全模式或完整功能模式，或逐项控制实验性能力。')}
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={busy}
            onClick={applySafePreset}
            className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border font-medium transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            style={
              isSafeModeActive
                ? { borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }
                : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
            }
          >
            <ShieldCheck size={12} style={isSafeModeActive ? { color: 'var(--accent)' } : undefined} />
            <span>{t('settings.flags.safe_mode', '安全模式')}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={applyFullPreset}
            className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border font-medium transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            style={
              isFullModeActive
                ? { borderColor: 'var(--accent)', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }
                : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
            }
          >
            <Sparkles size={12} style={isFullModeActive ? { color: 'var(--accent)' } : undefined} />
            <span>{t('settings.flags.full_mode', '完整模式')}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={resetToSafeDefaults}
            className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.98] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <RotateCcw size={11} />
            <span>{t('settings.flags.reset_defaults', '重置为安全默认')}</span>
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
        <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
          {enabledNonDebugCount} / {nonDebugFlags.length} {t('settings.flags.enabled_count', '项特性已启用')}
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-md hover:bg-[var(--bg-secondary)] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <span>{expanded ? t('settings.flags.collapse', '收起明细') : t('settings.flags.expand', '展开逐项开关')}</span>
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>

      {expanded && (
        <div className="space-y-2 pt-1">
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}>
            <Search size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('settings.flags.search_placeholder')}
              aria-label={t('settings.flags.search_label')}
              className="w-full bg-transparent outline-none text-xs"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            {categories.map((cat) => {
              const active = category === cat
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className="px-2 py-0.5 text-[10px] font-mono rounded border cursor-pointer transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                  style={active
                    ? { borderColor: 'var(--accent)', backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }
                    : { borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)', color: 'var(--text-muted)' }}
                >
                  {cat === 'all' ? t('settings.flags.category.all') : t(`settings.flags.category.${cat}`)}
                </button>
              )
            })}
          </div>
          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
            {(() => {
              const renderFlagRow = (flag: (typeof flags)[number]) => (
                <div
                  key={flag.key}
                  className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-md border"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
                        {flag.key}
                      </span>
                      <span
                        className="text-[10px] px-1.5 py-0.2 rounded border font-mono"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                      >
                        {t(`settings.flags.category.${flag.category}`)}
                      </span>
                    </div>
                    <p
                      className="text-[11px] mt-0.5 truncate"
                      title={t(`settings.flags.desc.${flag.key}`)}
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t(`settings.flags.desc.${flag.key}`)}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={flag.enabled}
                    aria-label={flag.key}
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      try {
                        const ok = await setFeatureFlag(flag.key, !flag.enabled)
                        if (!ok) toast(t('settings.flags.update_failed', '特性开关更新失败'), { type: 'error' })
                      } finally {
                        setBusy(false)
                      }
                    }}
                    className="relative w-9 h-4.5 rounded-full transition-colors motion-reduce:transition-none shrink-0 cursor-pointer hover:brightness-110 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                    style={{ backgroundColor: flag.enabled ? 'var(--accent)' : 'var(--border)' }}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full transition-transform duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none shadow-xs ${flag.enabled ? 'translate-x-[1.125rem]' : 'translate-x-0'}`}
                      style={{ backgroundColor: flag.enabled ? 'var(--accent-fg)' : 'var(--toggle-knob, var(--elevated-bg))' }}
                    />
                  </button>
                </div>
              )
              return (
                <>
                  {primaryFlags.map(renderFlagRow)}
                  {experimentalFlags.length > 0 && (
                    <div className="pt-1 space-y-1.5">
                      <button
                        type="button"
                        aria-expanded={showExperimental}
                        onClick={() => setShowExperimental((v) => !v)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium rounded-md border cursor-pointer transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:opacity-80 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', backgroundColor: 'var(--content-bg)' }}
                      >
                        <span>
                          {showExperimental
                            ? t('settings.flags.experimental_hide', experimentalFlags.length)
                            : t('settings.flags.experimental_show', experimentalFlags.length)}
                        </span>
                        {showExperimental ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                      {showExperimental && experimentalFlags.map(renderFlagRow)}
                    </div>
                  )}
                </>
              )
            })()}
          </div>
        </div>
      )}
    </div>
  )
}
