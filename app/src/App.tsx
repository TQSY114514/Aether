import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useStore } from '@/store'
import { ensureAllListeners } from '@/store'
import { applyTheme } from '@/utils/theme'
import Sidebar from '@/components/sidebar/Sidebar'
import ChatPage from '@/pages/ChatPage'
import PermissionDialog from '@/components/chat/PermissionDialog'
import CommandPalette from '@/components/CommandPalette'
import ShortcutOverlay from '@/components/ShortcutOverlay'
import ErrorBoundary from '@/components/ErrorBoundary'
import { useUI } from '@/components/ui/feedback'
import { useShortcuts } from '@/hooks/useShortcuts'
import { useFeatureFlag } from '@/utils/featureFlags'
import { PanelLeft, ChevronLeft } from 'lucide-react'
import { m } from 'motion/react'
import { useMotionTransitions } from '@/utils/motion'
import { t } from '@/utils/i18n'

const loadArenaPage = () => import('@/pages/ArenaPage')
const loadSettingPage = () => import('@/pages/SettingPage')
const ArenaPage = lazy(loadArenaPage)
const SettingPage = lazy(loadSettingPage)
const CheckpointTimelineDrawer = lazy(() => import('@/components/chat/CheckpointTimelineDrawer'))
const BtwDrawer = lazy(() => import('@/components/chat/BtwDrawer'))
const HandoffModal = lazy(() => import('@/components/chat/HandoffModal'))
const HarnessModalsHost = lazy(() => import('@/components/chat/HarnessModalsHost'))
const FirstRunWizard = lazy(() => import('@/components/onboarding/FirstRunWizard'))

const VIEW_TITLES: Record<string, string> = {
  chat: 'sidebar.nav.workspace',
  workspace: 'sidebar.nav.workspace',
  arena: 'sidebar.nav.arena',
  models: 'sidebar.nav.models',
  memory: 'sidebar.nav.memory',
  settings: 'sidebar.nav.settings',
  skills: 'settings.tools.skills',
}
/** Render the application shell and route the active workspace page. */
export default function App() {
  const currentView = useStore((s) => s.currentView)
  const setCurrentView = useStore((s) => s.setCurrentView)
  const createSession = useStore((s) => s.createSession)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const loadProviders = useStore((s) => s.loadProviders)
  const loadSessions = useStore((s) => s.loadSessions)
  const loadPersonas = useStore((s) => s.loadPersonas)
  const loadScores = useStore((s) => s.loadScores)
  const loadAllModels = useStore((s) => s.loadAllModels)
  const loadSettings = useStore((s) => s.loadSettings)
  const loadModels = useStore((s) => s.loadModels)
  const selectSession = useStore((s) => s.selectSession)
  const sessions = useStore((s) => s.sessions)
  const currentSessionId = useStore((s) => s.currentSessionId)
  const { confirm } = useUI()
  const mainRef = useRef<HTMLDivElement>(null)
  const shortcutsOpenRef = useRef(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [onboardingDone, setOnboardingDone] = useState<boolean | null>(null)
  const [initDone, setInitDone] = useState(false)
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [wizardActive, setWizardActive] = useState(false)
  const wizardStartedRef = useRef(false)
  const backgroundImage = useStore((s) => s.backgroundImage)
  const backgroundOpacity = useStore((s) => s.backgroundOpacity)
  const backgroundBlur = useStore((s) => s.backgroundBlur)
  const hasBg = backgroundImage !== null
  const providers = useStore((s) => s.providers)
  const theme = useStore((s) => s.theme)
  // Onboarding wizard: first-run only (no providers + not completed). The flag
  // default is on; fallback=true so it shows before the flags snapshot loads.
  const showWizard = useFeatureFlag('ux.firstRunWizard', true)

  // Read whether onboarding was completed/dismissed (persisted in settings).
  useEffect(() => {
    let cancelled = false
    window.electronAPI.settings.get('onboarding_done').then((v) => {
      if (!cancelled) setOnboardingDone(v === '1')
    }).catch(() => { if (!cancelled) setOnboardingDone(false) })
    return () => { cancelled = true }
  }, [])

  // Activate onboarding wizard only for true first-run (providers loaded successfully, 0 providers, and onboarding not done).
  // Once started, keep it mounted across provider creation or import until onDone() completes.
  useEffect(() => {
    if (wizardStartedRef.current) return
    if (initDone && providersLoaded && onboardingDone === false && showWizard && providers.length === 0) {
      wizardStartedRef.current = true
      setWizardActive(true)
    }
  }, [initDone, providersLoaded, onboardingDone, showWizard, providers.length])

  // Keep shortcutsOpenRef in sync with state so the keyboard handler (empty dep
  // array) can read the current value without re-binding on every toggle.
  useEffect(() => { shortcutsOpenRef.current = shortcutsOpen }, [shortcutsOpen])

  // Ensure global IPC listeners are registered (idempotent).
  useEffect(() => { ensureAllListeners() }, [])

  // Warn before closing/refreshing while streaming or with unsent input.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      const { sending, streamingBySession } = useStore.getState()
      if (sending || Object.keys(streamingBySession).length > 0) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])

  const bgLoadedRef = useRef(false)
  const sessionAutoSelectedRef = useRef(false)

  useEffect(() => {
    const init = async () => {
      try {
        await Promise.all([
          loadSettings(),
          loadProviders().then(() => setProvidersLoaded(true)),
          loadSessions(),
          loadPersonas(),
          loadScores(),
          loadAllModels(),
        ])
      } catch (err) {
        console.error('[Aether] init store load error:', err)
      } finally {
        setInitDone(true)
      }
      // Build modelsByProvider from the already-loaded allModels — avoids N
      // extra IPC round-trips (one per provider). This cuts startup time
      // significantly when multiple providers are configured.
      const allModels = useStore.getState().allModels
      const byProvider: Record<number, typeof allModels> = {}
      for (const m of allModels) {
        if (!byProvider[m.provider_id]) byProvider[m.provider_id] = []
        byProvider[m.provider_id].push(m)
      }
      useStore.setState({ modelsByProvider: byProvider })
      // Defer session auto-select and background-image load to next frame so
      // the EmptyState UI can paint first. This cuts perceived startup time.
      if (!sessionAutoSelectedRef.current) {
        sessionAutoSelectedRef.current = true
        requestAnimationFrame(async () => {
          const s = useStore.getState()
          if (s.sessions.length > 0 && !s.currentSessionId) {
            await s.selectSession(s.sessions[0].id)
          }
        })
      }
      if (!bgLoadedRef.current) {
        bgLoadedRef.current = true
        requestAnimationFrame(async () => {
          try {
            const dataUrl = await window.electronAPI.background.get()
            if (dataUrl) {
              applyTheme(useStore.getState().theme, true)
              useStore.setState({ backgroundImage: dataUrl })
            }
          } catch {}
        })
      }
    }
    init()
  }, [])

  // Protocol handler: respond to aetherai:// links
  useEffect(() => {
    const off = window.electronAPI?.protocol?.onOpen?.(async (payload: { action: string; workspace?: string }) => {
      if (payload.action === 'open' && payload.workspace) {
        // M6（2026-08 安全审计）：深链可静默切换 agent 工作区，先展示完整
        // 路径让用户确认；取消则不发生任何变更。
        const ok = await confirm({
          title: '切换工作目录',
          description: `是否将 Aether 的默认工作目录切换到：\n${payload.workspace}`,
          confirmText: '切换',
          cancelText: '取消',
        })
        if (!ok) return
        // 右键/协议「用 Aether 打开文件夹」→ 设为 agent 工作区 + 新建会话
        try { await window.electronAPI?.agent?.setWorkspace?.({ dir: payload.workspace }) } catch {}
        useStore.getState().newChat()
        return
      }
      if (payload.action === 'new' || payload.action === 'chat') {
        useStore.getState().newChat()
      }
      // 'tui' 动作属终端形态，桌面无对应 UI，忽略
    })
    return () => off?.()
  }, [])

  // Listen for system notification click navigation (P0-4)
  useEffect(() => {
    const off = window.electronAPI?.system?.onSwitchSession?.(async (payload) => {
      if (payload?.sessionId) {
        await useStore.getState().selectSession(payload.sessionId)
        useStore.getState().setCurrentView('chat')
      }
    })
    return () => off?.()
  }, [])

  // Tray "New Task" (ui:open-tasks) -> switch to chat view and open Tasks & Cron in WorkspaceRail
  useEffect(() => {
    const off = window.electronAPI?.task?.onOpenTasks?.(() => {
      const s = useStore.getState()
      const inChat = s.currentView === 'chat' || s.currentView === 'workspace'
      const win = window as unknown as { __aetherPendingOpenTasks?: boolean }
      win.__aetherPendingOpenTasks = true
      if (!inChat) s.setCurrentView('chat')
      const fire = () => window.dispatchEvent(new CustomEvent('aether:open-tasks-panel'))
      if (inChat) fire()
      else requestAnimationFrame(fire)
    })
    return () => off?.()
  }, [])

  // Conflict-free global shortcut (Ctrl/Cmd+Shift+E) to toggle the right WorkspaceRail
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        const s = useStore.getState()
        const inChat = s.currentView === 'chat' || s.currentView === 'workspace'
        if (!inChat) {
          ;(window as unknown as { __aetherPendingToggleRail?: boolean }).__aetherPendingToggleRail = true
          s.setCurrentView('chat')
        } else {
          window.dispatchEvent(new CustomEvent('aether:toggle-workspace-rail'))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Keyboard shortcuts — bound from the central registry (src/shortcuts.ts).
  // New shortcuts are registered there and show up in the help overlay for free.
  useShortcuts([
    { id: 'toggle-palette', run: () => setPaletteOpen((o) => !o) },
    { id: 'toggle-shortcuts', run: () => setShortcutsOpen((o) => !o) },
    { id: 'new-chat', run: () => useStore.getState().newChat() },
    {
      id: 'regenerate',
      when: () => {
        const s = useStore.getState()
        return !!s.currentSessionId && s.messages.length > 0
      },
      run: () => useStore.getState().regenerate(),
    },
    {
      id: 'stop',
      when: () => !shortcutsOpenRef.current, // ShortcutOverlay handles its own ESC
      run: () => {
        const s = useStore.getState()
        if (s.btwOpen || s.handoffOpen) {
          // If BTW drawer or Handoff modal is open, Escape closes the overlay, do not stop main generation
          return
        }
        if (s.sending) {
          s.stopGeneration()
          window.dispatchEvent(new CustomEvent('aether:generation-stopped'))
        } else if (s.currentView !== 'chat') {
          s.setCurrentView('chat')
        }
      },
    },
    { id: 'history-back', run: () => useStore.getState().goBack() },
    { id: 'history-forward', run: () => useStore.getState().goForward() },
    { id: 'undo', skipWhenEditable: true, run: () => useStore.getState().undoLastEdit() },
    { id: 'redo', skipWhenEditable: true, run: () => useStore.getState().redo() },
    { id: 'toggle-btw', run: () => useStore.getState().toggleBtw() },
  ])

  const renderPage = () => {
    switch (currentView) {
      case 'chat':
      case 'workspace':
        return <ChatPage />
      case 'arena':
        return <ArenaPage />
      case 'models':
        return <SettingPage initialDomain="providers-routing" />
      case 'memory':
        return <SettingPage initialDomain="memory-evolution" />
      case 'skills':
        return <SettingPage initialDomain="extensions-mcp" />
      case 'settings':
        return <SettingPage />
      default:
        return <ChatPage />
    }
  }

  const btwOpen = useStore((s) => s.btwOpen)
  const checkpointsOpen = useStore((s) => s.checkpointsOpen)
  const handoffOpen = useStore((s) => s.handoffOpen)
  const hasPendingPermission = useStore((s) => s.permissionRequests.some((r) => r.sessionId == null || r.sessionId === s.currentSessionId))
  const stageRecessed = Boolean(btwOpen || checkpointsOpen || handoffOpen || hasPendingPermission)
  const mt = useMotionTransitions()
  const hasMountedRef = useRef(false)
  useEffect(() => { hasMountedRef.current = true }, [])

  // Latch heavy drawers once opened so cold launch skips loading them while
  // preserving usePresence exit animations and BTW turn memory after first open.
  const [mountedOverlays, setMountedOverlays] = useState({ checkpoints: false, btw: false, handoff: false })
  useEffect(() => {
    if (!checkpointsOpen && !btwOpen && !handoffOpen) return
    setMountedOverlays((prev) => {
      const next = {
        checkpoints: prev.checkpoints || checkpointsOpen,
        btw: prev.btw || btwOpen,
        handoff: prev.handoff || handoffOpen,
      }
      return next.checkpoints === prev.checkpoints && next.btw === prev.btw && next.handoff === prev.handoff ? prev : next
    })
  }, [checkpointsOpen, btwOpen, handoffOpen])

  // Warm SettingPage chunk during idle time so quick shortcuts (30ms/80ms tab &
  // persona scroll events) never race a cold dynamic import.
  useEffect(() => {
    const warm = () => { void loadSettingPage() }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(warm, { timeout: 2000 })
      return () => { win.cancelIdleCallback?.(id) }
    }
    const tid = window.setTimeout(warm, 1200)
    return () => { window.clearTimeout(tid) }
  }, [])

  useEffect(() => {
    const syncBlur = () => {
      const blurred = document.hidden || !document.hasFocus()
      if (blurred) document.documentElement.setAttribute('data-window-blurred', 'true')
      else document.documentElement.removeAttribute('data-window-blurred')
    }
    syncBlur()
    window.addEventListener('blur', syncBlur)
    window.addEventListener('focus', syncBlur)
    document.addEventListener('visibilitychange', syncBlur)
    return () => {
      window.removeEventListener('blur', syncBlur)
      window.removeEventListener('focus', syncBlur)
      document.removeEventListener('visibilitychange', syncBlur)
      document.documentElement.removeAttribute('data-window-blurred')
    }
  }, [])

  return (
    <ErrorBoundary>
      <div ref={mainRef} className="relative flex h-full w-full overflow-hidden" style={{ backgroundColor: hasBg ? 'transparent' : 'var(--bg-primary)', color: 'var(--text-primary)' }}>
        {hasBg && (
          <div aria-hidden className="fixed inset-0 pointer-events-none"
            style={{
              zIndex: 0,
              backgroundImage: `url("${backgroundImage}")`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              backgroundRepeat: 'no-repeat',
              filter: backgroundBlur > 0 ? `blur(${backgroundBlur}px)` : undefined,
              opacity: backgroundOpacity / 100,
              transform: backgroundBlur > 0 ? 'scale(1.05)' : undefined,
            }} />
        )}
        <div
          className="spatial-stage flex flex-1 min-w-0 h-full w-full relative"
          data-recessed={stageRecessed ? 'true' : 'false'}
          style={{ zIndex: 1 }}
        >
          <Sidebar />
          <main className="flex-1 flex flex-col min-w-0 relative">
            <m.div
              key={currentView === 'workspace' ? 'chat' : currentView}
              initial={hasMountedRef.current && !mt.reduced ? { opacity: 0.001, y: 4 } : false}
              animate={{ opacity: 1, y: 0, transition: mt.snappy }}
              className="flex-1 flex flex-col min-h-0"
            >
              {currentView !== 'chat' && (
                <div className="h-12 border-b flex items-center justify-between px-4 shrink-0 bg-[var(--content-bg)] app-drag wco-pr" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setCurrentView('chat')}
                      className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-md border hover:bg-[var(--bg-secondary)] transition-colors app-no-drag cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                      title={t('chat.mode.normal')}
                    >
                      <ChevronLeft size={14} />
                      <span>{t('chat.mode.normal')}</span>
                    </button>
                    <span className="text-sm font-semibold tracking-tight ml-1" style={{ color: 'var(--text-primary)' }}>
                      {VIEW_TITLES[currentView] ? t(VIEW_TITLES[currentView]) : currentView}
                    </span>
                  </div>
                </div>
              )}
              <div className="flex-1 flex flex-col min-h-0">
                <Suspense fallback={<div className="flex-1 min-h-0" />}>
                  {renderPage()}
                </Suspense>
              </div>
            </m.div>
          </main>
        </div>
        {/* Fixed overlays stay outside .spatial-stage so transform never traps position:fixed */}
        {mountedOverlays.checkpoints && (
          <Suspense fallback={null}>
            <CheckpointTimelineDrawer />
          </Suspense>
        )}
        {mountedOverlays.btw && (
          <Suspense fallback={null}>
            <BtwDrawer />
          </Suspense>
        )}
        {mountedOverlays.handoff && (
          <Suspense fallback={null}>
            <HandoffModal />
          </Suspense>
        )}
        <Suspense fallback={null}>
          <HarnessModalsHost />
        </Suspense>
        <PermissionDialog />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        <ShortcutOverlay open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        {showWizard && wizardActive && !onboardingDone && (
          <Suspense fallback={null}>
            <FirstRunWizard onDone={() => {
              setWizardActive(false)
              setOnboardingDone(true)
            }} />
          </Suspense>
        )}
      </div>
    </ErrorBoundary>
  )
}
