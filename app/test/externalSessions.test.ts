import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const { listExternalSessions, readExternalSession } = require('../electron/externalSessions')

describe('externalSessions read-only discovery & containment', () => {
  it('discovers Claude Code and Codex JSONL sessions via opaque tokens and filters Codex context', async () => {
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
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:00:30Z', payload: { role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/repo/b</cwd>\n</environment_context>' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:00:45Z', payload: { role: 'user', content: [{ type: 'input_text', text: '<user_instructions>repo rules</user_instructions>' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:01:00Z', payload: { role: 'user', content: [{ type: 'input_text', text: 'Add benchmark script' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2026-12-31T08:02:00Z', payload: { role: 'assistant', content: [{ type: 'output_text', text: 'Done — added scripts/bench.js.' }] } }),
        ].join('\n'),
        'utf8'
      )

      const list = await listExternalSessions({ homeDir: home, limit: 10 })
      expect(list).toHaveLength(2)
      for (const item of list) {
        expect(item.token).toBeTruthy()
        expect(item).not.toHaveProperty('path')
      }
      const claude = list.find((s: any) => s.source === 'claude-code')
      const codex = list.find((s: any) => s.source === 'codex')
      expect(claude?.title).toBe('Fix auth token refresh bug')
      expect(claude?.cwd).toBe('/repo/a')
      expect(codex?.title).toBe('Add benchmark script')
      expect(codex?.cwd).toBe('/repo/b')

      const preview = readExternalSession({ token: codex.token, tailCount: 10 })
      expect(preview.ok, preview.error).toBe(true)
      expect(preview.source).toBe('codex')
      expect(preview).not.toHaveProperty('path')
      expect(preview.messages).toHaveLength(2)
      expect(preview.messages[0].text).toBe('Add benchmark script')
      expect(preview.messages[1].text).toContain('scripts/bench.js')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('rejects paths and symlinks/junctions escaping allowed external session roots', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ext-sec-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ext-out-'))
    try {
      const claudeDir = path.join(home, '.claude', 'projects')
      fs.mkdirSync(claudeDir, { recursive: true })
      const secretFile = path.join(outside, 'secret.jsonl')
      fs.writeFileSync(secretFile, JSON.stringify({ type: 'user', message: { role: 'user', content: 'TOP SECRET' } }), 'utf8')

      let linkTarget = ''
      if (process.platform === 'win32') {
        const junctionDir = path.join(claudeDir, 'escape-dir')
        fs.symlinkSync(outside, junctionDir, 'junction')
        linkTarget = path.join(junctionDir, 'secret.jsonl')
      } else {
        linkTarget = path.join(claudeDir, 'escape.jsonl')
        fs.symlinkSync(secretFile, linkTarget)
      }

      const list = await listExternalSessions({ homeDir: home, limit: 10 })
      expect(list).toHaveLength(0)

      const direct = readExternalSession({ filePath: secretFile, homeDir: home })
      expect(direct.ok).toBe(false)

      const viaLink = readExternalSession({ filePath: linkTarget, homeDir: home })
      expect(viaLink.ok).toBe(false)

      const badToken = readExternalSession({ token: 'nonexistent-token' })
      expect(badToken.ok).toBe(false)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('keeps a complete message when the tail byte window starts right after a newline', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ext-bound-'))
    try {
      const claudeDir = path.join(home, '.claude', 'projects', 'bound')
      fs.mkdirSync(claudeDir, { recursive: true })
      const header = 'h'.repeat(127) + '\n'
      const file = path.join(claudeDir, 'boundary.jsonl')
      const exactLine = JSON.stringify({ type: 'user', message: { role: 'user', content: 'BOUNDARY_OK_' + 'x'.repeat(65536 - 100) } })
      const exactBytes = Buffer.byteLength(exactLine, 'utf8')
      const fullContent = header + exactLine + '\n' + 'z'.repeat(Math.max(0, 65536 - exactBytes - 1))
      fs.writeFileSync(file, fullContent, 'utf8')
      expect(Buffer.byteLength(fullContent, 'utf8') - 65536).toBe(Buffer.byteLength(header, 'utf8'))

      const preview = readExternalSession({ filePath: file, homeDir: home, tailCount: 5 })
      expect(preview.ok).toBe(true)
      expect(preview.messages).toHaveLength(1)
      expect(preview.messages[0].text.startsWith('BOUNDARY_OK_')).toBe(true)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
