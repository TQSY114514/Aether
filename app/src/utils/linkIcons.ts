// Built-in 13x13 inline SVG site icons for Markdown external links.
// Zero network requests, CSP-safe, offline-safe (never leaks URLs to favicon APIs).

const ICON_SVG_OPEN =
  '<svg class="mc-link-icon" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">'

const SITE_ICONS: Array<{ match: (host: string) => boolean; body: string }> = [
  {
    match: (h) => h === 'github.com' || h.endsWith('.github.com') || h === 'github.io' || h.endsWith('.github.io'),
    body: '<path fill="currentColor" d="M8 .2a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.36c-2.22.48-2.69-1.07-2.69-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.81.06 1.23.83 1.23.83.72 1.23 1.88.87 2.34.67.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 .2z"/>',
  },
  {
    match: (h) => h === 'gitlab.com' || h.endsWith('.gitlab.com'),
    body: '<path fill="currentColor" d="M8 14.3 10.6 6.2H5.4L8 14.3zm-2.6-8.1L2.2 6.2l5.8 8.1L5.4 6.2zm5.2 0-2.6 8.1 5.8-8.1H10.6zM2.2 6.2 1.1 9.5a.7.7 0 0 0 .25.78L8 14.3 2.2 6.2zm11.6 0-5.8 8.1 6.65-4.02a.7.7 0 0 0 .25-.78L13.8 6.2zM5.4 6.2 3.7 1.1a.35.35 0 0 0-.66 0L2.2 6.2h3.2zm5.2 0h3.2l-.84-5.1a.35.35 0 0 0-.66 0L10.6 6.2z"/>',
  },
  {
    match: (h) => h === 'anthropic.com' || h.endsWith('.anthropic.com') || h === 'claude.ai' || h.endsWith('.claude.ai'),
    body: '<path fill="var(--accent)" d="M8 1.2l.95 4.02 3.55-2.1-2.1 3.55L14.42 8l-4.02.95 2.1 3.55-3.55-2.1L8 14.42l-.95-4.02-3.55 2.1 2.1-3.55L1.58 8l4.02-.95-2.1-3.55 3.55 2.1z"/>',
  },
  {
    match: (h) => h === 'openai.com' || h.endsWith('.openai.com') || h === 'chatgpt.com' || h.endsWith('.chatgpt.com'),
    body: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><path fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="M8 3.2v9.6M3.8 5.6l8.4 4.8M12.2 5.6l-8.4 4.8"/>',
  },
  {
    match: (h) => h === 'huggingface.co' || h.endsWith('.huggingface.co'),
    body: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="5.8" cy="6.6" r="1" fill="currentColor"/><circle cx="10.2" cy="6.6" r="1" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" d="M5.2 9.6c.75 1.15 1.7 1.7 2.8 1.7s2.05-.55 2.8-1.7"/>',
  },
  {
    match: (h) => h === 'npmjs.com' || h.endsWith('.npmjs.com'),
    body: '<path fill="currentColor" d="M1.5 5.2h13v5.4H8v1.2H5.2v-1.2H1.5V5.2zm1.3 1.3v2.8h1.4V7.8h.7v1.5h.7V6.5H2.8zm3.6 0v4.1h1.4V9.3h1.4V6.5H6.4zm1.4 1.3h.7v.7h-.7v-.7zm2.2-1.3v2.8h1.4V7.8h.7v1.5h.7V7.8h.7v1.5h.7V6.5H10z"/>',
  },
  {
    match: (h) => h === 'x.com' || h.endsWith('.x.com') || h === 'twitter.com' || h.endsWith('.twitter.com'),
    body: '<path fill="currentColor" d="M9.6 6.8 14.3 1.5h-1.1L9.1 6.1 5.9 1.5H2.1l4.9 7.1-4.9 5.9h1.1l4.3-5 3.4 5h3.8L9.6 6.8zm-1.5 1.8-.5-.7L3.6 2.4h1.7l3.2 4.6.5.7 4.1 5.9h-1.7L8.1 8.6z"/>',
  },
  {
    match: (h) => h === 'bilibili.com' || h.endsWith('.bilibili.com') || h === 'b23.tv' || h.endsWith('.b23.tv'),
    body: '<path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" d="M5.2 2.2 7.1 4.1M10.8 2.2 8.9 4.1"/><rect x="2" y="4.2" width="12" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M5.6 8v1.5M10.4 8v1.5"/>',
  },
  {
    match: (h) => h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtu.be',
    body: '<rect x="1.5" y="3.2" width="13" height="9.6" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path fill="currentColor" d="M6.6 5.9 10.6 8l-4 2.1V5.9z"/>',
  },
  {
    match: (h) => h === 'docs.google.com' || h === 'drive.google.com' || h === 'sheets.google.com' || h === 'slides.google.com',
    body: '<path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" d="M4 2h5.5L13 5.5V14H4V2z"/><path fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="M6 8.2h5M6 10.8h4"/>',
  },
  {
    match: (h) => h === 'developer.mozilla.org',
    body: '<path fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" d="M2.2 12.5 5 3.5l2 6 2-6 1.8 9M12.2 5.2l1.6 7.3"/>',
  },
]

const FALLBACK_GLOBE_BODY =
  '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.25"/><path fill="none" stroke="currentColor" stroke-width="1.15" d="M2.3 8h11.4M8 2a8.4 8.4 0 0 1 2.4 6A8.4 8.4 0 0 1 8 14a8.4 8.4 0 0 1-2.4-6A8.4 8.4 0 0 1 8 2z"/>'

export function renderLinkIconHtml(rawUrl: string): string {
  let host = ''
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    host = parsed.hostname.toLowerCase()
  } catch {
    return ''
  }
  const hit = SITE_ICONS.find((entry) => entry.match(host))
  return `${ICON_SVG_OPEN}${hit ? hit.body : FALLBACK_GLOBE_BODY}</svg>`
}
