'use strict'

// Reference-counted sleep prevention while an agent turn or background task runs.
// Uses Electron's `prevent-app-suspension` mode (inspired by Alma): keeps CPU and
// network active so streaming turns don't stall mid-flight, while still allowing
// the display to turn off and a laptop lid close to sleep the machine.

let _backend = null
let _backendResolved = false
let _blockerId = null
let _activeReasons = new Map()
let _nextToken = 1

function _resolveBackend() {
  if (_backendResolved) return _backend
  _backendResolved = true
  try {
    const electron = require('electron')
    if (electron && electron.powerSaveBlocker && typeof electron.powerSaveBlocker.start === 'function') {
      _backend = electron.powerSaveBlocker
      return _backend
    }
  } catch {}
  _backend = null
  return null
}

function _startIfNeeded() {
  if (_blockerId !== null) return
  const psb = _resolveBackend()
  if (!psb) return
  try {
    _blockerId = psb.start('prevent-app-suspension')
  } catch {
    _blockerId = null
  }
}

function _stopIfIdle() {
  if (_activeReasons.size > 0 || _blockerId === null) return
  const id = _blockerId
  _blockerId = null
  const psb = _resolveBackend()
  if (!psb) return
  try {
    if (typeof psb.isStarted !== 'function' || psb.isStarted(id)) {
      psb.stop(id)
    }
  } catch {}
}

/**
 * Acquire a sleep-prevention hold and return an idempotent release function.
 * Safe to call repeatedly and safe outside Electron (becomes a no-op).
 */
function acquire(reason = 'active-work') {
  const token = _nextToken++
  _activeReasons.set(token, String(reason || 'active-work'))
  _startIfNeeded()
  let released = false
  return () => {
    if (released) return
    released = true
    _activeReasons.delete(token)
    _stopIfIdle()
  }
}

function releaseAll() {
  _activeReasons.clear()
  _stopIfIdle()
}

function isActive() {
  return _blockerId !== null
}

function activeCount() {
  return _activeReasons.size
}

function _setBackendForTest(mock) {
  releaseAll()
  _backend = mock === undefined ? null : mock
  _backendResolved = mock !== undefined
  _activeReasons = new Map()
  _blockerId = null
}

module.exports = {
  acquire,
  releaseAll,
  isActive,
  activeCount,
  _setBackendForTest,
}
