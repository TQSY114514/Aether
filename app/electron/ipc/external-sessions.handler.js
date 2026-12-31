'use strict'

const { listExternalSessions, readExternalSession } = require('../externalSessions')

function registerExternalSessionsHandlers(ipcMain) {
  ipcMain.handle('external-sessions:list', (_e, opts = {}) => {
    const limit = opts && typeof opts === 'object' ? opts.limit : undefined
    return listExternalSessions({ limit })
  })

  ipcMain.handle('external-sessions:read', (_e, opts = {}) => {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
      return { ok: false, error: 'invalid options', messages: [] }
    }
    return readExternalSession({
      filePath: opts.path,
      tailCount: opts.tailCount,
    })
  })
}

module.exports = { registerExternalSessionsHandlers }
