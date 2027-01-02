import { useState, useEffect, useRef } from 'react'
import { Brain, ChevronDown } from 'lucide-react'
import { t } from '@/utils/i18n'
import type { EffortLevel } from '@/store/types'

export const EFFORT_LEVELS: { value: EffortLevel; labelKey: string; tokens: string }[] = [
  { value: 'minimal', labelKey: 'effort.minimal', tokens: '1k' },
  { value: 'low', labelKey: 'effort.low', tokens: '2k' },
  { value: 'medium', labelKey: 'effort.medium', tokens: '8k' },
  { value: 'high', labelKey: 'effort.high', tokens: '16k' },
  { value: 'max', labelKey: 'effort.max', tokens: '32k' },
]

export interface EffortControlProps {
  thinkingEnabled: boolean
  onToggleThinking: (v: boolean) => void
  level: EffortLevel
  onLevelChange: (v: EffortLevel) => void
  isBinary?: boolean
  supportedEfforts?: EffortLevel[]
  compact?: boolean
  unsupported?: boolean
}

export default function EffortControl({
  thinkingEnabled,
  onToggleThinking,
  level,
  onLevelChange,
  isBinary = false,
  supportedEfforts,
  compact = false,
  unsupported = false,
}: EffortControlProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (unsupported && dropdownOpen) setDropdownOpen(false)
  }, [unsupported, dropdownOpen])

  useEffect(() => {
    if (!dropdownOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [dropdownOpen])

  const visibleLevels = supportedEfforts && supportedEfforts.length > 0
    ? EFFORT_LEVELS.filter((l) => supportedEfforts.includes(l.value))
    : EFFORT_LEVELS
  const currentLevel = level === 'off' ? 'medium' : level
  const idx = Math.max(0, EFFORT_LEVELS.findIndex((l) => l.value === currentLevel))
  const fill = (idx / (EFFORT_LEVELS.length - 1)) * 100

  if (compact) {
    if (unsupported) return null
    if (isBinary) {
      return (
        <button
          type="button"
          onClick={() => onToggleThinking(!thinkingEnabled)}
          className="h-6.5 flex items-center gap-1 px-1.5 rounded-[6px] border border-transparent hover:border-[var(--border)] text-[11px] font-medium transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          title={t('effort.tooltip')}
          aria-label={t('effort.tooltip')}
        >
          <Brain
            size={11.5}
            className="shrink-0"
            style={{ color: thinkingEnabled ? 'var(--accent)' : 'var(--text-muted)' }}
          />
          <span className="font-mono text-[10.5px] tabular-nums" style={{ color: thinkingEnabled ? 'var(--text-secondary)' : 'var(--text-muted)' }}>
            {thinkingEnabled ? t('thinking.on', 'On') : t('thinking.off', 'Off')}
          </span>
        </button>
      )
    }

    const curLabel = thinkingEnabled ? t(EFFORT_LEVELS[idx]?.labelKey || 'effort.medium') : t('thinking.off', 'Off')
    const itemCls = 'w-full flex items-center justify-between px-1.5 py-1 rounded-md text-[11px] hover:bg-[var(--bg-secondary)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none cursor-pointer'
    return (
      <div ref={dropdownRef} className="relative inline-block">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setDropdownOpen(!dropdownOpen)}
          className="h-6.5 flex items-center gap-1 px-1.5 rounded-[6px] border border-transparent hover:border-[var(--border)] text-[11px] font-medium transition-colors hover:bg-[var(--bg-secondary)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
          title={t('effort.tooltip')}
          aria-label={t('effort.tooltip')}
          aria-expanded={dropdownOpen}
        >
          <Brain
            size={11.5}
            className="shrink-0"
            style={{ color: thinkingEnabled ? 'var(--accent)' : 'var(--text-muted)' }}
          />
          <span className="text-[10.5px] whitespace-nowrap" style={{ color: thinkingEnabled ? 'var(--text-secondary)' : 'var(--text-muted)' }}>
            {curLabel}
          </span>
          <ChevronDown size={10} className="text-[var(--text-muted)] shrink-0 opacity-60" />
        </button>

        {dropdownOpen && (
          <div
            className="absolute bottom-full left-0 mb-1 w-48 rounded-lg border shadow-lg p-1.5 z-50 animate-spring-up motion-reduce:animate-none space-y-0.5 text-xs"
            style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
          >
            <div className="px-1.5 py-1 text-[10px] font-semibold border-b mb-1" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
              {t('quickdeck.thinking_depth', '思考深度 (Thinking)')}
            </div>

            <button
              type="button"
              onClick={() => {
                onToggleThinking(false)
                setDropdownOpen(false)
                triggerRef.current?.focus()
              }}
              className={itemCls}
              style={!thinkingEnabled ? { backgroundColor: 'var(--content-bg)' } : {}}
            >
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('thinking.off', 'Off')}
              </span>
            </button>

            {visibleLevels.map((lvl) => {
              const isCur = thinkingEnabled && currentLevel === lvl.value
              return (
                <button
                  key={lvl.value}
                  type="button"
                  onClick={() => {
                    onToggleThinking(true)
                    onLevelChange(lvl.value)
                    setDropdownOpen(false)
                    triggerRef.current?.focus()
                  }}
                  className={itemCls}
                  style={isCur ? { backgroundColor: 'var(--content-bg)' } : {}}
                >
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t(lvl.labelKey)}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>{lvl.tokens}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-1.5" title={t('effort.tooltip')}>
      <button
        type="button"
        onClick={() => onToggleThinking(!thinkingEnabled)}
        className={`thinking-toggle ${thinkingEnabled ? 'is-on' : 'is-off'}`}
        aria-label={t('effort.tooltip')}
        aria-pressed={thinkingEnabled}
      >
        <Brain size={13} />
      </button>
      {!isBinary && (
        <>
          <input
            type="range"
            min={0}
            max={4}
            step={1}
            value={idx}
            onChange={(e) => onLevelChange(EFFORT_LEVELS[parseInt(e.target.value, 10)].value)}
            className="effort-slider w-16 sm:w-20"
            disabled={!thinkingEnabled}
            style={{ ['--fill' as string]: `${fill}%` }}
          />
          <span className="text-[10px] w-6 tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {t(EFFORT_LEVELS[idx].labelKey)}
          </span>
        </>
      )}
    </div>
  )
}
