import { useMemo } from 'react'
import { m } from 'motion/react'
import { Compass, Flame, Zap } from 'lucide-react'
import Tooltip from '@/components/Tooltip'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { SPRING_PILL } from '@/utils/motion'
import type { AgentMode } from '@/store/types'

export interface AgentModeSelectorProps {
  mode: AgentMode
  onChange: (v: AgentMode) => void
  disabled?: boolean
  compact?: boolean
}

type SelectorMode = 'plan' | 'act' | 'yolo'

function toSelectorMode(m: AgentMode | string): SelectorMode {
  const norm = String(m || '').trim().toLowerCase()
  switch (norm) {
    case 'plan':
    case 'explore':
    case 'read_only':
    case 'readonly':
    case 'read-only':
    case 'review':
      return 'plan'
    case 'yolo':
    case 'unrestricted':
      return 'yolo'
    default:
      return 'act'
  }
}

export default function AgentModeSelector({ mode, onChange, disabled = false, compact = false }: AgentModeSelectorProps) {
  const language = useStore((s) => s.language)
  const isZh = language.startsWith('zh')

  const modes: {
    value: SelectorMode
    label: string
    tooltip: string
    Icon: typeof Compass
    activeTone?: string
  }[] = useMemo(() => [
    {
      value: 'plan',
      label: t('agent.mode.plan', 'Plan'),
      tooltip: t(
        'agent.mode.plan.desc',
        isZh
          ? 'Plan (只读规划) — 允许文件读取、代码搜索、只读 Git 与子代理探路；拦截写入与变更命令，输出结构化计划'
          : 'Plan (Read-Only) — Allows reads, search, read-only git and subagent exploration; blocks writes and mutating shell'
      ),
      Icon: Compass,
    },
    {
      value: 'act',
      label: t('agent.mode.act', 'Act'),
      tooltip: t(
        'agent.mode.act.desc',
        isZh
          ? 'Act (默认行动) — 常规读写编辑与构建测试自动执行，写前自动快照并展示内联 Diff 回滚；敏感路径及高危 Shell 需确认'
          : 'Act (Default) — Auto-executes reads, edits (with pre-write snapshot + inline Diff revert), and test commands; prompts only on high-risk operations'
      ),
      Icon: Zap,
    },
    {
      value: 'yolo',
      label: t('agent.mode.yolo', 'YOLO'),
      tooltip: t(
        'agent.mode.yolo.desc',
        isZh
          ? 'YOLO (全自动执行) — 自动放行工具与命令执行，跳过交互确认弹窗（仍保留系统关键目录与密钥推送防护）'
          : 'YOLO (Unrestricted) — Auto-approves tools and shell commands without confirmation prompts (retains system wipe and secret-push guards)'
      ),
      Icon: Flame,
      activeTone: 'var(--warning)',
    },
  ], [isZh])

  const activeMode = toSelectorMode(mode)

  return (
    <div
      className="inline-flex items-center h-6.5 p-0.5 rounded-[6px] border shrink-0"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
      role="group"
      aria-label={t('agent.mode.group_label', isZh ? '智能体运行模式' : 'Agent Operating Mode')}
    >
      {modes.map((opt) => {
        const isActive = opt.value === activeMode
        const Icon = opt.Icon
        return (
          <Tooltip key={opt.value} text={opt.tooltip}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(opt.value)}
              aria-pressed={isActive}
              aria-label={opt.tooltip}
              style={isActive && opt.activeTone ? { color: opt.activeTone } : undefined}
              className={`relative h-full inline-flex items-center rounded-[4px] font-medium outline-none select-none transition-[color,transform] duration-[var(--dur-fast)] motion-reduce:transition-none active:scale-[0.98] motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer ${
                compact ? 'px-2 text-[11px]' : 'px-2.5 text-[11px]'
              } ${
                isActive
                  ? 'text-[var(--accent)] font-semibold'
                  : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isActive && (
                <m.span
                  layoutId="agent-mode-pill"
                  transition={SPRING_PILL}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[4px] border"
                  style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}
                />
              )}
              <span className="relative z-[1] inline-flex items-center gap-1">
                <Icon size={11} className="shrink-0" aria-hidden="true" />
                <span>{opt.label}</span>
              </span>
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}
