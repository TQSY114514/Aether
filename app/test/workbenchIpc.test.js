// ─── Workbench IPC & DB Foundations Unit Tests ─────────────────────────────
// Covers all Wave 1 backend-ipc deliverables:
//   1. Session archive migration + archiveSession / listSubagentSessions / getSessionMessages
//   2. fs:read-file / fs:write-file (symlink escape, secret rejection, binary detection, size cap, atomic write)
//   3. git:diff (unstaged/staged/all/branch/last-turn, untracked files, empty repo without HEAD)
//      + git:stage / git:unstage / git:revert (file-level, patch-level via stdin, path/flag injection guards)
//   4. worktree:list / create / merge / remove (name/branch validation, delegation, main-repo removal guard)
//   5. review:run / review:list-background (diff extraction, model resolution, structured issues, background tasks)
//   6. subagent:list / peek / transcript / intervene (live + DB merge, steer/hot_swap_model/cancel, api_key redaction)

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)

const { createEmptyDatabase } = require('../electron/db/schema')
const db = require('../electron/database')
const sandbox = require('../electron/tools/sandbox')
const { registerSessionHandlers } = require('../electron/ipc/session.handler')
const { registerFsHandlers } = require('../electron/ipc/fs.handler')
const { registerGitHandlers } = require('../electron/ipc/git.handler')
const { registerWorktreeHandlers } = require('../electron/ipc/worktree.handler')
const { registerReviewHandlers } = require('../electron/ipc/review.handler')
const { registerSubagentHandlers } = require('../electron/ipc/subagent.handler')
const subagentSupervisor = require('../electron/llm/subagentSupervisor')
const gitAutoCommit = require('../electron/llm/gitAutoCommit')

function createMockIpc() {
  const handlers = new Map()
  return {
    handle(channel, fn) {
      handlers.set(channel, fn)
    },
    async invoke(channel, ...args) {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`No handler registered for ${channel}`)
      return await fn({}, ...args)
    },
    has(channel) {
      return handlers.has(channel)
    },
  }
}

function gitIn(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}

function initGitRepo(dir, { initialCommit = true, defaultBranch = 'main' } = {}) {
  gitIn(dir, ['init', '-b', defaultBranch])
  gitIn(dir, ['config', 'user.email', 'test@aether.local'])
  gitIn(dir, ['config', 'user.name', 'Aether Test'])
  if (initialCommit) {
    fs.writeFileSync(path.join(dir, 'README.md'), 'line 1\nline 2\nline 3\nline 4\nline 5\n', 'utf8')
    gitIn(dir, ['add', 'README.md'])
    gitIn(dir, ['commit', '-m', 'chore: initial commit'])
  }
}

describe('Workbench IPC & DB Foundations', () => {
  let tmpDir
  let workspaceDir
  let outsideDir
  let rawDb

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-workbench-ipc-'))
    workspaceDir = path.join(tmpDir, 'workspace')
    outsideDir = path.join(tmpDir, 'outside')
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    const dbFile = path.join(tmpDir, 'test.db')
    rawDb = createEmptyDatabase(dbFile)
    db.setDatabase(rawDb)

    sandbox.clearSessionWorkspaces()
    sandbox.setWorkspaceRoot(workspaceDir)
    subagentSupervisor.activeSubagents.clear()
  })

  afterEach(() => {
    subagentSupervisor.activeSubagents.clear()
    sandbox.clearSessionWorkspaces()
    sandbox.setWorkspaceRoot(null)
    try { db.closeDatabase() } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  })

  // ── 1. Session Archive & Subagent DB Queries ─────────────────────────────
  describe('1. Session archive & subagent DB helpers', () => {
    it('creates session table with archived=0 default and toggles archive via session:archive', async () => {
      const ipc = createMockIpc()
      registerSessionHandlers(ipc, db)

      const created = db.createSession({ title: 'Chat A', cwd: workspaceDir })
      const sid = created.lastInsertRowid
      expect(db.getSession(sid).archived).toBe(0)

      const res1 = await ipc.invoke('session:archive', sid, true)
      expect(res1).toEqual({ ok: true, id: sid, archived: 1 })
      expect(db.getSession(sid).archived).toBe(1)

      const res2 = await ipc.invoke('session:archive', sid, 0)
      expect(res2).toEqual({ ok: true, id: sid, archived: 0 })
      expect(db.getSession(sid).archived).toBe(0)

      const bad = await ipc.invoke('session:archive', -5, 1)
      expect(bad.ok).toBe(false)
    })

    it('queries subagent sessions by parent and returns child transcript messages', () => {
      const parentA = db.createSession({ title: 'Parent A', cwd: workspaceDir }).lastInsertRowid
      const parentB = db.createSession({ title: 'Parent B', cwd: workspaceDir }).lastInsertRowid

      const childA1 = db.createSession({
        title: 'subagent: analyze auth',
        parentSessionId: parentA,
        session_kind: 'subagent',
        cwd: workspaceDir,
      }).lastInsertRowid
      const childB1 = db.createSession({
        title: 'subagent: fix tests',
        parentSessionId: parentB,
        session_kind: 'subagent',
        cwd: workspaceDir,
      }).lastInsertRowid

      db.addMessage({ session_id: childA1, role: 'user', content: 'Inspect auth flow' })
      db.addMessage({
        session_id: childA1,
        role: 'assistant',
        content: 'Found JWT issue',
        model_used: 'gpt-4.1',
        thinking_content: 'Checking token verify',
      })
      db.logUsage({
        session_id: childA1,
        provider_id: 1,
        provider_name: 'OpenAI',
        model_name: 'gpt-4.1',
        prompt_tokens: 120,
        completion_tokens: 45,
        total_tokens: 165,
        cost: 0.0025,
        latency_ms: 820,
      })

      const forA = db.listSubagentSessions(parentA)
      expect(forA).toHaveLength(1)
      expect(forA[0].id).toBe(childA1)
      expect(forA[0].first_user_message).toBe('Inspect auth flow')
      expect(forA[0].last_assistant_message).toBe('Found JWT issue')
      expect(forA[0].input_tokens).toBe(120)
      expect(forA[0].output_tokens).toBe(45)

      const allSubs = db.listSubagentSessions()
      expect(allSubs.map((r) => r.id).sort()).toEqual([childA1, childB1].sort())

      const msgs = db.getSessionMessages(childA1)
      expect(msgs).toHaveLength(2)
      expect(msgs[0].role).toBe('user')
      expect(msgs[1].thinking_content).toBe('Checking token verify')
    })
  })

  // ── 2. Safe File Read & Write ────────────────────────────────────────────
  describe('2. fs:read-file & fs:write-file', () => {
    it('reads text files with language detection, caps size with truncated flag, and detects binary files', async () => {
      const ipc = createMockIpc()
      registerFsHandlers(ipc, db)

      const tsFile = path.join(workspaceDir, 'hello.ts')
      fs.writeFileSync(tsFile, 'export const x = 42\n', 'utf8')

      const okRes = await ipc.invoke('fs:read-file', 'hello.ts')
      expect(okRes.ok).toBe(true)
      expect(okRes.content).toBe('export const x = 42\n')
      expect(okRes.language).toBe('typescript')
      expect(okRes.binary).toBe(false)
      expect(okRes.truncated).toBe(false)

      const bigFile = path.join(workspaceDir, 'big.txt')
      fs.writeFileSync(bigFile, 'A'.repeat(2048), 'utf8')
      const truncRes = await ipc.invoke('fs:read-file', 'big.txt', { maxBytes: 256 })
      expect(truncRes.ok).toBe(true)
      expect(truncRes.content.length).toBe(256)
      expect(truncRes.size).toBe(2048)
      expect(truncRes.truncated).toBe(true)

      const binFile = path.join(workspaceDir, 'image.bin')
      fs.writeFileSync(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]))
      const binRes = await ipc.invoke('fs:read-file', 'image.bin')
      expect(binRes.ok).toBe(true)
      expect(binRes.binary).toBe(true)
      expect(binRes.content).toBeUndefined()
    })

    it('rejects secret files (.env, .pem, credentials.json) and symlink escapes on read', async () => {
      const ipc = createMockIpc()
      registerFsHandlers(ipc, db)

      fs.writeFileSync(path.join(workspaceDir, '.env'), 'API_KEY=secret\n', 'utf8')
      fs.writeFileSync(path.join(workspaceDir, 'server.pem'), '-----BEGIN PRIVATE KEY-----', 'utf8')
      fs.writeFileSync(path.join(workspaceDir, 'credentials.json'), '{"token":"abc"}', 'utf8')
      fs.writeFileSync(path.join(outsideDir, 'secret-outside.txt'), 'top secret', 'utf8')

      // Symlink pointing outside workspace
      fs.symlinkSync(path.join(outsideDir, 'secret-outside.txt'), path.join(workspaceDir, 'escape-link.txt'))
      // Symlink pointing to .env inside workspace
      fs.symlinkSync(path.join(workspaceDir, '.env'), path.join(workspaceDir, 'innocent.txt'))

      expect((await ipc.invoke('fs:read-file', '.env')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', 'server.pem')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', 'credentials.json')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', 'escape-link.txt')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', 'innocent.txt')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', '../outside/secret-outside.txt')).ok).toBe(false)
    })

    it('writes atomically inside workspace and blocks escapes, symlinks, and sensitive paths', async () => {
      const ipc = createMockIpc()
      registerFsHandlers(ipc, db)

      const writeOk = await ipc.invoke('fs:write-file', 'nested/app.js', 'console.log(1)\n')
      expect(writeOk).toEqual({ ok: true })
      expect(fs.readFileSync(path.join(workspaceDir, 'nested/app.js'), 'utf8').replace(/\r\n/g, '\n')).toBe('console.log(1)\n')

      // Traversal outside workspace
      expect((await ipc.invoke('fs:write-file', '../outside/pwn.txt', 'x')).ok).toBe(false)
      // Symlink directory escape
      fs.symlinkSync(outsideDir, path.join(workspaceDir, 'out-dir-link'))
      expect((await ipc.invoke('fs:write-file', 'out-dir-link/pwn.txt', 'x')).ok).toBe(false)
      expect(fs.existsSync(path.join(outsideDir, 'pwn.txt'))).toBe(false)

      // Sensitive paths
      expect((await ipc.invoke('fs:write-file', '.env', 'SECRET=1')).ok).toBe(false)
      expect((await ipc.invoke('fs:write-file', '.git/hooks/pre-commit', '#!/bin/sh')).ok).toBe(false)
      expect((await ipc.invoke('fs:write-file', '.aether/config.json', '{}')).ok).toBe(false)
      expect((await ipc.invoke('fs:write-file', 'payload.lnk', 'bad')).ok).toBe(false)
    })
  })

  // ── 3. Git Diff & Granular Stage / Unstage / Revert ──────────────────────
  describe('3. git:diff, git:stage, git:unstage, git:revert', () => {
    it('handles non-git directory and empty git repository without HEAD cleanly', async () => {
      const ipc = createMockIpc()
      registerGitHandlers(ipc, db)

      // Non-git dir
      const nonGit = await ipc.invoke('git:diff', { cwd: workspaceDir })
      expect(nonGit.success).toBe(true)
      expect(nonGit.isGitRepo).toBe(false)
      expect(nonGit.files).toEqual([])

      // Empty repo (no commits / no HEAD)
      initGitRepo(workspaceDir, { initialCommit: false })
      fs.writeFileSync(path.join(workspaceDir, 'new.js'), 'const a = 1\nconst b = 2\n', 'utf8')

      const allEmpty = await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'all' })
      expect(allEmpty.success).toBe(true)
      expect(allEmpty.isGitRepo).toBe(true)
      expect(allEmpty.files).toHaveLength(1)
      expect(allEmpty.files[0].path).toBe('new.js')
      expect(allEmpty.files[0].status).toBe('created')
      expect(allEmpty.files[0].untracked).toBe(true)
      expect(allEmpty.files[0].added).toBe(2)
      expect(allEmpty.files[0].diff).toContain('@@ -0,0 +1,2 @@')

      // Stage then check staged scope, then unstage in empty repo without HEAD
      expect((await ipc.invoke('git:stage', { cwd: workspaceDir, files: ['new.js'] })).success).toBe(true)
      const stagedEmpty = await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'staged' })
      expect(stagedEmpty.files).toHaveLength(1)
      expect(stagedEmpty.files[0].staged).toBe(true)

      expect((await ipc.invoke('git:unstage', { cwd: workspaceDir, files: ['new.js'] })).success).toBe(true)
      const afterUnstage = await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'staged' })
      expect(afterUnstage.files).toHaveLength(0)
    })

    it('supports unstaged, staged, all, branch scopes and hunk-level patch stage/unstage/revert', async () => {
      const ipc = createMockIpc()
      registerGitHandlers(ipc, db)
      initGitRepo(workspaceDir, { initialCommit: true, defaultBranch: 'main' })

      // Create feature branch with a committed change
      gitIn(workspaceDir, ['checkout', '-b', 'feat/demo'])
      fs.writeFileSync(path.join(workspaceDir, 'feature.ts'), 'export const f = 1\n', 'utf8')
      gitIn(workspaceDir, ['add', 'feature.ts'])
      gitIn(workspaceDir, ['commit', '-m', 'feat: add feature'])

      // Branch scope auto-detects main
      const branchDiff = await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'branch' })
      expect(branchDiff.success).toBe(true)
      expect(branchDiff.baseBranch).toBe('main')
      expect(branchDiff.files.some((f) => f.path === 'feature.ts' && f.status === 'created')).toBe(true)

      // Modify README.md
      fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'line 1\nline 2 MODIFIED\nline 3\nline 4\nline 5\n', 'utf8')
      const unstaged = await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'unstaged' })
      expect(unstaged.files).toHaveLength(1)
      const readmeDiff = unstaged.files[0]
      expect(readmeDiff.path).toBe('README.md')
      expect(readmeDiff.added).toBe(1)
      expect(readmeDiff.removed).toBe(1)

      // Stage via patch stdin
      const stagePatchRes = await ipc.invoke('git:stage', { cwd: workspaceDir, patch: readmeDiff.diff })
      expect(stagePatchRes.success).toBe(true)
      expect((await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'staged' })).files).toHaveLength(1)
      expect((await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'unstaged' })).files).toHaveLength(0)

      // Unstage via patch stdin
      const unstagePatchRes = await ipc.invoke('git:unstage', { cwd: workspaceDir, patch: readmeDiff.diff })
      expect(unstagePatchRes.success).toBe(true)
      expect((await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'staged' })).files).toHaveLength(0)
      expect((await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'unstaged' })).files).toHaveLength(1)

      // Revert via patch stdin
      const revertPatchRes = await ipc.invoke('git:revert', { cwd: workspaceDir, patch: readmeDiff.diff })
      expect(revertPatchRes.success).toBe(true)
      expect(fs.readFileSync(path.join(workspaceDir, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toContain('line 2\n')
      expect((await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'all' })).files).toHaveLength(0)
    })

    it('rejects path traversal, flag injection, and unsafe patches in stage/unstage/revert', async () => {
      const ipc = createMockIpc()
      registerGitHandlers(ipc, db)
      initGitRepo(workspaceDir, { initialCommit: true })

      expect((await ipc.invoke('git:stage', { cwd: workspaceDir, files: ['../outside/a.txt'] })).success).toBe(false)
      expect((await ipc.invoke('git:stage', { cwd: workspaceDir, files: ['--all'] })).success).toBe(false)
      expect((await ipc.invoke('git:unstage', { cwd: workspaceDir, files: ['-f'] })).success).toBe(false)
      expect((await ipc.invoke('git:revert', { cwd: workspaceDir, files: ['.git/config'] })).success).toBe(false)
      expect((await ipc.invoke('git:revert', { cwd: workspaceDir, files: ['.GIT/config'] })).success).toBe(false)
      expect(gitAutoCommit.validateRepoPaths(workspaceDir, ['.GIT/config']).ok).toBe(false)
      expect(gitAutoCommit.validateRepoPaths(workspaceDir, ['.Git/hooks/pre-commit']).ok).toBe(false)

      const badPatch = '--- a/../outside/x\n+++ b/../outside/x\n@@ -1 +1 @@\n-a\n+b\n'
      expect((await ipc.invoke('git:stage', { cwd: workspaceDir, patch: badPatch })).success).toBe(false)

      const upperGitPatch = '--- a/.GIT/config\n+++ b/.GIT/config\n@@ -1 +1 @@\n-a\n+b\n'
      expect(gitAutoCommit.validatePatchPaths(upperGitPatch).ok).toBe(false)
      expect((await ipc.invoke('git:stage', { cwd: workspaceDir, patch: upperGitPatch })).success).toBe(false)

      const sneakRenamePatch = [
        'diff --git a/README.md b/README.md',
        '--- a/README.md',
        '+++ b/README.md',
        '@@ -1 +1 @@',
        '-line 1',
        '+line 1',
        'diff --git a/README.md b/.GIT/config',
        'similarity index 100%',
        'rename from README.md',
        'rename to .GIT/config',
      ].join('\n')
      expect(gitAutoCommit.validatePatchPaths(sneakRenamePatch).ok).toBe(false)
      expect((await ipc.invoke('git:stage', { cwd: workspaceDir, patch: sneakRenamePatch })).success).toBe(false)

      const sneakCopyPatch = [
        'diff --git a/README.md b/../escape.txt',
        'copy from README.md',
        'copy to ../escape.txt',
      ].join('\n')
      expect(gitAutoCommit.validatePatchPaths(sneakCopyPatch).ok).toBe(false)

      // Revert with all:true must NOT delete untracked files (no git clean -fd)
      const untracked = path.join(workspaceDir, 'keep-me.txt')
      fs.writeFileSync(untracked, 'precious', 'utf8')
      fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'changed\n', 'utf8')
      const revAll = await ipc.invoke('git:revert', { cwd: workspaceDir, all: true })
      expect(revAll.success).toBe(true)
      expect(fs.existsSync(untracked)).toBe(true)
      expect(fs.readFileSync(path.join(workspaceDir, 'README.md'), 'utf8')).toContain('line 1')
    })
  })

  // ── 4. Worktree IPC ──────────────────────────────────────────────────────
  describe('4. worktree:list / create / merge / remove', () => {
    it('creates, lists, merges, and removes managed worktrees while rejecting invalid names and main removal', async () => {
      const ipc = createMockIpc()
      registerWorktreeHandlers(ipc, db)
      initGitRepo(workspaceDir, { initialCommit: true })

      // Reject bad names / branch injection
      expect((await ipc.invoke('worktree:create', { cwd: workspaceDir, name: '../escape' })).ok).toBe(false)
      expect((await ipc.invoke('worktree:create', { cwd: workspaceDir, name: '--detach' })).ok).toBe(false)
      expect((await ipc.invoke('worktree:create', { cwd: workspaceDir, name: 'ok', branch: '-bad' })).ok).toBe(false)
      expect((await ipc.invoke('worktree:create', { cwd: workspaceDir, name: 'ok', branch: 'a..b' })).ok).toBe(false)

      // Create worktree
      const created = await ipc.invoke('worktree:create', {
        cwd: workspaceDir,
        name: 'feat-1',
        branch: 'aether/feat-1',
      })
      expect(created.ok).toBe(true)
      expect(fs.existsSync(created.path)).toBe(true)

      // List shows main + managed worktree
      const listed = await ipc.invoke('worktree:list', { cwd: workspaceDir })
      expect(listed.ok).toBe(true)
      expect(listed.worktrees.length).toBeGreaterThanOrEqual(2)
      const wt = listed.worktrees.find((w) => w.branch === 'aether/feat-1')
      expect(wt).toBeTruthy()
      expect(wt.isManaged).toBe(true)

      // Refuse removing main repo worktree
      const rmMain = await ipc.invoke('worktree:remove', { cwd: workspaceDir, worktreePath: workspaceDir })
      expect(rmMain.ok).toBe(false)

      // Make change inside worktree and merge back
      fs.writeFileSync(path.join(created.path, 'wt-file.txt'), 'from worktree\n', 'utf8')
      const merged = await ipc.invoke('worktree:merge', { cwd: workspaceDir, name: 'feat-1' })
      expect(merged.ok).toBe(true)
      expect(fs.readFileSync(path.join(workspaceDir, 'wt-file.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('from worktree\n')

      // Remove worktree + prune branch
      const removed = await ipc.invoke('worktree:remove', { cwd: workspaceDir, name: 'feat-1', pruneBranch: true })
      expect(removed.ok).toBe(true)
      expect(fs.existsSync(created.path)).toBe(false)
    })

    it('resolves main checkout when cwd is inside a linked worktree without nesting .aether/worktrees', async () => {
      const ipc = createMockIpc()
      registerWorktreeHandlers(ipc, db)
      initGitRepo(workspaceDir, { initialCommit: true })

      const canonicalPath = (p) => {
        const resolved = fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p)
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved
      }
      const realMain = canonicalPath(workspaceDir)
      const expectedManagedBase = path.join(fs.realpathSync.native ? fs.realpathSync.native(workspaceDir) : fs.realpathSync(workspaceDir), '.aether', 'worktrees')

      // Create initial linked worktree from main checkout
      const wt1 = await ipc.invoke('worktree:create', {
        cwd: workspaceDir,
        name: 'wt-1',
        branch: 'aether/wt-1',
      })
      expect(wt1.ok).toBe(true)
      expect(fs.existsSync(wt1.path)).toBe(true)

      // Simulate CwdNavigator switching session CWD into the linked worktree
      sandbox.setWorkspaceRoot(wt1.path)

      // worktree:list from linked worktree cwd must still mark main checkout as isMain
      const listed = await ipc.invoke('worktree:list', { cwd: wt1.path })
      expect(listed.ok).toBe(true)
      expect(listed.isGitRepo).toBe(true)
      expect(canonicalPath(listed.root)).toBe(realMain)

      const mainEntry = listed.worktrees.find((w) => w.isMain)
      const wt1Entry = listed.worktrees.find((w) => w.branch === 'aether/wt-1')
      expect(mainEntry).toBeTruthy()
      expect(canonicalPath(mainEntry.path)).toBe(realMain)
      expect(wt1Entry).toBeTruthy()
      expect(wt1Entry.isMain).toBe(false)
      expect(wt1Entry.isManaged).toBe(true)

      // worktree:create from linked worktree cwd must create under <main>/.aether/worktrees, never nested
      const wt2 = await ipc.invoke('worktree:create', {
        cwd: wt1.path,
        name: 'wt-2',
        branch: 'aether/wt-2',
      })
      expect(wt2.ok).toBe(true)
      expect(fs.realpathSync(path.dirname(wt2.path))).toBe(fs.realpathSync(expectedManagedBase))
      expect(fs.existsSync(path.join(wt1.path, '.aether', 'worktrees'))).toBe(false)

      // Refuses removing the main checkout even when invoked from linked worktree cwd
      const rmMain = await ipc.invoke('worktree:remove', { cwd: wt1.path, worktreePath: workspaceDir })
      expect(rmMain.ok).toBe(false)

      // worktree:remove from linked worktree cwd removes sibling and self cleanly
      const rmWt2 = await ipc.invoke('worktree:remove', { cwd: wt1.path, name: 'wt-2', pruneBranch: true })
      expect(rmWt2.ok).toBe(true)
      expect(fs.existsSync(wt2.path)).toBe(false)

      const rmWt1 = await ipc.invoke('worktree:remove', { cwd: wt1.path, name: 'wt-1', pruneBranch: true })
      expect(rmWt1.ok).toBe(true)
      expect(fs.existsSync(wt1.path)).toBe(false)

      // Restore main workspace and verify unauthorized repo & symlink escape remain blocked
      sandbox.setWorkspaceRoot(workspaceDir)
      initGitRepo(outsideDir, { initialCommit: true })
      expect((await ipc.invoke('worktree:list', { cwd: outsideDir })).ok).toBe(false)

      const escapeLink = path.join(workspaceDir, 'outside-repo-link')
      fs.symlinkSync(outsideDir, escapeLink)
      expect((await ipc.invoke('worktree:list', { cwd: escapeLink })).ok).toBe(false)
    })
  })

  // ── 5. Structured AI Code Review IPC ─────────────────────────────────────
  describe('5. review:run & review:list-background', () => {
    it('runs structured review via reviewer.reviewChanges and parses background review tasks', async () => {
      initGitRepo(workspaceDir, { initialCommit: true })
      fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'line 1\neval(userInput)\nline 3\n', 'utf8')

      const provId = db.addProvider({
        name: 'TestOpenAI',
        api_url: 'https://api.openai.com/v1',
        api_key: 'sk-test-secret-key-123456',
      }).lastInsertRowid
      const modelId = db.addModel({
        provider_id: provId,
        model_name: 'gpt-4.1',
        display_name: 'GPT-4.1',
        is_primary: 1,
      }).lastInsertRowid

      const mockReviewer = {
        reviewChanges: vi.fn(async ({ provider, model, diff, files }) => {
          expect(provider.api_key).toBe('sk-test-secret-key-123456')
          expect(model.model_name).toBe('gpt-4.1')
          expect(diff).toContain('# Review focus: security')
          expect(files).toContain('README.md')
          return {
            issues: [
              {
                severity: 'critical',
                dimension: 'security',
                file: 'b/README.md',
                line: 2,
                issue: 'Unsafe eval usage',
                suggestion: 'Avoid eval on untrusted input',
              },
            ],
            summary: 'Found 1 critical issue',
          }
        }),
      }

      const ipc = createMockIpc()
      registerReviewHandlers(ipc, db, { reviewer: mockReviewer, gitAutoCommit })

      const res = await ipc.invoke('review:run', {
        cwd: workspaceDir,
        scope: 'unstaged',
        modelId,
        focus: 'security',
      })
      expect(res.success).toBe(true)
      expect(res.modelName).toBe('GPT-4.1')
      expect(res.issues).toHaveLength(1)
      expect(res.issues[0]).toMatchObject({
        severity: 'critical',
        dimension: 'security',
        file: 'README.md',
        line: 2,
        issue: 'Unsafe eval usage',
        suggestion: 'Avoid eval on untrusted input',
      })
      expect(res.issues[0].id).toBeTruthy()
      // Never leak api_key
      expect(JSON.stringify(res)).not.toContain('sk-test-secret-key-123456')

      // Background review listing
      const sessId = db.createSession({ title: 'Rev Session', cwd: workspaceDir }).lastInsertRowid
      const taskId = db.createAgentTask({
        session_id: sessId,
        title: 'background-review: commit abc123',
        content: JSON.stringify({ cwd: workspaceDir, sessionId: sessId, files: ['README.md'] }),
        status: 'done',
      })
      db.updateAgentTask(taskId, {
        status: 'done',
        result: JSON.stringify({
          summary: '1 medium issue',
          issues: [{ severity: 'medium', dimension: 'style', file: 'README.md', line: 1, issue: 'Nit', suggestion: 'Fix' }],
        }),
      })

      const bgList = await ipc.invoke('review:list-background', { sessionId: sessId })
      expect(bgList).toHaveLength(1)
      expect(bgList[0].id).toBe(taskId)
      expect(bgList[0].files).toEqual(['README.md'])
      expect(bgList[0].issues).toHaveLength(1)
      expect(bgList[0].issues[0].severity).toBe('medium')
      expect(bgList[0].summary).toBe('1 medium issue')
    })
  })

  // ── 6. Subagent Inspector & Control IPC ──────────────────────────────────
  describe('6. subagent:list / peek / transcript / intervene', () => {
    it('merges live subagents with persisted DB rows, peeks streams, inspects transcripts, and intervenes safely', async () => {
      const ipc = createMockIpc()
      registerSubagentHandlers(ipc, db)

      const prov1 = db.addProvider({
        name: 'OpenAI',
        api_url: 'https://api.openai.com/v1',
        api_key: 'sk-live-secret-1111111111',
      }).lastInsertRowid
      const prov2 = db.addProvider({
        name: 'Anthropic',
        api_url: 'https://api.anthropic.com/v1',
        api_key: 'sk-ant-secret-2222222222',
      }).lastInsertRowid
      const m1 = db.addModel({ provider_id: prov1, model_name: 'gpt-4.1', display_name: 'GPT-4.1', is_primary: 1 }).lastInsertRowid
      const m2 = db.addModel({ provider_id: prov2, model_name: 'claude-sonnet-4', display_name: 'Claude Sonnet 4' }).lastInsertRowid

      const parentSid = db.createSession({ title: 'Main Chat', cwd: workspaceDir }).lastInsertRowid

      // Persisted historical subagent in DB
      const histChildSid = db.createSession({
        title: 'subagent: audit db',
        parentSessionId: parentSid,
        session_kind: 'subagent',
        cwd: workspaceDir,
      }).lastInsertRowid
      db.addMessage({ session_id: histChildSid, role: 'user', content: 'Audit DB queries' })
      db.addMessage({ session_id: histChildSid, role: 'assistant', content: 'All queries parameterized', model_used: 'gpt-4.1', provider_used: prov1 })

      // Live running subagent spawned with a controllable mock tool loop
      let releaseLoop
      const spawned = await subagentSupervisor.spawnSupervisedSubagent(
        {
          parentSessionId: parentSid,
          taskPrompt: 'Scan codebase for bugs',
          role: 'explore',
          providerId: prov1,
          modelId: m1,
          cwd: workspaceDir,
          waitMode: 'async_immediate',
        },
        {
          db,
          runToolLoop: async ({ onThinkingDelta, onStreamDelta, onToolCall, signal }) => {
            onThinkingDelta?.('Analyzing files...')
            onStreamDelta?.('Found 2 potential issues')
            onToolCall?.({ name: 'read_file', args: { path: 'a.js' }, result: 'ok', latencyMs: 15 })
            await new Promise((resolve) => {
              releaseLoop = resolve
              signal?.addEventListener('abort', () => resolve(), { once: true })
            })
            return { finalText: 'Done scanning' }
          },
        }
      )

      // subagent:list merges live + persisted without duplicating live childSessionId
      const list = await ipc.invoke('subagent:list', { parentSessionId: parentSid })
      expect(list.length).toBe(2)
      const liveItem = list.find((s) => s.id === spawned.subagentId)
      const histItem = list.find((s) => s.childSessionId === histChildSid)
      expect(liveItem).toBeTruthy()
      expect(liveItem.status).toBe('running')
      expect(liveItem.providerName).toBe('OpenAI')
      expect(liveItem.endpointKind).toBe('official_direct')
      expect(liveItem.modelId).toBe('gpt-4.1')
      expect(histItem).toBeTruthy()
      expect(histItem.status).toBe('completed')
      expect(histItem.output).toBe('All queries parameterized')

      // subagent:peek (missing or wrong parentSessionId must fail closed)
      const peekNoOwner = await ipc.invoke('subagent:peek', { subagentIds: [spawned.subagentId] })
      expect(peekNoOwner.ok).toBe(true)
      expect(peekNoOwner.reports[0].status).toBe('not_found')
      const peekWrong = await ipc.invoke('subagent:peek', { parentSessionId: parentSid + 999, subagentIds: [spawned.subagentId] })
      expect(peekWrong.reports[0].status).toBe('not_found')

      const peek = await ipc.invoke('subagent:peek', { parentSessionId: parentSid, subagentIds: [spawned.subagentId] })
      expect(peek.ok).toBe(true)
      expect(peek.reports).toHaveLength(1)
      expect(peek.reports[0].recentTextTail).toContain('Found 2 potential issues')

      // subagent:transcript for live & persisted (missing/wrong owner must fail closed)
      expect((await ipc.invoke('subagent:transcript', { subagentId: spawned.subagentId })).ok).toBe(false)
      expect((await ipc.invoke('subagent:transcript', { parentSessionId: parentSid + 999, childSessionId: histChildSid })).ok).toBe(false)

      const liveTx = await ipc.invoke('subagent:transcript', { parentSessionId: parentSid, subagentId: spawned.subagentId })
      expect(liveTx.ok).toBe(true)
      expect(liveTx.liveThinkingTail).toContain('Analyzing files...')
      expect(liveTx.liveOutputTail).toContain('Found 2 potential issues')
      expect(liveTx.toolCalls.length).toBeGreaterThanOrEqual(1)

      const histTx = await ipc.invoke('subagent:transcript', { parentSessionId: parentSid, childSessionId: histChildSid })
      expect(histTx.ok).toBe(true)
      expect(histTx.messages).toHaveLength(2)

      // subagent:intervene -> steer (missing owner must fail closed)
      expect((await ipc.invoke('subagent:intervene', { subagentId: spawned.subagentId, action: 'steer', message: 'hijack' })).ok).toBe(false)
      const steerRes = await ipc.invoke('subagent:intervene', {
        parentSessionId: parentSid,
        subagentId: spawned.subagentId,
        action: 'steer',
        message: 'Focus on ipc handlers',
      })
      expect(steerRes.ok).toBe(true)

      // subagent:intervene -> hot_swap_model (must resolve DB provider/model and NOT leak api_key)
      const swapRes = await ipc.invoke('subagent:intervene', {
        parentSessionId: parentSid,
        subagentId: spawned.subagentId,
        action: 'hot_swap_model',
        providerId: prov2,
        modelId: m2,
        reason: 'faster model',
      })
      expect(swapRes.ok).toBe(true)
      expect(swapRes.report.modelId).toBe('claude-sonnet-4')
      expect(JSON.stringify(swapRes)).not.toContain('sk-ant-secret-2222222222')
      expect(JSON.stringify(swapRes)).not.toContain('sk-live-secret-1111111111')

      // subagent:intervene -> cancel
      const cancelRes = await ipc.invoke('subagent:intervene', {
        parentSessionId: parentSid,
        subagentId: spawned.subagentId,
        action: 'cancel',
      })
      expect(cancelRes.ok).toBe(true)
      expect(cancelRes.report.status).toBe('cancelled')
      if (releaseLoop) releaseLoop()
    })

    it('rejects invalid options, empty steer messages, unknown actions, and missing swap providers', async () => {
      const ipc = createMockIpc()
      registerSubagentHandlers(ipc, db)

      expect((await ipc.invoke('subagent:intervene', ['not-object'])).ok).toBe(false)
      expect((await ipc.invoke('subagent:intervene', { subagentId: 'sub_1', action: 'drop_db' })).ok).toBe(false)
      expect((await ipc.invoke('subagent:intervene', { subagentId: 'sub_1', action: 'steer', message: '   ' })).ok).toBe(false)
      expect((await ipc.invoke('subagent:intervene', { subagentId: 'sub_1', action: 'hot_swap_model', providerId: 9999, modelId: 'x' })).ok).toBe(false)
    })
  })

  // ── 7. Additional Security & Delegation Edge Cases ───────────────────────
  describe('7. Security & delegation edge cases', () => {
    it('blocks UNC/raw Windows prefixes, dangling symlinks, and array opts in fs handlers', async () => {
      const ipc = createMockIpc()
      registerFsHandlers(ipc, db)

      expect((await ipc.invoke('fs:read-file', '\\\\?\\C:\\Windows\\win.ini')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', '\\\\server\\share\\file.txt')).ok).toBe(false)
      expect((await ipc.invoke('fs:write-file', '\\\\?\\C:\\Windows\\evil.txt', 'x')).ok).toBe(false)
      expect((await ipc.invoke('fs:read-file', 'a.txt', ['bad'])).ok).toBe(false)
      expect((await ipc.invoke('fs:write-file', 'a.txt', 'x', ['bad'])).ok).toBe(false)

      // Dangling symlink inside workspace pointing outside
      fs.symlinkSync(path.join(outsideDir, 'nonexistent-target.txt'), path.join(workspaceDir, 'dangling-link.txt'))
      const wr = await ipc.invoke('fs:write-file', 'dangling-link.txt', 'pwn')
      expect(wr.ok).toBe(false)
      expect(wr.error).toBe('symlink_blocked')
      expect(fs.existsSync(path.join(outsideDir, 'nonexistent-target.txt'))).toBe(false)
    })

    it('supports last-turn diff scope, single-file revert (tracked & untracked), and taskId worktree delegation', async () => {
      const ipc = createMockIpc()
      registerGitHandlers(ipc, db)
      registerWorktreeHandlers(ipc, db)
      registerReviewHandlers(ipc, db)
      initGitRepo(workspaceDir, { initialCommit: true })

      // Clean tree review returns success with empty issues
      const cleanReview = await ipc.invoke('review:run', { cwd: workspaceDir, scope: 'all' })
      expect(cleanReview.success).toBe(true)
      expect(cleanReview.issues).toEqual([])

      // Commit a second change and inspect last-turn on clean tree
      fs.writeFileSync(path.join(workspaceDir, 'turn.js'), 'export const turn = 1\n', 'utf8')
      gitIn(workspaceDir, ['add', 'turn.js'])
      gitIn(workspaceDir, ['commit', '-m', 'feat: turn 1'])
      const lastTurn = await ipc.invoke('git:diff', { cwd: workspaceDir, scope: 'last-turn' })
      expect(lastTurn.success).toBe(true)
      expect(lastTurn.files.some((f) => f.path === 'turn.js')).toBe(true)

      // Single-file revert for tracked modified + single untracked file
      fs.writeFileSync(path.join(workspaceDir, 'turn.js'), 'mutated\n', 'utf8')
      fs.writeFileSync(path.join(workspaceDir, 'temp.txt'), 'scratch\n', 'utf8')
      expect((await ipc.invoke('git:revert', { cwd: workspaceDir, files: ['turn.js', 'temp.txt'] })).success).toBe(true)
      expect(fs.readFileSync(path.join(workspaceDir, 'turn.js'), 'utf8').replace(/\r\n/g, '\n')).toBe('export const turn = 1\n')
      expect(fs.existsSync(path.join(workspaceDir, 'temp.txt'))).toBe(false)

      // Direct taskId worktreeManager delegation
      const wt = await ipc.invoke('worktree:create', { cwd: workspaceDir, taskId: 42 })
      expect(wt.ok).toBe(true)
      expect(wt.branch).toBe('aether-task-42')
      fs.writeFileSync(path.join(wt.path, 'task42.txt'), 'ok\n', 'utf8')
      const merged = await ipc.invoke('worktree:merge', { cwd: workspaceDir, taskId: 42 })
      expect(merged.ok).toBe(true)
      expect(fs.readFileSync(path.join(workspaceDir, 'task42.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('ok\n')
      const removed = await ipc.invoke('worktree:remove', { cwd: workspaceDir, taskId: 42, pruneBranch: true })
      expect(removed.ok).toBe(true)
    })
  })
})
