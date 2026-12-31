'use strict'

const { listExternalSessions, readExternalSession } = require('../externalSessions')

const MAX_TOKEN_LENGTH = 128

function registerExternalSessionsHandlers(ipcMain) {
  ipcMain.handle('external-sessions:list', async (_e, opts = {}) => {
    const limit = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts.limit : undefined
    return listExternalSessions({ limit })
  })

  ipcMain.handle('external-sessions:read', (_e, opts = {}) => {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      return { ok: false, error: 'invalid options', messages: [] }
    }
    const token = typeof opts.token === 'string' && opts.token.length > 0 && opts.token.length <= MAX_TOKEN_LENGTH
      ? opts.token
      : null
    if (!token) {
      return { ok: false, error: 'invalid session token', messages: [] }
    }
    return readExternalSession({
      token,
      tailCount: opts.tailCount,
    })
  })
}

module.exports = { registerExternalSessionsHandlers }
