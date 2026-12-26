import type React from 'react'
import { useEffect } from 'react'
import type { LightboxImage } from '@/components/chat/ImageLightboxModal'
import { useStore } from '@/store'

/**
 * Collect all zoomable images rendered inside markdown containers (`.mc img`)
 * within `root`, returning the list and the index matching `clickedImg`.
 */
export function collectMarkdownImages(
  root: HTMLElement | null,
  clickedImg: HTMLImageElement,
  prefixImages: LightboxImage[] = []
): { images: LightboxImage[]; index: number } {
  const images: LightboxImage[] = [...prefixImages]
  let matchIndex = -1

  if (root) {
    const imgs = root.querySelectorAll('.mc img')
    imgs.forEach((node) => {
      const img = node as HTMLImageElement
      const src = img.currentSrc || img.getAttribute('src') || ''
      if (!src) return
      const idx = images.length
      images.push({
        name: img.alt || img.dataset.localPath?.split(/[\\/]/).pop() || undefined,
        preview: src,
      })
      if (img === clickedImg) {
        matchIndex = idx
      }
    })
  }

  if (matchIndex === -1) {
    const fallbackSrc = clickedImg.currentSrc || clickedImg.getAttribute('src') || ''
    if (fallbackSrc) {
      matchIndex = images.length
      images.push({
        name: clickedImg.alt || clickedImg.dataset.localPath?.split(/[\\/]/).pop() || undefined,
        preview: fallbackSrc,
      })
    }
  }

  return { images, index: Math.max(0, matchIndex) }
}

const JUMPABLE_PATH_RE = /^(?:[a-zA-Z]:[\\/][^\s"'<>|*?]+|~[\\/][^\s"'<>|*?]+|(?:[a-zA-Z0-9._-]+\/)+[a-zA-Z0-9._-]+\.[a-zA-Z0-9]{1,10})(?::\d+(?::\d+)?)?$/

/**
 * Extract a clean local/relative file path from an inline code token or file:// link,
 * stripping optional `:line(:col)` suffixes. Returns null for URLs or non-path tokens.
 */
export function extractJumpableFilePath(raw: string): string | null {
  const trimmed = (raw || '').trim()
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null
  if (/^file:\/\/\//i.test(trimmed)) {
    try {
      return decodeURIComponent(trimmed.replace(/^file:\/\/\/?/i, '')).replace(/[?#].*$/, '')
    } catch {
      return trimmed.replace(/^file:\/\/\/?/i, '').replace(/[?#].*$/, '')
    }
  }
  if (!JUMPABLE_PATH_RE.test(trimmed)) return null
  return trimmed.replace(/:\d+(?::\d+)?$/, '')
}

function parentDirForJump(filePath: string): string | null {
  const clean = filePath.replace(/[\\/]+$/, '')
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (idx <= 0) return null
  const parent = clean.slice(0, idx)
  return /^[a-zA-Z]:$/.test(parent) ? parent + '\\' : parent
}

// Local image bytes are expensive to fetch (IPC + fs + base64) and streaming
// replaces the nodes every frame, so cache successes and share in-flight reads.
const _localImageCache = new Map<string, { url: string; at: number }>()
const _localImagePending = new Map<string, Promise<string | null>>()
const LOCAL_IMAGE_CACHE_MAX = 200
// Short TTL: streaming replaces nodes every frame (want reuse), but a replaced
// file or a later chat must eventually see the new bytes.
const LOCAL_IMAGE_CACHE_TTL_MS = 15000

function getLocalImageDataUrl(localPath: string): Promise<string | null> {
  const cached = _localImageCache.get(localPath)
  if (cached && Date.now() - cached.at < LOCAL_IMAGE_CACHE_TTL_MS) return Promise.resolve(cached.url)
  if (cached) _localImageCache.delete(localPath)
  const pending = _localImagePending.get(localPath)
  if (pending) return pending
  const req = (async () => {
    try {
      const res = await window.electronAPI?.system?.readLocalImage?.(localPath)
      if (res?.ok && res.dataUrl) {
        if (_localImageCache.size >= LOCAL_IMAGE_CACHE_MAX) {
          const first = _localImageCache.keys().next().value
          if (first !== undefined) _localImageCache.delete(first)
        }
        _localImageCache.set(localPath, { url: res.dataUrl, at: Date.now() })
        return res.dataUrl
      }
    } catch {
      // Missing file or unauthorized path — leave unresolved until next mount.
    }
    return null
  })().finally(() => { _localImagePending.delete(localPath) })
  _localImagePending.set(localPath, req)
  return req
}

/**
 * Keyboard equivalent of the image click path: Enter/Space on a focused
 * zoomable image opens the same lightbox.
 */
export function handleMarkdownContainerKeyDown(
  e: React.KeyboardEvent,
  root: HTMLElement | null,
  onOpenImages: (images: LightboxImage[], index: number) => void,
  prefixImages: LightboxImage[] = []
): boolean {
  if (e.key !== 'Enter' && e.key !== ' ') return false
  const target = e.target as HTMLElement | null
  const img = target ? (target.closest('.mc img') as HTMLImageElement | null) : null
  if (!img) return false
  e.preventDefault()
  e.stopPropagation()
  const { images, index } = collectMarkdownImages(root, img, prefixImages)
  if (images.length > 0) onOpenImages(images, index)
  return true
}

export type CodePreviewKind = 'html' | 'svg' | 'mermaid' | 'csv' | 'markdown'

export interface CodePreviewPayload {
  kind: CodePreviewKind
  title: string
  content: string
  language: string
}

const PREVIEWABLE_LANG_MAP: Record<string, CodePreviewKind> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  mermaid: 'mermaid',
  mmd: 'mermaid',
  csv: 'csv',
  markdown: 'markdown',
  md: 'markdown',
  mdx: 'markdown',
}

const PREVIEW_KIND_LABEL: Record<CodePreviewKind, string> = {
  html: 'HTML',
  svg: 'SVG',
  mermaid: 'Mermaid',
  csv: 'CSV',
  markdown: 'Markdown',
}

/** Map a fenced code block language token to a rich artifact preview kind. */
export function resolveCodePreviewKind(lang?: string | null): CodePreviewKind | null {
  if (!lang || typeof lang !== 'string') return null
  return PREVIEWABLE_LANG_MAP[lang.trim().toLowerCase()] ?? null
}

function detectCodeBlockLanguage(pre: HTMLElement): string {
  const codeEl = pre.querySelector('code')
  const cls = codeEl?.className || ''
  const match = /\blanguage-([a-z0-9_-]+)\b/i.exec(cls)
  if (match && match[1]) return match[1].toLowerCase()
  const langLabel = pre.querySelector('.code-lang')?.textContent?.trim().toLowerCase() || ''
  return langLabel
}

function derivePreviewTitle(kind: CodePreviewKind, content: string): string {
  if (kind === 'html') {
    const titleMatch = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(content)
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim()
  } else if (kind === 'markdown') {
    const headingMatch = /^\s*#{1,3}\s+(.{1,80})$/m.exec(content)
    if (headingMatch?.[1]?.trim()) return headingMatch[1].trim()
  } else if (kind === 'mermaid') {
    const firstLine = content.trim().split(/\r?\n/)[0]?.trim() || ''
    const diagramMatch = /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|timeline)\b/i.exec(firstLine)
    if (diagramMatch?.[1]) return `Mermaid (${diagramMatch[1]})`
  }
  return `${PREVIEW_KIND_LABEL[kind]} Preview`
}

/**
 * Extract a PreviewTarget-compatible payload from a clicked `[data-preview-code]` button.
 */
export function extractCodeBlockPreviewPayload(
  triggerEl: HTMLElement,
  pre: HTMLElement | null
): CodePreviewPayload | null {
  const attrKind = resolveCodePreviewKind(triggerEl.getAttribute('data-preview-kind'))
  const detectedLang = (triggerEl.getAttribute('data-preview-lang') || (pre ? detectCodeBlockLanguage(pre) : '')).toLowerCase()
  const kind = attrKind || resolveCodePreviewKind(detectedLang)
  if (!kind) return null

  const copyBtn = pre?.querySelector('.code-copy:not([data-preview-code])') as HTMLElement | null
  const content =
    copyBtn?.getAttribute('data-code') ??
    triggerEl.getAttribute('data-code') ??
    pre?.querySelector('code')?.textContent ??
    ''
  if (!content.trim()) return null

  const language = detectedLang || kind
  return {
    kind,
    title: derivePreviewTitle(kind, content),
    content,
    language,
  }
}

/**
 * Inject a subtle "Preview" button into `.code-head` for previewable code blocks
 * (`html`, `svg`, `mermaid`, `csv`, `markdown`) without mutating `markdown.ts`.
 */
export function injectCodePreviewButtons(root: HTMLElement | null): number {
  if (!root || typeof document === 'undefined') return 0
  const blocks = root.querySelectorAll<HTMLElement>('pre.code-block')
  let injected = 0
  for (const pre of Array.from(blocks)) {
    const head = pre.querySelector<HTMLElement>('.code-head')
    if (!head || head.querySelector('[data-preview-code]')) continue
    const lang = detectCodeBlockLanguage(pre)
    const kind = resolveCodePreviewKind(lang)
    if (!kind) continue

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'code-copy code-preview'
    btn.setAttribute('data-preview-code', '1')
    btn.setAttribute('data-preview-kind', kind)
    btn.setAttribute('data-preview-lang', lang || kind)
    btn.setAttribute('aria-label', `Preview ${PREVIEW_KIND_LABEL[kind]}`)
    btn.title = `Preview ${PREVIEW_KIND_LABEL[kind]}`
    btn.textContent = 'Preview'

    const hasFold = Boolean(head.querySelector('.code-fold'))
    const copyBtn = head.querySelector<HTMLElement>('.code-copy:not([data-preview-code])')
    if (!hasFold) {
      btn.style.marginLeft = 'auto'
    }
    if (copyBtn) {
      btn.style.marginRight = '6px'
      head.insertBefore(btn, copyBtn)
    } else {
      head.appendChild(btn)
    }
    injected++
  }
  return injected
}

const copyResetTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

/**
 * Unified click delegation for rendered markdown containers (`.mc`):
 * handles `.code-fold`, `[data-preview-code]`, `.code-copy`, `.mc img` lightbox opening, and file-path jumps.
 */
export function handleMarkdownContainerClick(
  e: React.MouseEvent,
  root: HTMLElement | null,
  onOpenImages: (images: LightboxImage[], index: number) => void,
  prefixImages: LightboxImage[] = []
): boolean {
  const targetEl = e.target as HTMLElement | null
  if (!targetEl) return false

  const fold = targetEl.closest('.code-fold') as HTMLElement | null
  if (fold) {
    e.stopPropagation()
    const pre = fold.closest('pre.code-block')
    if (pre) {
      const collapsed = pre.classList.toggle('collapsed')
      const n = fold.getAttribute('data-lines') || ''
      fold.textContent = collapsed ? '▸' : '▾'
      fold.setAttribute('data-folded', collapsed ? '1' : '0')
      if (collapsed) fold.setAttribute('title', `${n} lines — click to expand`)
    }
    return true
  }

  const previewBtn = targetEl.closest('[data-preview-code]') as HTMLElement | null
  if (previewBtn) {
    e.stopPropagation()
    const pre = previewBtn.closest('pre.code-block') as HTMLElement | null
    const payload = extractCodeBlockPreviewPayload(previewBtn, pre)
    if (payload && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('aether:preview-artifact', { detail: payload }))
    }
    return true
  }

  const copyBtn = targetEl.closest('.code-copy') as HTMLElement | null
  if (copyBtn) {
    e.stopPropagation()
    const raw = copyBtn.getAttribute('data-code') || ''
    // getAttribute() already resolves HTML entities — decoding again here
    // would corrupt code that literally contains e.g. "&amp;" (double-escape).
    navigator.clipboard?.writeText(raw)
    if (copyBtn.dataset.prevLabel === undefined) {
      copyBtn.dataset.prevLabel = copyBtn.textContent ?? ''
    }
    const prev = copyBtn.dataset.prevLabel
    copyBtn.textContent = 'Copied!'
    copyBtn.classList.add('copied')
    const pre = copyBtn.closest('pre.code-block') as HTMLElement | null
    if (pre) {
      pre.classList.remove('mc-copy-sweep')
      void pre.offsetWidth
      pre.classList.add('mc-copy-sweep')
    }
    const existingTimer = copyResetTimers.get(copyBtn)
    if (existingTimer) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      copyResetTimers.delete(copyBtn)
      copyBtn.textContent = prev
      delete copyBtn.dataset.prevLabel
      copyBtn.classList.remove('copied')
      pre?.classList.remove('mc-copy-sweep')
    }, 1200)
    copyResetTimers.set(copyBtn, timer)
    return true
  }

  const img = targetEl.closest('.mc img') as HTMLImageElement | null
  if (img) {
    e.stopPropagation()
    const { images, index } = collectMarkdownImages(root, img, prefixImages)
    if (images.length > 0) {
      onOpenImages(images, index)
    }
    return true
  }

  const link = targetEl.closest('.mc a') as HTMLAnchorElement | null
  if (link) {
    const href = link.getAttribute('href') || ''
    if (/^file:\/\//i.test(href)) {
      const localPath = extractJumpableFilePath(href)
      if (localPath) {
        e.preventDefault()
        e.stopPropagation()
        window.electronAPI?.system?.openPath?.(localPath, { sessionId: useStore.getState().currentSessionId })
        return true
      }
    }
  }

  const inlineCode = targetEl.closest('.mc code') as HTMLElement | null
  if (inlineCode && !inlineCode.closest('pre')) {
    const filePath = extractJumpableFilePath(inlineCode.textContent || '')
    if (filePath) {
      e.stopPropagation()
      const parent = parentDirForJump(filePath)
      if (parent && (/^[a-zA-Z]:[\\/]/.test(parent) || parent.startsWith('/'))) {
        window.dispatchEvent(new CustomEvent('aether:browse-dir', { detail: parent }))
      }
      window.electronAPI?.system?.openPath?.(filePath, { sessionId: useStore.getState().currentSessionId })
      return true
    }
  }

  return false
}

/**
 * Standalone hook to inject "Preview" buttons onto previewable fenced code blocks.
 * Also called automatically by `useLocalImageFallback` so all `.mc` containers benefit.
 */
export function useCodeBlockPreview(containerRef: React.RefObject<HTMLElement | null>, depsKey: unknown) {
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    injectCodePreviewButtons(el)
    const observer = new MutationObserver(() => { injectCodePreviewButtons(el) })
    observer.observe(el, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [containerRef, depsKey])
}

/**
 * Hydrate local images through IPC and wire preview triggers on previewable
 * fenced code blocks. `markdown.ts` renders local files with a transparent
 * placeholder `src` because DOMPurify strips `file:` URLs; the real bytes
 * arrive from `system.readLocalImage` and are swapped in here.
 */
export function useLocalImageFallback(containerRef: React.RefObject<HTMLElement | null>, depsKey: unknown) {
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const hydrate = async () => {
      injectCodePreviewButtons(el)
      const imgs = el.querySelectorAll<HTMLImageElement>('img[data-local-path]:not([data-local-resolved])')
      for (const img of Array.from(imgs)) {
        const localPath = img.dataset.localPath
        if (!localPath || !img.isConnected) continue
        img.dataset.localResolved = '1'
        const dataUrl = await getLocalImageDataUrl(localPath)
        if (dataUrl && img.isConnected) img.src = dataUrl
      }
    }

    const onImgError = async (evt: Event) => {
      const target = evt.target
      if (!(target instanceof HTMLImageElement)) return
      const localPath = target.dataset.localPath
      if (!localPath || target.dataset.localResolved) return
      target.dataset.localResolved = '1'
      const dataUrl = await getLocalImageDataUrl(localPath)
      if (dataUrl && target.isConnected) target.src = dataUrl
    }

    hydrate()
    // Streaming inserts markdown via direct DOM writes, so the mount-time scan
    // misses later images and code blocks. Watch for new nodes and hydrate them.
    const observer = new MutationObserver(() => { void hydrate() })
    observer.observe(el, { childList: true, subtree: true })
    el.addEventListener('error', onImgError, true)
    return () => {
      observer.disconnect()
      el.removeEventListener('error', onImgError, true)
    }
  }, [containerRef, depsKey])
}
