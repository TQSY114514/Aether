import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const { listExternalSessions, readExternalSession } = require('../electron/externalSessions')

describe('externalSessions read-only discovery & containment', () => {
  it('discovers Claude Code and Codex JSONL sessions and reads bounded tail messages', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ext-home-'))
    try {
      const claudeDir = path.join(home, '.claude', 'projects', 'proj-a')
      const codexDir = path.join(home, '.codex', 'sessions', '2026', '12')
      fs.mkdirSync(claudeDir, { recursive: true })
      fs.mkdirSync(codexDir, { recursive: true })

      const claudeFile = path.join(claudeDir, 'abc.jsonl')
      fs.writeFileSync(
        claudeFile,
        [
          JSON.stringify({ type: 'user', cwd: '/repo/a', timestamp: '2026-12-30T10:00:00Z', message: { role: 'user', content: 'Fix auth token refresh bug' } }),
          JSON.stringify({ type: 'assistant', timestamp: '2026-12-30T10:01:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'I updated the refresh handler.' }] } }),
        ].join('\n'),
        'utf8'
      )

      const codexFile = path.join(codexDir, 'rollout-1.jsonl')
      fs.writeFileSync(
        codexFile,
        [
          JSON.stringify({ type: 'session_meta', payload: { cwd: '/repo/b', timestamp: '2026-12-31T08:00:00Z' } }),
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:01:00Z', payload: { role: 'user', content: [{ type: 'input_text', text: 'Add benchmark script' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:02:00Z', payload: { role: 'assistant', content: [{ type: 'output_text', text: 'Done — added scripts/bench.js.' }] } }),
        ].join('\n'),
        'utf8'
      )

      const list = listExternalSessions({ homeDir: home, limit: 10 })
      expect(list).toHaveLength(2)
      expect(list.some((s: any) => s.source === 'claude-code' && s.title === 'Fix auth token refresh bug' && s.cwd === '/repo/a')).toBe(true)
      expect(list.some((s: any) => s.source === 'codex' && s.title === 'Add benchmark script' && s.cwd === '/repo/b')).toBe(true)

      const preview = readExternalSession({ filePath: codexFile, homeDir: home, tailCount: 10 })
      expect(preview.ok).toBe(true)
      expect(preview.source).toBe('codex')
      expect(preview.messages).toHaveLength(2)
      expect(preview.messages[1].text).toContain('scripts/bench.js')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('rejects paths and symlinks escaping allowed external session roots', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ext-sec-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ext-out-'))
    try {
      const claudeDir = path.join(home, '.claude', 'projects')
      fs.mkdirSync(claudeDir, { recursive: true })
      const secretFile = path.join(outside, 'secret.jsonl')
      fs.writeFileSync(secretFile, JSON.stringify({ type: 'user', message: { role: 'user', content: 'TOP SECRET' } }), 'utf8')
      const linkPath = path.join(claudeDir, 'escape.jsonl')
      fs.symlinkSync(secretFile, linkPath)

      const list = listExternalSessions({ homeDir: home, limit: 10 })
      expect(list).toHaveLength(0)

      const direct = readExternalSession({ filePath: secretFile, homeDir: home })
      expect(direct.ok).toBe(false)

      const viaLink = readExternalSession({ filePath: linkPath, homeDir: home })
      expect(viaLink.ok).toBe(false)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })
})
