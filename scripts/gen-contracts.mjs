#!/usr/bin/env node
/**
 * Zero-dependency cross-language contract code generator.
 *
 * Reads `shared/contracts.schema.json` and emits:
 *   - `app/shared/workbench-contracts.gen.d.ts`
 *   - `native/aether-core/src/contracts_gen.rs`
 *   - `services/aether-gateway/contracts_gen.go`
 *
 * Usage:
 *   node scripts/gen-contracts.mjs          # write generated files
 *   node scripts/gen-contracts.mjs --check  # exit 1 if any file is missing or drifted
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

const SCHEMA_PATH = path.join(repoRoot, 'shared', 'contracts.schema.json')
const OUT_TS = path.join(repoRoot, 'app', 'shared', 'workbench-contracts.gen.d.ts')
const OUT_RS = path.join(repoRoot, 'native', 'aether-core', 'src', 'contracts_gen.rs')
const OUT_GO = path.join(repoRoot, 'services', 'aether-gateway', 'contracts_gen.go')

const CHECK_MODE = process.argv.includes('--check')

/**
 * @param {string} name
 * @returns {string}
 */
function toSnakeCase(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
}

const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else',
  'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop',
  'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self',
  'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use',
  'where', 'while', 'abstract', 'become', 'box', 'do', 'final', 'macro',
  'override', 'priv', 'typeof', 'unsized', 'virtual', 'yield', 'try',
])

/**
 * @param {string} name
 * @returns {string}
 */
function toRustFieldName(name) {
  const snake = toSnakeCase(name)
  return RUST_KEYWORDS.has(snake) ? `r#${snake}` : snake
}

const GO_ACRONYMS = new Set(['id', 'url', 'ok', 'sse', 'api', 'http', 'json'])

/**
 * @param {string} name
 * @returns {string}
 */
function toGoExportedName(name) {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .split('_')
    .filter(Boolean)
  return parts
    .map((p) => {
      const lower = p.toLowerCase()
      if (GO_ACRONYMS.has(lower)) return lower.toUpperCase()
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join('')
}

/**
 * @param {any} schema
 */
function validateSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error('Schema root must be a JSON object')
  }
  if (typeof schema.schemaVersion !== 'string' || !schema.schemaVersion.trim()) {
    throw new Error('Schema must define a non-empty string schemaVersion')
  }
  if (!schema.types || typeof schema.types !== 'object' || Array.isArray(schema.types)) {
    throw new Error('Schema must define a types object')
  }
  for (const [typeName, def] of Object.entries(schema.types)) {
    if (!def || typeof def !== 'object' || !def.fields || typeof def.fields !== 'object') {
      throw new Error(`Type "${typeName}" must define a fields object`)
    }
    for (const [fieldName, spec] of Object.entries(def.fields)) {
      if (!spec || typeof spec !== 'object') {
        throw new Error(`Field "${typeName}.${fieldName}" must be an object`)
      }
      if (spec.$ref) {
        if (!Object.prototype.hasOwnProperty.call(schema.types, spec.$ref)) {
          throw new Error(`Field "${typeName}.${fieldName}" references unknown type "${spec.$ref}"`)
        }
      } else if (spec.type === 'array') {
        if (!spec.items || typeof spec.items !== 'object') {
          throw new Error(`Array field "${typeName}.${fieldName}" must define items`)
        }
        if (spec.items.$ref && !Object.prototype.hasOwnProperty.call(schema.types, spec.items.$ref)) {
          throw new Error(`Array field "${typeName}.${fieldName}" references unknown type "${spec.items.$ref}"`)
        }
      } else if (!['string', 'boolean', 'integer', 'number', 'any'].includes(spec.type)) {
        throw new Error(`Field "${typeName}.${fieldName}" has unsupported type "${spec.type}"`)
      }
    }
  }
}

/**
 * @param {any} spec
 * @returns {string}
 */
function tsType(spec) {
  if (spec.$ref) return spec.$ref
  switch (spec.type) {
    case 'string': return 'string'
    case 'boolean': return 'boolean'
    case 'integer':
    case 'number': return 'number'
    case 'any': return 'unknown'
    case 'array': {
      const inner = tsType(spec.items)
      return `${inner}[]`
    }
    default:
      throw new Error(`Unsupported TS type: ${JSON.stringify(spec)}`)
  }
}

/**
 * @param {any} spec
 * @returns {string}
 */
function rustType(spec) {
  if (spec.rustType) return spec.rustType
  if (spec.$ref) return spec.$ref
  switch (spec.type) {
    case 'string': return 'String'
    case 'boolean': return 'bool'
    case 'integer': return 'u64'
    case 'number': return 'f64'
    case 'any': return 'String' // JSON-encoded string in pure-stdlib Rust
    case 'array': return `Vec<${rustType(spec.items)}>`
    default:
      throw new Error(`Unsupported Rust type: ${JSON.stringify(spec)}`)
  }
}

/**
 * @param {any} spec
 * @returns {string}
 */
function goType(spec) {
  if (spec.goType) return spec.goType
  if (spec.$ref) return spec.$ref
  switch (spec.type) {
    case 'string': return 'string'
    case 'boolean': return 'bool'
    case 'integer': return 'int64'
    case 'number': return 'float64'
    case 'any': return 'any'
    case 'array': return `[]${goType(spec.items)}`
    default:
      throw new Error(`Unsupported Go type: ${JSON.stringify(spec)}`)
  }
}

/**
 * @param {any} schema
 * @returns {string}
 */
function emitTypeScript(schema) {
  const lines = [
    '// AUTO-GENERATED from shared/contracts.schema.json — DO NOT EDIT.',
    '// Regenerate with: node scripts/gen-contracts.mjs',
    '',
    `export declare const SCHEMA_VERSION: ${JSON.stringify(schema.schemaVersion)}`,
    '',
  ]

  for (const [typeName, def] of Object.entries(schema.types)) {
    if (def.description) {
      lines.push(`/** ${def.description} */`)
    }
    lines.push(`export interface ${typeName} {`)
    for (const [fieldName, spec] of Object.entries(def.fields)) {
      if (spec.description) {
        lines.push(`  /** ${spec.description} */`)
      }
      const opt = spec.optional ? '?' : ''
      lines.push(`  ${fieldName}${opt}: ${tsType(spec)}`)
    }
    lines.push('}')
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * @param {any} schema
 * @returns {string}
 */
function emitRust(schema) {
  const lines = [
    '// AUTO-GENERATED from shared/contracts.schema.json — DO NOT EDIT.',
    '// Regenerate with: node scripts/gen-contracts.mjs',
    '//',
    '// Pure-stdlib mirror of the cross-language wire contracts.',
    '// `any` fields are represented as JSON-encoded `String`.',
    '',
    '#[allow(dead_code)]',
    `pub const SCHEMA_VERSION: &str = ${JSON.stringify(schema.schemaVersion)};`,
    '',
  ]

  for (const [typeName, def] of Object.entries(schema.types)) {
    if (def.description) {
      lines.push(`/// ${def.description}`)
    }
    lines.push('#[allow(dead_code)]')
    lines.push('#[derive(Debug, Clone, PartialEq)]')
    lines.push(`pub struct ${typeName} {`)
    for (const [fieldName, spec] of Object.entries(def.fields)) {
      const rustField = toRustFieldName(fieldName)
      const baseType = rustType(spec)
      const fullType = spec.optional ? `Option<${baseType}>` : baseType
      const docParts = []
      if (spec.description) docParts.push(spec.description)
      if (rustField !== fieldName) docParts.push(`Wire JSON key: \`${fieldName}\`.`)
      if (spec.type === 'any') docParts.push('JSON-encoded value.')
      if (docParts.length > 0) {
        lines.push(`    /// ${docParts.join(' ')}`)
      }
      lines.push(`    pub ${rustField}: ${fullType},`)
    }
    lines.push('}')
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * @param {any} schema
 * @returns {string}
 */
function emitGo(schema) {
  const lines = [
    '// Code generated by scripts/gen-contracts.mjs from shared/contracts.schema.json. DO NOT EDIT.',
    '',
    'package main',
    '',
    `// SchemaVersion identifies the active cross-language wire contract version.`,
    `const SchemaVersion = ${JSON.stringify(schema.schemaVersion)}`,
    '',
  ]

  for (const [typeName, def] of Object.entries(schema.types)) {
    if (def.goExisting) {
      lines.push(`// ${typeName} is defined in ${def.goExisting} and kept in sync with shared/contracts.schema.json.`)
      lines.push('')
      continue
    }
    if (def.description) {
      lines.push(`// ${typeName}: ${def.description}`)
    }
    lines.push(`type ${typeName} struct {`)
    const entries = Object.entries(def.fields).map(([fieldName, spec]) => {
      const goField = toGoExportedName(fieldName)
      const gType = goType(spec)
      const tag = spec.optional ? `\`json:"${fieldName},omitempty"\`` : `\`json:"${fieldName}"\``
      return { goField, gType, tag }
    })
    const maxField = Math.max(...entries.map((e) => e.goField.length))
    const maxType = Math.max(...entries.map((e) => e.gType.length))
    for (const e of entries) {
      lines.push(`\t${e.goField.padEnd(maxField)} ${e.gType.padEnd(maxType)} ${e.tag}`)
    }
    lines.push('}')
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * Find the first differing line between expected and actual text for concise diagnostics.
 * @param {string} expected
 * @param {string} actual
 * @returns {string}
 */
function describeDiff(expected, actual) {
  const expLines = expected.split('\n')
  const actLines = actual.split('\n')
  const max = Math.max(expLines.length, actLines.length)
  for (let i = 0; i < max; i++) {
    if (expLines[i] !== actLines[i]) {
      return `first diff at line ${i + 1}:\n  expected: ${JSON.stringify(expLines[i] ?? '<EOF>')}\n  actual:   ${JSON.stringify(actLines[i] ?? '<EOF>')}`
    }
  }
  return 'content differs'
}

function main() {
  const raw = fs.readFileSync(SCHEMA_PATH, 'utf8')
  const schema = JSON.parse(raw)
  validateSchema(schema)

  const targets = [
    { path: OUT_TS, content: emitTypeScript(schema) },
    { path: OUT_RS, content: emitRust(schema) },
    { path: OUT_GO, content: emitGo(schema) },
  ]

  if (CHECK_MODE) {
    let drifted = 0
    for (const t of targets) {
      const rel = path.relative(repoRoot, t.path).replace(/\\/g, '/')
      if (!fs.existsSync(t.path)) {
        console.error(`[gen-contracts] MISSING: ${rel}`)
        drifted++
        continue
      }
      const existing = fs.readFileSync(t.path, 'utf8').replace(/\r\n/g, '\n')
      if (existing !== t.content) {
        console.error(`[gen-contracts] DRIFT: ${rel}\n${describeDiff(t.content, existing)}`)
        drifted++
      }
    }
    if (drifted > 0) {
      console.error(`[gen-contracts] FAIL — ${drifted} file(s) out of sync. Run: node scripts/gen-contracts.mjs`)
      process.exit(1)
    }
    console.log(`[gen-contracts] OK — all ${targets.length} targets match schema v${schema.schemaVersion}`)
    return
  }

  for (const t of targets) {
    fs.mkdirSync(path.dirname(t.path), { recursive: true })
    fs.writeFileSync(t.path, t.content, 'utf8')
    const rel = path.relative(repoRoot, t.path).replace(/\\/g, '/')
    console.log(`[gen-contracts] wrote ${rel} (${Buffer.byteLength(t.content, 'utf8')} bytes)`)
  }
  console.log(`[gen-contracts] Generated ${targets.length} targets from shared/contracts.schema.json (v${schema.schemaVersion})`)
}

main()
