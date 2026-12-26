const THEMES: Record<string, Record<string, string>> = {
  light: {
    '--bg-primary': '#F6F2E9',
    '--bg-secondary': '#EFEAE0',
    '--elevated-bg': '#FAF7F1',
    '--border': '#D8D0C3',
    '--text-primary': '#1F1C18',
    '--text-secondary': '#595047',
    '--text-muted': '#83786C',
    '--accent': '#8B572A',
    '--accent-hover': '#72451F',
    '--accent-fg': '#FAF7F1',
    '--link': '#8B572A',
    '--link-hover': '#6E431E',
    '--error': '#9E332B',
    '--success': '#3B6E4C',
    '--warning': '#A86A1E',
    '--code-bg': '#EAE4D8',
    '--code-fg': '#1F1C18',
    '--code-border': '#D2C8B8',
    '--code-head-bg': '#E3DBCD',
    '--code-muted': '#6A5F53',
    '--heading-font': 'Georgia, "Noto Serif SC", "Songti SC", serif',
    '--glass-bg': 'rgba(246,242,233,0.92)',
    '--glass-border': 'rgba(216,208,195,0.75)',
    '--content-bg-trans': 'rgba(246,242,233,0.92)',
    '--content-secondary-trans': 'rgba(239,234,224,0.88)',
    '--shadow-card': '0 1px 0 rgba(31,28,24,0.06)',
    '--badge-digest': '#6A5F53',
  },
  dark: {
    '--bg-primary': '#141311',
    '--bg-secondary': '#1B1916',
    '--elevated-bg': '#23201C',
    '--border': '#302C26',
    '--text-primary': '#EDE8DF',
    '--text-secondary': '#B1A89B',
    '--text-muted': '#7E7569',
    '--accent': '#C79A4B',
    '--accent-hover': '#B5893D',
    '--accent-fg': '#141311',
    '--link': '#D6AB5E',
    '--link-hover': '#E5C07B',
    '--error': '#CF5B4F',
    '--error-fg': '#141311',
    '--toggle-knob': '#EDE8DF',
    '--success': '#5FA374',
    '--warning': '#D49A3A',
    '--code-bg': '#0F0E0C',
    '--code-fg': '#EDE8DF',
    '--code-border': '#2A2621',
    '--code-head-bg': '#191714',
    '--code-muted': '#9A9082',
    '--heading-font': 'Georgia, "Noto Serif SC", "Songti SC", serif',
    '--glass-bg': 'rgba(27,25,22,0.92)',
    '--glass-border': 'rgba(48,44,38,0.75)',
    '--content-bg-trans': 'rgba(20,19,17,0.92)',
    '--content-secondary-trans': 'rgba(27,25,22,0.86)',
    '--shadow-card': '0 1px 0 rgba(0,0,0,0.45)',
    '--badge-digest': '#574F44',
  },
  blue: {
    '--bg-primary': '#F7F9FC',
    '--bg-secondary': '#EEF2F7',
    '--elevated-bg': '#FFFFFF',
    '--border': '#D5DFEC',
    '--text-primary': '#0F172A',
    '--text-secondary': '#475569',
    '--text-muted': '#8796AB',
    '--accent': '#2563EB',
    '--accent-hover': '#1D4ED8',
    '--accent-fg': '#FFFFFF',
    '--link': '#2563EB',
    '--link-hover': '#1D4ED8',
    '--error': '#DC2626',
    '--success': '#16A34A',
    '--warning': '#D97706',
    '--code-bg': '#EAF0F6',
    '--code-fg': '#0F172A',
    '--code-border': '#CED8E6',
    '--code-head-bg': '#E0E8F2',
    '--code-muted': '#52657D',
    '--heading-font': '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
    '--glass-bg': 'rgba(247,249,252,0.92)',
    '--glass-border': 'rgba(213,223,236,0.7)',
    '--content-bg-trans': 'rgba(247,249,252,0.92)',
    '--content-secondary-trans': 'rgba(238,242,247,0.85)',
    '--shadow-card': '0 1px 2px rgba(15,23,42,0.05)',
    '--badge-digest': '#475569',
  },
  retro: {
    '--bg-primary': '#F6F2EA',
    '--bg-secondary': '#ECE5D8',
    '--elevated-bg': '#FAF6EE',
    '--border': '#D8CEBE',
    '--text-primary': '#2C241D',
    '--text-secondary': '#6E5F51',
    '--text-muted': '#8F7E6D',
    '--accent': '#9A6B2F',
    '--accent-hover': '#825823',
    '--accent-fg': '#FFFFFF',
    '--link': '#9A6B2F',
    '--link-hover': '#825823',
    '--error': '#BC3F3F',
    '--success': '#4D8050',
    '--warning': '#C4882B',
    '--code-bg': '#EAE2D3',
    '--code-fg': '#2C241D',
    '--code-border': '#D2C5B1',
    '--code-head-bg': '#E2D8C7',
    '--code-muted': '#6E5F51',
    '--heading-font': 'Georgia, "Noto Serif SC", "Songti SC", serif',
    '--glass-bg': 'rgba(246,242,234,0.92)',
    '--glass-border': 'rgba(216,206,190,0.65)',
    '--content-bg-trans': 'rgba(246,242,234,0.92)',
    '--content-secondary-trans': 'rgba(236,229,216,0.82)',
    '--shadow-card': '0 1px 2px rgba(44,36,29,0.05)',
    '--badge-digest': '#6B5E52',
  },
  metalheart: {
    '--bg-primary': '#F5F7FA',
    '--bg-secondary': '#ECF0F5',
    '--elevated-bg': '#FFFFFF',
    '--border': '#CFD8E3',
    '--text-primary': '#0F172A',
    '--text-secondary': '#475569',
    '--text-muted': '#748499',
    '--accent': '#0284C7',
    '--accent-hover': '#0369A1',
    '--accent-fg': '#FFFFFF',
    '--link': '#0369A1',
    '--link-hover': '#075985',
    '--error': '#E11D48',
    '--success': '#059669',
    '--warning': '#D97706',
    '--code-bg': '#E9EEF4',
    '--code-fg': '#0F172A',
    '--code-border': '#C8D3E0',
    '--code-head-bg': '#DFE6EF',
    '--code-muted': '#516278',
    '--heading-font': '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
    '--glass-bg': 'rgba(245, 247, 250, 0.92)',
    '--glass-border': 'rgba(207, 216, 227, 0.75)',
    '--content-bg-trans': 'rgba(245, 247, 250, 0.92)',
    '--content-secondary-trans': 'rgba(236, 240, 245, 0.86)',
    '--shadow-card': '0 1px 2px rgba(15, 23, 42, 0.05)',
    '--badge-digest': '#475569',
  },
  postdigital: {
    '--bg-primary': '#F2F3EE',
    '--bg-secondary': '#E8EAE2',
    '--elevated-bg': '#FAFAF7',
    '--border': '#BFC5BC',
    '--text-primary': '#171B19',
    '--text-secondary': '#4A524E',
    '--text-muted': '#6D7570',
    '--accent': '#B83A24',
    '--accent-hover': '#962D1B',
    '--accent-fg': '#FAFAF7',
    '--link': '#B83A24',
    '--link-hover': '#962D1B',
    '--error': '#B83A24',
    '--success': '#1D5E43',
    '--warning': '#9B640E',
    '--code-bg': '#E3E5DC',
    '--code-fg': '#171B19',
    '--code-border': '#BFC5BC',
    '--code-head-bg': '#DADCD2',
    '--code-muted': '#4A524E',
    '--heading-font': '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
    '--glass-bg': '#F2F3EE',
    '--glass-border': '#171B19',
    '--content-bg-trans': 'rgba(242, 243, 238, 0.94)',
    '--content-secondary-trans': 'rgba(232, 234, 226, 0.92)',
    '--shadow-card': '2px 2px 0px #171B19',
    '--badge-digest': '#3A423E',
  },
  auto: {
    '--bg-primary': '#AUTO',
    '--bg-secondary': '#AUTO',
    '--elevated-bg': '#AUTO',
    '--border': '#AUTO',
    '--text-primary': '#AUTO',
    '--text-secondary': '#AUTO',
    '--text-muted': '#AUTO',
    '--accent': '#AUTO',
    '--accent-hover': '#AUTO',
    '--accent-fg': '#AUTO',
    '--link': '#AUTO',
    '--link-hover': '#AUTO',
    '--error': '#AUTO',
    '--success': '#AUTO',
    '--warning': '#AUTO',
    '--code-bg': '#AUTO',
    '--code-fg': '#AUTO',
    '--code-border': '#AUTO',
    '--code-head-bg': '#AUTO',
    '--code-muted': '#AUTO',
    '--heading-font': 'Georgia, "Noto Serif SC", "Songti SC", serif',
    '--glass-bg': 'rgba(246,242,233,0.9)',
    '--glass-border': 'rgba(216,208,195,0.7)',
    '--content-bg-trans': 'rgba(246,242,233,0.9)',
    '--content-secondary-trans': 'rgba(239,234,224,0.85)',
    '--shadow-card': '0 1px 0 rgba(31,28,24,0.06)',
    '--badge-digest': '#AUTO',
  },
}

// Auto-theme listener: stored at module level so applyTheme can tear it
// down when switching away from 'auto'. setCleanup is a setter provided
// by the caller (store) to register the cleanup fn for later disposal.
let _autoCleanup: (() => void) | null = null
let _appliedThemeKeys: string[] = []
let _themeTransitionRaf1: number | null = null
let _themeTransitionRaf2: number | null = null

function beginThemeTransitionSuppression(root: HTMLElement) {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return false
  if (_themeTransitionRaf1 !== null) {
    window.cancelAnimationFrame(_themeTransitionRaf1)
    _themeTransitionRaf1 = null
  }
  if (_themeTransitionRaf2 !== null) {
    window.cancelAnimationFrame(_themeTransitionRaf2)
    _themeTransitionRaf2 = null
  }
  root.classList.add('theme-switching')
  return true
}

function finishThemeTransitionSuppression(root: HTMLElement) {
  // Force a style flush so new CSS vars commit while transitions are disabled.
  void window.getComputedStyle(root).getPropertyValue('--bg-primary')
  _themeTransitionRaf1 = window.requestAnimationFrame(() => {
    _themeTransitionRaf1 = null
    _themeTransitionRaf2 = window.requestAnimationFrame(() => {
      _themeTransitionRaf2 = null
      root.classList.remove('theme-switching')
    })
  })
}

function resolveAutoTheme(): string {
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

/** Apply a named theme and register any listener cleanup it requires. */
export function applyTheme(theme: string, hasBackground = false, setCleanup?: (fn: (() => void) | null) => void) {
  if (_autoCleanup) { _autoCleanup(); _autoCleanup = null }

  let resolved = theme
  if (resolved === 'glass') resolved = 'dark'
  if (theme === 'auto' || theme === 'system') {
    resolved = resolveAutoTheme()
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      const handler = () => applyTheme(theme, hasBackground, setCleanup)
      mq.addEventListener('change', handler)
      _autoCleanup = () => mq.removeEventListener('change', handler)
      if (setCleanup) setCleanup(() => { _autoCleanup?.(); _autoCleanup = null })
    }
  }

  const vars = THEMES[resolved] || THEMES.light
  const root = document.documentElement
  const prevTheme = root.getAttribute('data-theme')
  const suppressing = prevTheme !== resolved && beginThemeTransitionSuppression(root)
  root.setAttribute('data-theme', resolved)
  for (const prevKey of _appliedThemeKeys) {
    if (!(prevKey in vars)) root.style.removeProperty(prevKey)
  }
  const nextKeys = Object.keys(vars)
  for (const k of nextKeys) root.style.setProperty(k, vars[k])
  _appliedThemeKeys = nextKeys
  // When a custom background image is active, make content surfaces translucent
  // so the image shows through; otherwise use the solid surface color.
  const solid = vars['--bg-primary']
  root.style.setProperty('--content-bg', hasBackground
    ? (vars['--content-bg-trans'] || 'rgba(255,255,255,0.78)')
    : solid)
  root.style.setProperty('--content-secondary', hasBackground
    ? (vars['--content-secondary-trans'] || 'rgba(255,255,255,0.55)')
    : (vars['--bg-secondary'] || solid))
  if (suppressing) finishThemeTransitionSuppression(root)

  // Sync native Window Controls Overlay buttons color with theme
  if (typeof window !== 'undefined' && window.electronAPI?.system?.setTitleBarOverlay) {
    const isDark = resolved === 'dark'
    window.electronAPI.system.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: isDark ? '#E8E8F0' : '#374151',
      height: 48,
    }).catch(() => {})
  }
}

export function getThemes() {
  return Object.keys(THEMES)
}
