import type { StateCreator } from "zustand"
import type { AppState, InspectorTab } from "./types"
import { mergeTask, newTask } from "./types"
import log from "@/utils/logger"

const SIDEBAR_OPEN_KEY = "aether:sidebar_open"
const SIDEBAR_WIDTH_KEY = "aether:sidebar_width"
const INSPECTOR_OPEN_KEY = "aether:inspector_open"
const INSPECTOR_TAB_KEY = "aether:inspector_tab"
const INSPECTOR_WIDTH_KEY = "aether:inspector_width"

function readBool(key: string, fallback: boolean): boolean {
  try {
    if (typeof localStorage === "undefined") return fallback
    const v = localStorage.getItem(key)
    if (v === "1" || v === "true") return true
    if (v === "0" || v === "false") return false
    return fallback
  } catch {
    return fallback
  }
}

function readClampedNumber(key: string, min: number, max: number, fallback: number): number {
  try {
    if (typeof localStorage === "undefined") return fallback
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const n = Number(raw)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, Math.round(n)))
  } catch {
    return fallback
  }
}

function readInspectorTab(fallback: InspectorTab = "files"): InspectorTab {
  try {
    if (typeof localStorage === "undefined") return fallback
    const v = localStorage.getItem(INSPECTOR_TAB_KEY)
    if (v === "files" || v === "changes" || v === "timeline") return v
    return fallback
  } catch {
    return fallback
  }
}

function writeKey(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value)
    }
  } catch {}
}

export function clampSidebarWidth(w: number): number {
  return Math.min(420, Math.max(200, Math.round(Number.isFinite(w) ? w : 250)))
}

export function clampInspectorWidth(w: number): number {
  return Math.min(540, Math.max(260, Math.round(Number.isFinite(w) ? w : 340)))
}

export const createUiSlice: StateCreator<AppState, [], [], Partial<AppState>> = (set, get) => ({
  currentView: "chat",
  sidebarOpen: readBool(SIDEBAR_OPEN_KEY, true),
  sidebarWidth: readClampedNumber(SIDEBAR_WIDTH_KEY, 200, 420, 250),
  inspectorOpen: readBool(INSPECTOR_OPEN_KEY, false),
  inspectorTab: readInspectorTab("files"),
  inspectorWidth: readClampedNumber(INSPECTOR_WIDTH_KEY, 260, 540, 340),
  completionToasts: [],
  activeHints: [],
  seenHints: [],
  tasks: [],
  tasksOpen: false,
  checkpointsOpen: false,
  btwOpen: false,
  handoffOpen: false,
  handoffInitialGoal: "",
  scores: [],
  toasts: [],

  setCurrentView: (view) => set({ currentView: view }),

  toggleSidebar: () => set((s) => {
    const next = !s.sidebarOpen
    writeKey(SIDEBAR_OPEN_KEY, next ? "1" : "0")
    return { sidebarOpen: next }
  }),

  setSidebarWidth: (w: number) => {
    const clamped = clampSidebarWidth(w)
    writeKey(SIDEBAR_WIDTH_KEY, String(clamped))
    set({ sidebarWidth: clamped })
  },

  setInspectorOpen: (v: boolean) => {
    writeKey(INSPECTOR_OPEN_KEY, v ? "1" : "0")
    set({ inspectorOpen: v })
  },

  toggleInspector: () => set((s) => {
    const next = !s.inspectorOpen
    writeKey(INSPECTOR_OPEN_KEY, next ? "1" : "0")
    return { inspectorOpen: next }
  }),

  setInspectorTab: (tab: InspectorTab) => {
    writeKey(INSPECTOR_TAB_KEY, tab)
    set({ inspectorTab: tab })
  },

  setInspectorWidth: (w: number) => {
    const clamped = clampInspectorWidth(w)
    writeKey(INSPECTOR_WIDTH_KEY, String(clamped))
    set({ inspectorWidth: clamped })
  },

  openInspector: (tab: InspectorTab) => {
    writeKey(INSPECTOR_OPEN_KEY, "1")
    writeKey(INSPECTOR_TAB_KEY, tab)
    set({ inspectorOpen: true, inspectorTab: tab })
  },

  dismissToast: (id: number) => set((s) => ({
    completionToasts: s.completionToasts.filter((t) => t.id !== id),
    toasts: s.toasts.filter((t) => t.id !== id),
  })),
  triggerToast: (message: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    const id = Date.now() + Math.random()
    set((s) => ({ toasts: [...s.toasts, { id, message, type }] }))
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 3000)
  },

  pinSession: async (id: number, pinned: number = 1) => {
    try { await window.electronAPI.session.pin(id, pinned) } catch {}
    await get().loadSessions()
  },

  notifyComplete: (sessionId: number, sessionTitle: string) => {
    const id = Date.now() + Math.random()
    set((s) => ({ completionToasts: [...s.completionToasts, { id, sessionId, sessionTitle }] }))
    setTimeout(() => set((s) => ({ completionToasts: s.completionToasts.filter((t) => t.id !== id) })), 4000)

    try {
      const isBackgrounded = typeof document !== 'undefined' && (document.hidden || !document.hasFocus())
      if (isBackgrounded && window.electronAPI?.system?.notify) {
        window.electronAPI.system.notify({
          title: 'Aether 任务完成',
          body: sessionTitle ? `会话「${sessionTitle}」已完成执行` : '后台任务已执行完毕',
          sessionId,
        }).catch(() => {})
      }
    } catch {}
  },

  dismissHint: (flag: string) => {
    const seen = [...new Set([...get().seenHints, flag])]
    set((s) => ({ activeHints: s.activeHints.filter((h) => h.flag !== flag), seenHints: seen }))
    try { window.electronAPI.settings.set("seen_hints", JSON.stringify(seen)) } catch (e) { log.warn("dismissHint persist failed:", e) }
  },

  triggerHint: (flag, text) => {
    const { seenHints, activeHints } = get()
    if (seenHints.includes(flag) || activeHints.some((h) => h.flag === flag)) return
    set((s) => ({ activeHints: [...s.activeHints, { flag, text }] }))
  },

  upsertTask: (patch) => {
    set((s) => {
      const idx = s.tasks.findIndex((x) => x.id === patch.id)
      if (idx < 0) return { tasks: [...s.tasks, newTask(patch)] }
      const next = [...s.tasks]
      next[idx] = mergeTask(next[idx], patch)
      return { tasks: next }
    })
  },

  removeTask: (id) => set((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) })),

  setTasksOpen: (v) => set({ tasksOpen: v }),
  setCheckpointsOpen: (v) => set({ checkpointsOpen: v }),
  setBtwOpen: (v) => set({ btwOpen: v }),
  toggleBtw: () => set((s) => ({ btwOpen: !s.btwOpen })),
  setHandoffOpen: (v, initialGoal = "") => set({ handoffOpen: v, handoffInitialGoal: v ? initialGoal : "" }),

  loadScores: async () => {
    const scores = await window.electronAPI.arena.scores()
    set({ scores })
  },
})
