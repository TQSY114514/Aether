import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const require = createRequire(import.meta.url)

const repoRoot = path.resolve(__dirname, '..', '..')
const schemaPath = path.join(repoRoot, 'shared', 'contracts.schema.json')
const genScript = path.join(repoRoot, 'scripts', 'gen-contracts.mjs')
const outTs = path.join(repoRoot, 'app', 'shared', 'workbench-contracts.gen.d.ts')
const outRs = path.join(repoRoot, 'native', 'aether-core', 'src', 'contracts_gen.rs')
const outGo = path.join(repoRoot, 'services', 'aether-gateway', 'contracts_gen.go')

const goGateway = require('../electron/native/goGateway')

describe('Cross-language contract codegen', () => {
  it('passes gen-contracts.mjs --check drift gate', () => {
    const out = execFileSync(process.execPath, [genScript, '--check'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
    expect(out).toContain('OK')
  })

  it('generates all 3 targets sharing the exact schemaVersion', () => {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
    const version = schema.schemaVersion
    expect(typeof version).toBe('string')
    expect(version.length).toBeGreaterThan(0)

    expect(fs.existsSync(outTs)).toBe(true)
    expect(fs.existsSync(outRs)).toBe(true)
    expect(fs.existsSync(outGo)).toBe(true)

    const tsText = fs.readFileSync(outTs, 'utf8')
    const rsText = fs.readFileSync(outRs, 'utf8')
    const goText = fs.readFileSync(outGo, 'utf8')

    expect(tsText).toContain(`export declare const SCHEMA_VERSION: "${version}"`)
    expect(rsText).toContain(`pub const SCHEMA_VERSION: &str = "${version}";`)
    expect(goText).toContain(`const SchemaVersion = "${version}"`)

    const requiredTypes = [
      'PingResponse',
      'WalkFileEntry',
      'WalkResult',
      'GrepMatch',
      'GrepResult',
      'SecretFinding',
      'SecretsResult',
      'TokensResult',
      'PredictResult',
      'GatewayHealthz',
      'GatewayStatus',
      'GatewayEvent',
      'BroadcastRequest',
    ]
    for (const name of requiredTypes) {
      expect(tsText).toContain(`export interface ${name}`)
      expect(rsText).toContain(`pub struct ${name}`)
      if (name === 'GatewayEvent') {
        expect(goText).toContain('GatewayEvent is defined in events.go')
      } else {
        expect(goText).toContain(`type ${name} struct`)
      }
    }
  })

  it('exports getStatus and broadcastEvent from goGateway.js', () => {
    expect(typeof goGateway.getStatus).toBe('function')
    expect(typeof goGateway.broadcastEvent).toBe('function')
    expect(typeof goGateway.startGateway).toBe('function')
  })

  it.skipIf(!goGateway.isGatewayAvailable())(
    'talks to /v1/status and /v1/broadcast on the live Go gateway sidecar',
    async () => {
      const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
      const token = 'contracts-gen-test-token'
      const handle = await goGateway.startGateway({ token })
      try {
        await expect(goGateway.getStatus(handle.url)).rejects.toThrow(/401/)
        await expect(goGateway.broadcastEvent(handle.url, { type: 'test', data: {} })).rejects.toThrow(/401/)

        const initial = await handle.status()
        expect(initial.ok).toBe(true)
        expect(initial.schemaVersion).toBe(schema.schemaVersion)
        expect(initial.eventsPublished).toBe(0)

        const ack = await handle.broadcast({
          type: 'contract.ping',
          id: 'c-1',
          data: { ok: true, api_key: 'should-be-redacted' },
        })
        expect(ack.ok).toBe(true)
        expect(ack.id).toBe('c-1')

        const after = await goGateway.getStatus(handle, token)
        expect(after.eventsPublished).toBe(1)
      } finally {
        await handle.stop()
      }
    }
  )
})
