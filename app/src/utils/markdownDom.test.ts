import { describe, it, expect } from 'vitest'
import { extractJumpableFilePath } from './markdownDom'

describe('extractJumpableFilePath', () => {
  it('extracts Windows, POSIX, and repo-relative file paths while stripping :line(:col)', () => {
    expect(extractJumpableFilePath('d:\\Aether\\app\\src\\App.tsx:42')).toBe('d:\\Aether\\app\\src\\App.tsx')
    expect(extractJumpableFilePath('app/src/components/chat/ChatInput.tsx:120:5')).toBe('app/src/components/chat/ChatInput.tsx')
    expect(extractJumpableFilePath('file:///D:/Aether/README.md#L10')).toBe('D:/Aether/README.md')
  })

  it('rejects HTTP URLs and plain prose/command tokens', () => {
    expect(extractJumpableFilePath('https://example.com/a/b.ts')).toBeNull()
    expect(extractJumpableFilePath('npm run check')).toBeNull()
    expect(extractJumpableFilePath('SidebarSessionRow')).toBeNull()
  })
})
