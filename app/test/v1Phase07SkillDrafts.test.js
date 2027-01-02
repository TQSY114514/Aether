import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'

const lifecycle = require('../electron/llm/skillDraftLifecycle')

describe('Phase 07 — Revocable Project-Scoped Skill Drafts (6 Sample Groups)', () => {
  let db

  beforeEach(() => {
    db = new Database(':memory:')
    lifecycle.ensureTables(db)
  })

  afterEach(() => db?.close())

  it('Sample 1 (success): drafts verified skill, requires explicit approval to enable, never auto-promotes', () => {
    const res = lifecycle.createProjectDraft(db, {
      projectScope: 'proj-a',
      skillName: 'run-vitest',
      body: '1. Run npx vitest run\n2. Check failing assertions',
      source: { sessionId: 10, verifiedBy: 'test_pass' },
      conditions: ['vitest.config.ts present'],
      evidencePassed: true,
    })
    expect(res.ok).toBe(true)
    expect(res.status).toBe('draft')
    // Not injected while still in draft
    expect(lifecycle.getInjectableSkills(db, 'proj-a')).toHaveLength(0)
    // Refuses auto-enable without user approval
    expect(lifecycle.enableDraft(db, { projectScope: 'proj-a', skillName: 'run-vitest', userApproved: false }).error).toBe('user_approval_required')
    // User explicitly enables
    expect(lifecycle.enableDraft(db, { projectScope: 'proj-a', skillName: 'run-vitest', userApproved: true }).ok).toBe(true)
    expect(lifecycle.getInjectableSkills(db, 'proj-a')).toHaveLength(1)
  })

  it('Sample 2 (failure): rejects unverified runs without creating a draft', () => {
    const res = lifecycle.createProjectDraft(db, {
      projectScope: 'proj-a',
      skillName: 'flaky-fix',
      body: 'try random patch',
      evidencePassed: false,
    })
    expect(res.ok).toBe(false)
    expect(res.error).toBe('unverified_evidence')
    expect(lifecycle.getLatestRow(db, 'proj-a', 'flaky-fix')).toBeNull()
  })

  it('Sample 3 (duplicate): deduplicates identical draft bodies without bumping version', () => {
    const first = lifecycle.createProjectDraft(db, {
      projectScope: 'proj-a', skillName: 'lint', body: 'run npm run check', evidencePassed: true,
    })
    const second = lifecycle.createProjectDraft(db, {
      projectScope: 'proj-a', skillName: 'lint', body: 'run npm run check', evidencePassed: true,
    })
    expect(first.version).toBe(1)
    expect(second.deduplicated).toBe(true)
    expect(second.version).toBe(1)
  })

  it('Sample 4 (sensitive placeholders): scrubs secret-like tokens before persistence', () => {
    const res = lifecycle.createProjectDraft(db, {
      projectScope: 'proj-a',
      skillName: 'deploy-helper',
      body: 'Use api_key=sk-1234567890abcdefghij and ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234',
      evidencePassed: true,
    })
    expect(res.ok).toBe(true)
    expect(res.hadRedaction).toBe(true)
    expect(res.body).not.toContain('sk-1234567890')
    expect(res.body).not.toContain('ghp_ABCDEF')
    expect(res.body).toContain('<REDACTED_SECRET>')
  })

  it('Sample 5 (cross-project same name): isolates proj-a and proj-b drafts unless explicitly promoted to shared', () => {
    lifecycle.createProjectDraft(db, { projectScope: 'proj-a', skillName: 'build', body: 'build-a', evidencePassed: true })
    lifecycle.createProjectDraft(db, { projectScope: 'proj-b', skillName: 'build', body: 'build-b', evidencePassed: true })
    lifecycle.enableDraft(db, { projectScope: 'proj-a', skillName: 'build', userApproved: true })

    expect(lifecycle.getInjectableSkills(db, 'proj-a').map((r) => r.body)).toEqual(['build-a'])
    expect(lifecycle.getInjectableSkills(db, 'proj-b')).toHaveLength(0)

    // Explicit promote to shared makes it visible across projects
    expect(lifecycle.promoteToShared(db, { projectScope: 'proj-a', skillName: 'build', userApproved: false }).error).toBe('user_approval_required')
    expect(lifecycle.promoteToShared(db, { projectScope: 'proj-a', skillName: 'build', userApproved: true }).ok).toBe(true)
    expect(lifecycle.getInjectableSkills(db, 'proj-b').map((r) => r.body)).toEqual(['build-a'])
  })

  it('Sample 6 (bad experience), disable & rollback: blocks bad experience, stops injection on disable, and rolls back to prior version', () => {
    const bad = lifecycle.createProjectDraft(db, {
      projectScope: 'proj-a', skillName: 'bad-skill', body: 'rm -rf dist', evidencePassed: true, hadFailure: true,
    })
    expect(bad.ok).toBe(false)
    expect(bad.error).toBe('bad_experience_rejected')

    lifecycle.createProjectDraft(db, { projectScope: 'proj-a', skillName: 'rev-skill', body: 'v1 body', evidencePassed: true })
    lifecycle.createProjectDraft(db, { projectScope: 'proj-a', skillName: 'rev-skill', body: 'v2 body', evidencePassed: true })
    lifecycle.enableDraft(db, { projectScope: 'proj-a', skillName: 'rev-skill', userApproved: true })
    expect(lifecycle.getInjectableSkills(db, 'proj-a')).toHaveLength(1)

    // Disable stops injection immediately
    lifecycle.disableDraft(db, { projectScope: 'proj-a', skillName: 'rev-skill' })
    expect(lifecycle.getInjectableSkills(db, 'proj-a')).toHaveLength(0)

    // Rollback restores v1 body cleanly as a new reviewable draft version with diff
    const rb = lifecycle.rollbackDraft(db, { projectScope: 'proj-a', skillName: 'rev-skill' })
    expect(rb.ok).toBe(true)
    expect(rb.body).toBe('v1 body')
    expect(rb.diff).toEqual({ before: 'v2 body', after: 'v1 body' })
    expect(rb.newVersion).toBe(3)
    expect(lifecycle.getInjectableSkills(db, 'proj-a')).toHaveLength(0)
  })
})
