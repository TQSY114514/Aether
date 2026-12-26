'use strict'

/**
 * Language Pack Registry — single source of truth for workspace language
 * detection, toolchain commands, LSP metadata, sandbox/trust policies,
 * symbol extractor mapping, and concise prompt hints.
 *
 * Strictly zero-dependency, Electron-free plain CommonJS.
 */

const path = require('path')

const nodePack = require('./packs/node')
const pythonPack = require('./packs/python')
const goPack = require('./packs/go')
const rustPack = require('./packs/rust')
const javaPack = require('./packs/java-kotlin')
const cppPack = require('./packs/cpp')
const csharpPack = require('./packs/csharp')
const rubyPack = require('./packs/ruby')
const phpPack = require('./packs/php')

const PACKS = Object.freeze([
  nodePack,
  pythonPack,
  goPack,
  rustPack,
  javaPack,
  cppPack,
  csharpPack,
  rubyPack,
  phpPack,
])

const PACK_BY_ID = new Map(PACKS.map((p) => [p.id, p]))

const EXT_TO_PACK = new Map()
for (const pack of PACKS) {
  for (const ext of pack.extensions || []) {
    EXT_TO_PACK.set(ext.toLowerCase(), pack)
  }
}

const MANIFEST_TO_PACK = new Map()
const MANIFEST_EXT_TO_PACK = new Map()
for (const pack of PACKS) {
  for (const manifest of pack.manifests || []) {
    if (!MANIFEST_TO_PACK.has(manifest)) {
      MANIFEST_TO_PACK.set(manifest, pack)
    }
  }
  for (const ext of pack.manifestExtensions || []) {
    const low = ext.toLowerCase()
    if (!MANIFEST_EXT_TO_PACK.has(low)) {
      MANIFEST_EXT_TO_PACK.set(low, pack)
    }
  }
}

/**
 * @returns {ReadonlyArray<object>} All registered language packs.
 */
function listPacks() {
  return PACKS
}

/**
 * @param {string} id - Language pack id (e.g. 'node', 'python', 'go', 'rust', 'java').
 * @returns {object | null}
 */
function getPack(id) {
  if (!id || typeof id !== 'string') return null
  return PACK_BY_ID.get(id.toLowerCase()) || null
}

/**
 * Resolve a language pack from a file path or extension (e.g. 'foo.py' or '.py').
 * @param {string} fileOrExt
 * @returns {object | null}
 */
function getPackByExtension(fileOrExt) {
  if (!fileOrExt || typeof fileOrExt !== 'string') return null
  const lower = fileOrExt.toLowerCase()
  const ext = lower.startsWith('.') && !lower.includes('/') && !lower.includes('\\')
    ? lower
    : path.extname(lower)
  if (!ext) return null
  return EXT_TO_PACK.get(ext) || null
}

/**
 * @param {string} fileName - Manifest filename (e.g. 'Cargo.toml', 'go.mod').
 * @returns {object | null}
 */
function getPackByManifest(fileName) {
  if (!fileName || typeof fileName !== 'string') return null
  const base = path.basename(fileName)
  return MANIFEST_TO_PACK.get(base) || MANIFEST_EXT_TO_PACK.get(path.extname(base).toLowerCase()) || null
}

/**
 * @returns {string[]} Aggregated sandbox allowlist entries across all packs.
 */
function getAllSandboxAllow() {
  const out = new Set()
  for (const pack of PACKS) {
    for (const cmd of pack.sandbox?.allow || []) {
      out.add(cmd)
    }
  }
  return Array.from(out)
}

/**
 * @returns {Record<string, { subcommandPrefix: string[], allowedTargets: string[] }>}
 */
function getAllWrappers() {
  /** @type {Record<string, { subcommandPrefix: string[], allowedTargets: string[] }>} */
  const out = {}
  for (const pack of PACKS) {
    const wrappers = pack.sandbox?.wrappers
    if (!wrappers) continue
    for (const [cmd, rule] of Object.entries(wrappers)) {
      if (!out[cmd]) {
        out[cmd] = {
          subcommandPrefix: Array.from(new Set(rule.subcommandPrefix || [])),
          allowedTargets: Array.from(new Set(rule.allowedTargets || [])),
        }
      } else {
        out[cmd] = {
          subcommandPrefix: Array.from(new Set([...out[cmd].subcommandPrefix, ...(rule.subcommandPrefix || [])])),
          allowedTargets: Array.from(new Set([...out[cmd].allowedTargets, ...(rule.allowedTargets || [])])),
        }
      }
    }
  }
  return out
}

/**
 * @returns {Array<{ re: RegExp, msg: string, packId: string, commands: string[] }>}
 */
function getAllDangerousPatterns() {
  const out = []
  for (const pack of PACKS) {
    const cmds = Array.from(new Set((pack.sandbox?.allow || []).map((c) => String(c).toLowerCase())))
    for (const entry of pack.sandbox?.dangerous || []) {
      out.push({ ...entry, packId: pack.id, commands: entry.commands || cmds })
    }
  }
  return out
}

/**
 * @returns {RegExp[]} Aggregated benign command regexes from all packs.
 */
function getAllBenignPatterns() {
  const out = []
  for (const pack of PACKS) {
    for (const re of pack.trust?.benignPatterns || []) {
      out.push(re)
    }
  }
  return out
}

/**
 * @returns {Record<string, string>} Merged extension -> LSP languageId map.
 */
function getAllLspLanguageIds() {
  /** @type {Record<string, string>} */
  const out = {}
  for (const pack of PACKS) {
    Object.assign(out, pack.lsp?.languageIds || {})
  }
  return out
}

/**
 * @returns {Record<string, Array<{ command: string, args: string[], installHint?: string }>>}
 */
function getAllLspCandidates() {
  /** @type {Record<string, Array<{ command: string, args: string[], installHint?: string }>>} */
  const out = {}
  for (const pack of PACKS) {
    const servers = pack.lsp?.servers
    if (servers && servers.length > 0) {
      out[pack.id] = servers.slice()
    }
  }
  return out
}

/**
 * @returns {string[]} Aggregated install command prefixes across all packs.
 */
function getAllInstallPrefixes() {
  const out = new Set()
  for (const pack of PACKS) {
    for (const prefix of pack.capability?.installPrefixes || []) {
      out.add(prefix)
    }
  }
  return Array.from(out)
}

/**
 * @returns {string[]} Aggregated test runner keys for approval presets.
 */
function getAllTestRunnerKeys() {
  const out = new Set()
  for (const pack of PACKS) {
    for (const key of pack.capability?.testRunnerKeys || []) {
      out.add(key)
    }
  }
  return Array.from(out)
}

module.exports = {
  listPacks,
  getPack,
  getPackByExtension,
  getPackByManifest,
  getAllSandboxAllow,
  getAllWrappers,
  getAllDangerousPatterns,
  getAllBenignPatterns,
  getAllLspLanguageIds,
  getAllLspCandidates,
  getAllInstallPrefixes,
  getAllTestRunnerKeys,
}
