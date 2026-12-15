import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Config } from '../config'
import { SendError } from '../send_error'
import { openSessionDatabase, type SessionDatabase } from './database'
import { assertLocalStorageOwner } from './routing'
import { ensureContactJournal, pruneContactJournal, type ContactJournalState } from './contact_changes_journal'
import { normalizeContactPhoneNumber } from '../zapo/zapo_contact_phone'
import type { ContactChangesPage, ContactSyncItem, ContactSyncQuery, ContactSyncRead } from '../contacts/contact_sync_types'

const DAY = 86400000
type Cursor = { v: 1; phone: string; sid: string; phase: 'snapshot' | 'changes' | 'poll'; after: string | number; until: number; expires: number }
const fail = (status: number, code: string): never => { throw new SendError(status, code) }
const sequence = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const mac = (state: ContactJournalState, value: string) => createHmac('sha256', state.secret).update(value).digest('base64url')
const encode = (state: ContactJournalState, cursor: Cursor) => {
  const value = Buffer.from(JSON.stringify(cursor)).toString('base64url')
  return `${value}.${mac(state, value)}`
}

function decode(state: ContactJournalState, phone: string, value: string, now: number): Cursor {
  if (typeof value !== 'string' || value.length > 2048) return fail(400, 'contact_sync_cursor_invalid')
  const [body, signature, extra] = value.split('.')
  let parsed: Cursor
  try { parsed = JSON.parse(Buffer.from(body, 'base64url').toString()) } catch { return fail(400, 'contact_sync_cursor_invalid') }
  if (!parsed || parsed.v !== 1 || parsed.phone !== phone) return fail(400, 'contact_sync_cursor_scope_mismatch')
  if (typeof parsed.sid !== 'string' || parsed.sid !== state.id) return fail(410, 'contact_sync_generation_changed')
  if (extra !== undefined || !signature || !/^[A-Za-z0-9_-]+$/.test(body || '') || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return fail(400, 'contact_sync_cursor_invalid')
  const expected = Buffer.from(mac(state, body)), supplied = Buffer.from(signature)
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return fail(400, 'contact_sync_cursor_invalid')
  if (!['snapshot', 'changes', 'poll'].includes(parsed.phase) || !sequence(parsed.until) || !sequence(parsed.expires)
    || (parsed.phase === 'snapshot' ? typeof parsed.after !== 'string' || parsed.after.length > 34
      : !sequence(parsed.after) || parsed.after > parsed.until)) return fail(400, 'contact_sync_cursor_invalid')
  if (parsed.expires <= now) return fail(410, 'contact_sync_cursor_expired')
  return parsed
}

function item(state: ContactJournalState, row: any): ContactSyncItem {
  if (!/^\d{1,30}@lid$/.test(row.jid) || !sequence(row.seq) || !sequence(row.last_updated_ms)) return fail(503, 'contact_sync_record_invalid')
  const result: ContactSyncItem = { user_id: row.jid, last_updated_ms: row.last_updated_ms, deleted: !!row.deleted,
    version: mac(state, JSON.stringify([state.id, row.seq, row.jid])) }
  if (result.deleted) return result
  const pn = row.phone_number
  if (pn !== null && pn !== '' && (typeof pn !== 'string' || !/^\d{7,15}(?:@s\.whatsapp\.net)?$/.test(pn))) return fail(503, 'contact_sync_record_invalid')
  if (pn) { result.provider_phone_number = pn.replace(/@s\.whatsapp\.net$/, ''); result.phone_number = normalizeContactPhoneNumber(result.provider_phone_number) }
  for (const [source, target, maximum] of [['display_name', 'display_name', 256], ['push_name', 'push_name', 256], ['username', 'username', 64]] as const) {
    if (row[source] !== null && typeof row[source] !== 'string') return fail(503, 'contact_sync_record_invalid')
    if (row[source]) result[target] = row[source].slice(0, maximum)
  }
  return result
}

function context(phone: string, config: Config, database?: SessionDatabase) {
  if (config.provider !== 'zapo') return fail(409, 'contact_sync_requires_zapo')
  if (config.sessionStorage?.backend !== 'sqlite') return fail(501, 'contact_sync_requires_sqlite')
  assertLocalStorageOwner(config)
  if (['migrating', 'restoring', 'deleting'].includes(config.sessionStorage.state)) return fail(409, 'session_storage_operation_in_progress')
  const db = database || openSessionDatabase(phone, config)
  const scope = JSON.stringify([phone, config.sessionStorage.storageId, config.sessionStorage.owner, config.sessionStorage.generation])
  const state = ensureContactJournal(db, phone, scope)
  return { db, state }
}

/** Stable snapshot followed by append-only change windows, both keyset indexed. */
export function queryContactChanges(phone: string, config: Config, query: ContactSyncQuery = {}, database?: SessionDatabase, now = Date.now()): ContactChangesPage {
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => !['cursor', 'limit'].includes(key))) return fail(400, 'contact_sync_query_invalid')
  const limit = query.limit ?? 100
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return fail(400, 'contact_sync_limit_invalid')
  if (query.cursor !== undefined && (!query.cursor || typeof query.cursor !== 'string')) return fail(400, 'contact_sync_cursor_invalid')
  const { db, state } = context(phone, config, database)
  return db.transaction(() => {
    const high = Number(db.get('SELECT MAX(seq) value FROM uno_contact_sync_log WHERE session_id=?', [phone])?.value || 0)
    if (!sequence(high)) return fail(503, 'contact_sync_sequence_invalid')
    let cursor: Cursor = query.cursor ? decode(state, phone, query.cursor, now)
      : { v: 1, phone, sid: state.id, phase: 'snapshot', after: '', until: high, expires: now + DAY }
    if (cursor.until > high) return fail(410, 'contact_sync_generation_changed')
    if (cursor.phase === 'poll') cursor = { ...cursor, phase: 'changes', until: high, expires: now + DAY }
    const rows = cursor.phase === 'snapshot'
      ? db.all(`SELECT j.* FROM (SELECT jid,MAX(seq) seq FROM uno_contact_sync_log WHERE session_id=? AND jid>? AND seq<=?
          GROUP BY jid ORDER BY jid LIMIT ?) p JOIN uno_contact_sync_log j ON j.seq=p.seq ORDER BY j.jid`, [phone, cursor.after, cursor.until, limit + 1])
      : db.all('SELECT * FROM uno_contact_sync_log WHERE session_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?', [phone, cursor.after, cursor.until, limit + 1])
    const selected = rows.slice(0, limit), more = rows.length > limit
    const next: Cursor = more ? { ...cursor, after: cursor.phase === 'snapshot' ? selected.at(-1)!.jid : selected.at(-1)!.seq }
      : { ...cursor, phase: 'poll', after: cursor.until, expires: now + DAY }
    const contacts = selected.map(row => item(state, row))
    pruneContactJournal(db, now)
    return { schema_version: 1, session_id: state.id, contacts, has_more: more, next_cursor: encode(state, next) }
  })
}

export function readContactObservation(phone: string, config: Config, userId: string, database?: SessionDatabase): ContactSyncRead {
  if (typeof userId !== 'string' || !/^\d{1,30}@lid$/.test(userId)) return fail(400, 'contact_sync_user_id_invalid')
  const { db, state } = context(phone, config, database)
  const row = db.get('SELECT * FROM uno_contact_sync_log WHERE session_id=? AND jid=? ORDER BY seq DESC LIMIT 1', [phone, userId])
  if (!row || row.deleted) return fail(404, 'contact_sync_not_found')
  return { schema_version: 1, session_id: state.id, contact: item(state, row) }
}
