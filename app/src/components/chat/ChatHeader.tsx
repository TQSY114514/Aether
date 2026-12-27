import Tooltip from '@/components/Tooltip'
import HoverMarquee from '@/components/ui/HoverMarquee'
import CwdNavigator from '@/components/chat/CwdNavigator'
import WorkspaceQuickMenu from '@/components/workspace/WorkspaceQuickMenu'
import ArtifactsPopover from '@/components/workspace/ArtifactsPopover'
import type { ExtractedArtifact, PreviewTarget, WorkspaceTab } from '@/components/workspace/workspaceState'
import type { SessionReviewSummary } from '@/utils/sessionReview'
import { t } from '@/utils/i18n'
import { Bot, FileDiff, History, PanelRight, Search, Swords } from 'lucide-react'

const TRUST_DOT: Record<string, string> = { green: 'var(--success)', yellow: 'var(--warning)', red: 'var(--error)' }
const TRUST_TIP: Record<string, string> = { green: 'trusted', yellow: 'neutral', red: 'cautious' }

function tr(key: string, fallback: string, ...args: (string | number)[]): string {
  const resolved = t(key, ...args)
  if (resolved !== key) return resolved
  return args.length ? fallback.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : fallback
}

const HEADER_ICON_BTN =
  'h-7 w-7 flex items-center justify-center rounded-[6px] border text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer shrink-0'

const HEADER_PILL_BTN =
  'h-7 flex items-center gap-1.5 rounded-[6px] border text-[11px] font-medium hover:opacity-90 active:scale-[0.98] motion-reduce:scale-100 motion-reduce:transform-none disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer select-none shrink-0'

export interface ChatHeaderProps {
  currentSessionId: number | null
  activeSessionTitle: string
  trustBadge: { trust: number; color: string; label: string } | null
  chatMode: string
  localArenaIds: [number | null, number | null]
  allArenaModels: Array<{ id: number; name: string }>
  scoreByModel: Record<number, number>
  arenaTemperatures: number[] | null
  onSetModelSlot: (slot: 0 | 1, modelId: number | null) => void
  onSetArenaTemperatures: (temps: number[] | null) => void
  onToggleSplitRun: () => void
  effectiveReview: { fileCount: number; totalAdded: number; totalRemoved: number }
  reviewSummary: SessionReviewSummary
  effectiveRunningSubagents: number
  activeCwd: string | null
  headerGit: { branch?: string; isClean?: boolean } | null
  headerRule: { has: boolean; fileName: string | null } | null
  isStreaming: boolean
  onFallbackWorkspaceChange: (ws: string | null) => void
  railOpen: boolean
  railActiveTab: WorkspaceTab
  sessionArtifacts: ExtractedArtifact[]
  onToggleRailTab: (tab: WorkspaceTab) => void
  onOpenRailTab: (tab: WorkspaceTab) => void
  onToggleRailOpen: () => void
  onToggleAgents: () => void
  onOpenAgents: () => void
  onInspectSubagent: (id: string) => void
  onOpenArtifact: (target: PreviewTarget) => void
  onOpenFileInRail: (path: string) => void
}

/** Conversation top header bar with responsive <1024px layout hygiene and unified 48px chrome. */
export default function ChatHeader({
  currentSessionId,
  activeSessionTitle,
  trustBadge,
  chatMode,
  localArenaIds,
  allArenaModels,
  scoreByModel,
  arenaTemperatures,
  onSetModelSlot,
  onSetArenaTemperatures,
  onToggleSplitRun,
  effectiveReview,
  reviewSummary,
  effectiveRunningSubagents,
  activeCwd,
  headerGit,
  headerRule,
  isStreaming,
  onFallbackWorkspaceChange,
  railOpen,
  railActiveTab,
  sessionArtifacts,
  onToggleRailTab,
  onOpenRailTab,
  onToggleRailOpen,
  onToggleAgents,
  onOpenAgents,
  onInspectSubagent,
  onOpenArtifact,
  onOpenFileInRail,
}: ChatHeaderProps) {
  const isChangesActive = railOpen && railActiveTab === 'changes'
  const isAgentsActive = railOpen && railActiveTab === 'agents'

  return (
    <header
      className="h-12 border-b flex items-center justify-between gap-2 px-3 lg:px-4 shrink-0 bg-[var(--content-bg)] app-drag wco-pr relative z-30 min-w-0"
      style={{ borderColor: 'var(--border)' }}
    >
      {!currentSessionId ? (
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span
            className="text-sm font-semibold truncate tracking-tight"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--heading-font, var(--font-sans))' }}
          >
            {t('chat.new')}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 min-w-0 flex-1 max-w-[360px] app-no-drag">
          {trustBadge && (
            <Tooltip text={`Trust: ${trustBadge.trust}/100 · ${TRUST_TIP[trustBadge.color] || trustBadge.label}`}>
              <div
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: TRUST_DOT[trustBadge.color] || 'var(--text-muted)' }}
              />
            </Tooltip>
          )}
          <HoverMarquee
            text={activeSessionTitle}
            className="text-sm font-semibold tracking-tight flex-1 min-w-0"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--heading-font, var(--font-sans))' }}
          />
        </div>
      )}

      <div className="flex items-center gap-1 lg:gap-1.5 shrink-0 ml-auto app-no-drag min-w-0">
        {chatMode === 'arena' && (
          <div className="flex items-center gap-1 shrink-0 animate-fade-in">
            <div
              className="h-7 flex items-center gap-1 px-1 rounded-[6px] border"
              style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border)' }}
            >
              {([0, 1] as const).map((slot) => (
                <div key={slot} className="contents">
                  {slot === 1 && (
                    <span className="text-[9.5px] font-mono font-semibold px-0.5 select-none" style={{ color: 'var(--text-muted)' }}>
                      VS
                    </span>
                  )}
                  <select
                    value={localArenaIds[slot] ?? ''}
                    onChange={(e) => onSetModelSlot(slot, Number(e.target.value) || null)}
                    aria-label={t(slot === 0 ? 'chat.arena.model1' : 'chat.arena.model2')}
                    className="h-5.5 text-[11px] font-medium px-1.5 rounded-[4px] border-0 outline-none max-w-[100px] lg:max-w-[125px] truncate cursor-pointer hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none"
                    style={{ backgroundColor: 'var(--content-bg)', color: 'var(--text-primary)' }}
                  >
                    <option value="">{t(slot === 0 ? 'chat.arena.model1' : 'chat.arena.model2')}</option>
                    {allArenaModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}{scoreByModel[m.id] ? ` (${scoreByModel[m.id]})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <select
              value={arenaTemperatures ? arenaTemperatures.join(',') : ''}
              onChange={(e) => { const v = e.target.value; onSetArenaTemperatures(v ? v.split(',').map(Number) : null) }}
              title={t('chat.arena.temp_title')}
              className="hidden lg:block h-7 text-[11px] font-medium px-1.5 rounded-[6px] border outline-none max-w-[95px] hover:bg-[var(--bg-secondary)] active:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none cursor-pointer"
              style={{ backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
            >
              <option value="">{t('chat.arena.single')}</option>
              <option value="0.2,0.8">{t('chat.arena.temp_pair')}</option>
              <option value="0.2,0.5,0.8">{t('chat.arena.temp_triple')}</option>
            </select>
          </div>
        )}

        {effectiveReview.fileCount > 0 && (
          <Tooltip text={t('chat.review_tooltip')}>
            <button
              type="button"
              onClick={() => onToggleRailTab('changes')}
              className={`${HEADER_PILL_BTN} px-2 lg:px-2.5`}
              style={{
                borderColor: isChangesActive ? 'var(--accent)' : 'var(--border)',
                backgroundColor: isChangesActive ? 'var(--accent)' : 'var(--bg-secondary)',
                color: isChangesActive ? 'var(--accent-fg)' : 'var(--text-primary)',
              }}
              aria-label={t('chat.review_tooltip')}
              aria-expanded={isChangesActive}
            >
              <FileDiff size={12} className="shrink-0" style={{ color: isChangesActive ? 'currentColor' : 'var(--accent)' }} />
              <span className="hidden lg:inline">
                {t(effectiveReview.fileCount === 1 ? 'chat.review_file_count_one' : 'chat.review_file_count_many', effectiveReview.fileCount)}
              </span>
              <span className="lg:hidden font-mono text-[10.5px] font-semibold tabular-nums">
                {effectiveReview.fileCount}
              </span>
              <span className="flex items-center gap-1 font-mono text-[10.5px] font-semibold tabular-nums ms-0.5">
                {effectiveReview.totalAdded > 0 && <span style={{ color: isChangesActive ? 'currentColor' : 'var(--success)' }}>+{effectiveReview.totalAdded}</span>}
                {effectiveReview.totalRemoved > 0 && <span style={{ color: isChangesActive ? 'currentColor' : 'var(--error)' }}>-{effectiveReview.totalRemoved}</span>}
              </span>
            </button>
          </Tooltip>
        )}

        {effectiveRunningSubagents > 0 && (
          <Tooltip text={tr('workspace.subagents_running', '{0} subagent(s) running', effectiveRunningSubagents)}>
            <button
              type="button"
              onClick={onToggleAgents}
              className={`${HEADER_PILL_BTN} px-2`}
              style={{
                borderColor: isAgentsActive ? 'var(--accent)' : 'var(--border)',
                backgroundColor: isAgentsActive ? 'var(--accent)' : 'var(--bg-secondary)',
                color: isAgentsActive ? 'var(--accent-fg)' : 'var(--text-primary)',
              }}
              aria-label={tr('workspace.tab.agents', 'Agents')}
              aria-expanded={isAgentsActive}
            >
              <span className="w-1.5 h-1.5 rounded-full shrink-0 animate-pulse motion-reduce:animate-none" style={{ backgroundColor: isAgentsActive ? 'currentColor' : 'var(--success)' }} />
              <Bot size={12} className="shrink-0" style={{ color: isAgentsActive ? 'currentColor' : 'var(--accent)' }} />
              <span className="font-mono text-[10.5px] font-semibold tabular-nums">{effectiveRunningSubagents}</span>
            </button>
          </Tooltip>
        )}

        <CwdNavigator
          activeCwd={activeCwd}
          headerGit={headerGit}
          headerRule={headerRule}
          isStreaming={isStreaming}
          onFallbackWorkspaceChange={onFallbackWorkspaceChange}
        />

        <Tooltip text={chatMode === 'arena' ? t('chat.split_run.exit') : t('chat.split_run.desc')}>
          <button
            type="button"
            onClick={onToggleSplitRun}
            aria-pressed={chatMode === 'arena'}
            aria-label={t('chat.split_run.label')}
            className={HEADER_ICON_BTN}
            style={chatMode === 'arena'
              ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
              : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
          >
            <Swords size={12} style={{ color: chatMode === 'arena' ? 'currentColor' : 'var(--accent)' }} />
          </button>
        </Tooltip>

        {currentSessionId && (
          <>
            <Tooltip text={t('chat.search_placeholder', '搜索对话内容 (Ctrl+F)')}>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('aether:toggle-chat-search'))}
                className={HEADER_ICON_BTN}
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}
                aria-label={t('chat.search_placeholder', '搜索对话内容')}
              >
                <Search size={12} />
              </button>
            </Tooltip>
            <Tooltip text={t('agent.timeline.view_toggle', '运行时间线')}>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('aether:toggle-run-timeline'))}
                className={HEADER_ICON_BTN}
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--content-bg)' }}
                aria-label={t('agent.timeline.view_toggle', '运行时间线')}
              >
                <History size={12} style={{ color: 'var(--accent)' }} />
              </button>
            </Tooltip>
          </>
        )}

        <ArtifactsPopover
          key={currentSessionId ?? 'none'}
          sessionId={currentSessionId}
          cwd={activeCwd}
          modifiedFiles={reviewSummary.files}
          artifacts={sessionArtifacts}
          onOpenArtifact={onOpenArtifact}
          onOpenFileInRail={onOpenFileInRail}
        />
        <WorkspaceQuickMenu
          sessionId={currentSessionId}
          changesCount={effectiveReview.fileCount}
          activeTab={railActiveTab}
          railOpen={railOpen}
          onSelectTab={onOpenRailTab}
          onOpenAgents={onOpenAgents}
          onInspectSubagent={onInspectSubagent}
        />

        <Tooltip text={tr('workspace.rail.toggle_tooltip', 'Workspace panel (Ctrl+Shift+E)')}>
          <button
            type="button"
            onClick={onToggleRailOpen}
            aria-pressed={railOpen}
            aria-label={tr('workspace.rail.label', 'Workspace panel')}
            className={HEADER_ICON_BTN}
            style={railOpen
              ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }
              : { backgroundColor: 'var(--content-bg)', borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
          >
            <PanelRight size={12} />
          </button>
        </Tooltip>
      </div>
    </header>
  )
}
