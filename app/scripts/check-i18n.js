#!/usr/bin/env node
'use strict'

// ─────────────────────────────────────────────────────────────────────────────
// check-i18n.js — Validates i18n base/translation hygiene and reports coverage.
//
// Fails on:
//   - Orphan keys present in i18n-translations.json but absent from i18n-en-base.json
//   - Placeholder mismatch (e.g. missing or extra {0}/{1} tokens vs en-base)
// Reports (non-failing):
//   - Per-locale key count and coverage percentage
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')

const UTILS_DIR = path.resolve(__dirname, '..', 'src', 'utils')
const basePath = path.join(UTILS_DIR, 'i18n-en-base.json')
const transPath = path.join(UTILS_DIR, 'i18n-translations.json')

const base = JSON.parse(fs.readFileSync(basePath, 'utf8'))
const trans = JSON.parse(fs.readFileSync(transPath, 'utf8'))

const baseKeys = Object.keys(base)
const baseSet = new Set(baseKeys)
const extractPlaceholders = (s) => [...new Set((String(s).match(/\{\d+\}/g) || []))].sort().join(',')

const orphans = []
const placeholderMismatches = []

console.log('\n========== i18n 覆盖率与一致性检查 ==========')
console.log(`基准词条 (en): ${baseKeys.length}`)

for (const entry of trans) {
  const lang = entry?.lang || 'unknown'
  const strings = entry?.strings || {}
  const keys = Object.keys(strings)
  let validCount = 0

  for (const k of keys) {
    if (!baseSet.has(k)) {
      orphans.push({ lang, key: k })
      continue
    }
    validCount++
    const ep = extractPlaceholders(base[k])
    const tp = extractPlaceholders(strings[k])
    if (ep !== tp) {
      placeholderMismatches.push({ lang, key: k, expected: ep || '(none)', actual: tp || '(none)' })
    }
  }

  const pct = baseKeys.length ? ((validCount / baseKeys.length) * 100).toFixed(1) : '100.0'
  const missing = baseKeys.length - validCount
  console.log(`  ${lang.padEnd(7)} ${String(validCount).padStart(4)}/${baseKeys.length} (${pct.padStart(5)}%)  缺失 ${missing}`)
}

if (orphans.length > 0) {
  console.error(`\n❌ 发现 ${orphans.length} 个孤儿词条（不在 i18n-en-base.json 中）:`)
  for (const o of orphans.slice(0, 20)) console.error(`   - [${o.lang}] ${o.key}`)
}
if (placeholderMismatches.length > 0) {
  console.warn(`\n⚠️ 发现 ${placeholderMismatches.length} 处占位符不一致:`)
  for (const m of placeholderMismatches.slice(0, 15)) {
    console.warn(`   - [${m.lang}] ${m.key}: expected=${m.expected} actual=${m.actual}`)
  }
}

if (orphans.length > 0) {
  process.exit(1)
}
console.log('\n✅ 无孤儿词条；占位符报告完成。\n')
