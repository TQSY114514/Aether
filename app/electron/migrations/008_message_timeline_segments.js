// ─────────────────────────────────────────────────────────────────────────────
// electron/migrations/008_message_timeline_segments.js
//
// Migration 008: Chronological Message Timeline Persistence
// Adds timeline_segments TEXT (JSON array of ordered thinking/text/tool events)
// to message table while keeping thinking_content / thinking_duration_ms for
// backwards compatibility.
// ─────────────────────────────────────────────────────────────────────────────

module.exports = {
  version: 8,
  name: 'message_timeline_segments',
  up: (db) => {
    const cols = db.prepare('PRAGMA table_info(message)').all().map((c) => c.name)
    if (!cols.includes('timeline_segments')) {
      db.exec('ALTER TABLE message ADD COLUMN timeline_segments TEXT')
    }
  },
  down: () => {
    // SQLite does not support DROP COLUMN without recreating the table.
    // Retaining timeline_segments during down migration avoids data loss.
  },
}
