import { randomBytes, randomUUID } from 'node:crypto'
import type { SessionDatabase } from './database'
import { SendError } from '../send_error'

export type ContactJournalState = { scope: string; id: string; secret: string }
const names = ['uno_contact_sync_insert', 'uno_contact_sync_update', 'uno_contact_sync_move', 'uno_contact_sync_delete']
const canonical = (side: string) => `length(${side}.jid) BETWEEN 5 AND 34 AND substr(${side}.jid,-4)='@lid' AND substr(${side}.jid,1,length(${side}.jid)-4) NOT GLOB '*[^0-9]*'`
const time = "CAST(strftime('%s','now') AS INTEGER)*1000"
const retire = (side: string) => `UPDATE uno_contact_sync_log SET retired_at=${time} WHERE session_id=${side}.session_id AND jid=${side}.jid AND retired_at IS NULL;`
const append = (side: string, deleted: boolean) => `INSERT INTO uno_contact_sync_log(session_id,jid,deleted,phone_number,display_name,push_name,username,last_updated_ms)
  VALUES(${side}.session_id,${side}.jid,${deleted ? 1 : 0},${deleted ? 'NULL,NULL,NULL,NULL' : `${side}.phone_number,${side}.display_name,${side}.push_name,${side}.username`},${side}.last_updated_ms);`

/** The journal and SDK contact row commit/rollback together. No timestamp cursor,
 * callback race, separate Redis write or network side effect. Lazy baseline is
 * seeded exactly once per storage incarnation, under BEGIN IMMEDIATE. */
export function ensureContactJournal(db: SessionDatabase, phone: string, scope: string): ContactJournalState {
  return db.transaction(() => {
    if (!db.get("SELECT 1 found FROM sqlite_master WHERE type='table' AND name='mailbox_contacts'")) throw new SendError(503, 'contact_sync_store_not_ready')
    const columns = new Set(db.all('PRAGMA table_info(mailbox_contacts)').map(row => row.name))
    if (['session_id', 'jid', 'phone_number', 'display_name', 'push_name', 'username', 'last_updated_ms'].some(name => !columns.has(name))) {
      throw new SendError(503, 'contact_sync_schema_incompatible')
    }
    const installed = db.all(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${names.map(() => '?').join(',')})`, names).length === names.length
    db.exec(`CREATE TABLE IF NOT EXISTS uno_contact_sync_meta(session_id TEXT PRIMARY KEY,scope TEXT NOT NULL,id TEXT NOT NULL,secret TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS uno_contact_sync_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,jid TEXT NOT NULL,deleted INTEGER NOT NULL,
        phone_number TEXT,display_name TEXT,push_name TEXT,username TEXT,last_updated_ms INTEGER NOT NULL,retired_at INTEGER);
      CREATE INDEX IF NOT EXISTS uno_contact_sync_sequence ON uno_contact_sync_log(session_id,seq);
      CREATE INDEX IF NOT EXISTS uno_contact_sync_identity ON uno_contact_sync_log(session_id,jid,seq DESC);
      CREATE INDEX IF NOT EXISTS uno_contact_sync_current ON uno_contact_sync_log(session_id,jid) WHERE retired_at IS NULL;
      CREATE INDEX IF NOT EXISTS uno_contact_sync_gc ON uno_contact_sync_log(retired_at) WHERE retired_at IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS uno_contact_sync_insert AFTER INSERT ON mailbox_contacts
        WHEN ${canonical('NEW')} AND EXISTS(SELECT 1 FROM uno_contact_sync_meta WHERE session_id=NEW.session_id)
        BEGIN ${retire('NEW')} ${append('NEW', false)} END;
      CREATE TRIGGER IF NOT EXISTS uno_contact_sync_update AFTER UPDATE ON mailbox_contacts
        WHEN ${canonical('NEW')} AND EXISTS(SELECT 1 FROM uno_contact_sync_meta WHERE session_id=NEW.session_id)
          AND (OLD.session_id IS NOT NEW.session_id OR OLD.jid IS NOT NEW.jid OR OLD.phone_number IS NOT NEW.phone_number
            OR OLD.display_name IS NOT NEW.display_name OR OLD.push_name IS NOT NEW.push_name OR OLD.username IS NOT NEW.username
            OR OLD.last_updated_ms IS NOT NEW.last_updated_ms)
        BEGIN ${retire('NEW')} ${append('NEW', false)} END;
      CREATE TRIGGER IF NOT EXISTS uno_contact_sync_move AFTER UPDATE ON mailbox_contacts
        WHEN ${canonical('OLD')} AND (OLD.session_id IS NOT NEW.session_id OR OLD.jid IS NOT NEW.jid)
          AND EXISTS(SELECT 1 FROM uno_contact_sync_meta WHERE session_id=OLD.session_id)
        BEGIN ${retire('OLD')} ${append('OLD', true)} END;
      CREATE TRIGGER IF NOT EXISTS uno_contact_sync_delete AFTER DELETE ON mailbox_contacts
        WHEN ${canonical('OLD')} AND EXISTS(SELECT 1 FROM uno_contact_sync_meta WHERE session_id=OLD.session_id)
        BEGIN ${retire('OLD')} ${append('OLD', true)} END;`)
    const old = db.get<ContactJournalState>('SELECT scope,id,secret FROM uno_contact_sync_meta WHERE session_id=?', [phone])
    if (old?.scope === scope && installed) {
      if (!/^[a-f0-9-]{36}$/i.test(old.id) || !/^[a-f0-9]{64}$/i.test(old.secret)) throw new SendError(503, 'contact_sync_state_invalid')
      return old
    }
    if (old && old.scope !== scope) {
      let previous: unknown[], requested: unknown[]
      try { previous = JSON.parse(old.scope); requested = JSON.parse(scope) }
      catch { throw new SendError(503, 'contact_sync_state_invalid') }
      // A delayed callback on the same physical storage must never rotate the
      // journal backwards after a newer owner/generation has already used it.
      // Different storageId is a supported restore into a fresh destination.
      if (previous?.[0] === requested?.[0] && previous?.[1] === requested?.[1]
        && typeof previous?.[3] === 'number' && typeof requested?.[3] === 'number' && previous[3] > requested[3]) {
        throw new SendError(409, 'session_storage_generation_changed')
      }
    }
    const state = { scope, id: randomUUID(), secret: randomBytes(32).toString('hex') }
    db.run('DELETE FROM uno_contact_sync_log WHERE session_id=?', [phone])
    db.run('INSERT INTO uno_contact_sync_meta(session_id,scope,id,secret) VALUES(?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET scope=excluded.scope,id=excluded.id,secret=excluded.secret', [phone, scope, state.id, state.secret])
    db.run(`INSERT INTO uno_contact_sync_log(session_id,jid,deleted,phone_number,display_name,push_name,username,last_updated_ms)
      SELECT c.session_id,c.jid,0,c.phone_number,c.display_name,c.push_name,c.username,c.last_updated_ms FROM mailbox_contacts c
      WHERE c.session_id=? AND ${canonical('c')} ORDER BY c.jid`, [phone])
    return state
  })
}

export function pruneContactJournal(db: SessionDatabase, now: number) {
  // Current anchors (retired_at IS NULL), including tombstones, are retained.
  // Superseded anchors live longer than every valid snapshot/cursor.
  return db.run('DELETE FROM uno_contact_sync_log WHERE seq IN (SELECT seq FROM uno_contact_sync_log WHERE retired_at<? ORDER BY retired_at LIMIT 1000)', [now - 7 * 86400000]).changes
}
