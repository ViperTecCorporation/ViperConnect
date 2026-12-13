import { randomUUID } from 'node:crypto'
import { createSqliteStore, ensureSqliteMigrations } from '@zapo-js/store-sqlite'
import type { Config } from '../../src/services/config'
import { SessionDatabase } from '../../src/services/session_storage/database'
import { sqliteSdkConnection } from '../../src/services/session_storage/native_migration'
import { queryContactChanges, readContactObservation } from '../../src/services/session_storage/contact_changes_query'
import type { ContactChangesPage } from '../../src/services/contacts/contact_sync_types'

const phone = '5500000000001', otherPhone = '5500000000002', A = '10001@lid', B = '10002@lid', C = '10003@lid'
let db: SessionDatabase, config: Config, contacts: ReturnType<NonNullable<ReturnType<typeof createSqliteStore>['stores']>['contacts']>
let environment: NodeJS.ProcessEnv
beforeEach(async () => {
  environment = { ...process.env }; process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_SERVER_NAME = 'server_1'; delete process.env.UNOAPI_STORAGE_WORKER_ID
  db = new SessionDatabase(':memory:')
  config = { provider: 'zapo', baseStore: 'synthetic-only', sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner: 'server_1', generation: 1, state: 'active' } } as Config
  const connection = sqliteSdkConnection(db)
  await ensureSqliteMigrations(connection, ['mailbox'])
  contacts = createSqliteStore({ connection }).stores!.contacts!(phone)
})
afterEach(() => { jest.restoreAllMocks(); db.close(); process.env = environment })
const put = (jid: string, name = jid, stamp = 1000) => contacts.upsert({ jid, lid: jid, displayName: name, phoneNumber: '551199990000', lastUpdatedMs: stamp })
const page = (cursor?: string, limit = 100, now?: number) => queryContactChanges(phone, config, { ...(cursor ? { cursor } : {}), limit }, db, now)
function drain(first: ContactChangesPage) {
  const values = [...first.contacts]; let current = first
  for (let budget = 0; current.has_more && budget < 100; budget++) { current = page(current.next_cursor, 2); values.push(...current.contacts) }
  expect(current.has_more).toBe(false)
  return { values, cursor: current.next_cursor }
}

test('hydrates once from the real SDK schema; exact provider PN, presentation PN and LID remain distinct', async () => {
  await put(C); await put(A)
  const first = page(undefined, 1), next = page(first.next_cursor, 1)
  expect(first.contacts[0]).toMatchObject({ user_id: A, provider_phone_number: '551199990000', phone_number: '5511999990000', deleted: false })
  expect(first.has_more).toBe(true); expect(next.contacts[0].user_id).toBe(C); expect(next.has_more).toBe(false)
  expect(readContactObservation(phone, config, A, db).contact.version).toBe(first.contacts[0].version)
  expect(page(next.next_cursor).contacts).toEqual([])
  expect(page(next.next_cursor).session_id).toBe(first.session_id)
})

test('snapshot is fixed while same-timestamp, older-timestamp and late commits appear in the following delta', async () => {
  await put(A, 'Before A'); await put(C, 'Before C')
  const first = page(undefined, 1)
  await put(B, 'New B', 1000); await put(C, 'After C', 1); await contacts.deleteByJid(A)
  const rest = page(first.next_cursor, 1)
  expect(rest.contacts).toEqual([expect.objectContaining({ user_id: C, display_name: 'Before C', last_updated_ms: 1000 })])
  const delta = drain(page(rest.next_cursor, 1))
  expect(delta.values.map(value => [value.user_id, value.deleted, value.display_name])).toEqual([[B, false, 'New B'], [C, false, 'After C'], [A, true, undefined]])
  expect(() => readContactObservation(phone, config, A, db)).toThrow('contact_sync_not_found')
  expect(readContactObservation(phone, config, C, db).contact.last_updated_ms).toBe(1)
})

test('replay of an in-flight cursor has the same records and cannot spill into a later change window', async () => {
  const checkpoint = page().next_cursor
  await put(A); await put(B)
  const first = page(checkpoint, 1)
  await put(C)
  const rest = page(first.next_cursor, 1)
  expect(page(first.next_cursor, 1).contacts).toEqual(rest.contacts)
  expect(rest.contacts.map(x => x.user_id)).toEqual([B])
  expect(page(rest.next_cursor).contacts.map(x => x.user_id)).toEqual([C])
})

test('SDK no-op is idempotent; transaction rollback cannot publish phantom events', async () => {
  await put(A)
  const checkpoint = page().next_cursor
  await put(A)
  expect(page(checkpoint).contacts).toEqual([])
  expect(() => db.transaction(() => {
    db.run('UPDATE mailbox_contacts SET display_name=? WHERE session_id=? AND jid=?', ['Rolled back', phone, A])
    throw new Error('rollback')
  })).toThrow('rollback')
  expect(page(checkpoint).contacts).toEqual([])
  db.transaction(() => db.run('UPDATE mailbox_contacts SET display_name=?,last_updated_ms=? WHERE session_id=? AND jid=?', ['Committed late', 0, phone, A]))
  expect(page(checkpoint).contacts).toEqual([expect.objectContaining({ display_name: 'Committed late', last_updated_ms: 0 })])
})

test('delete, clear and identity moves produce storage tombstones, never a fabricated PN', async () => {
  await put(A); await put(B); const checkpoint = page().next_cursor
  db.run('UPDATE mailbox_contacts SET jid=?,lid=? WHERE session_id=? AND jid=?', [C, C, phone, A])
  await contacts.clear()
  const events = drain(page(checkpoint, 2)).values
  expect(events.some(value => value.user_id === A && value.deleted)).toBe(true)
  expect(events.some(value => value.user_id === C && !value.deleted)).toBe(true)
  expect(events.filter(value => value.deleted).map(value => value.user_id)).toEqual(expect.arrayContaining([A, B, C]))
  expect(events.filter(value => value.deleted).every(value => value.provider_phone_number === undefined)).toBe(true)
})

test('scope, generation and worker ownership fail closed; lost journal triggers force a new baseline', async () => {
  await put(A); const first = page()
  expect(() => queryContactChanges(otherPhone, config, { cursor: first.next_cursor }, db)).toThrow('contact_sync_cursor_scope_mismatch')
  const changed = { ...config, sessionStorage: { ...config.sessionStorage!, generation: 2 } }
  expect(() => queryContactChanges(phone, changed, { cursor: first.next_cursor }, db)).toThrow('contact_sync_generation_changed')
  expect(queryContactChanges(phone, changed, {}, db).session_id).not.toBe(first.session_id)
  expect(() => page()).toThrow('session_storage_generation_changed')
  expect(() => queryContactChanges(phone, { ...changed, sessionStorage: { ...changed.sessionStorage, owner: 'server_2' } }, {}, db)).toThrow('session_storage_wrong_owner')
  const current = queryContactChanges(phone, changed, {}, db)
  db.exec('DROP TRIGGER uno_contact_sync_update')
  expect(() => queryContactChanges(phone, changed, { cursor: current.next_cursor }, db)).toThrow('contact_sync_generation_changed')
})

test('expired and modified cursors error instead of silently restarting or returning empty success', async () => {
  await put(A); const now = Date.now(), first = page(undefined, 1, now)
  expect(() => page(first.next_cursor, 1, now + 86400001)).toThrow('contact_sync_cursor_expired')
  const [body, signature] = first.next_cursor.split('.')
  const modified = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), until: 0 })).toString('base64url') + '.' + signature
  expect(() => page(modified)).toThrow('contact_sync_cursor_invalid')
  expect(() => page('garbage')).toThrow('contact_sync_cursor_invalid')
  expect(() => queryContactChanges(phone, config, { limit: 201 }, db)).toThrow('contact_sync_limit_invalid')
  expect(() => readContactObservation(phone, config, '5511999990000', db)).toThrow('contact_sync_user_id_invalid')
})

test('garbage collection keeps current anchors, and physical TTL pruning emits an explicit storage tombstone', async () => {
  await put(A, 'One'); page(); await put(A, 'Two')
  db.run('UPDATE uno_contact_sync_log SET retired_at=? WHERE retired_at IS NOT NULL', [Date.now() - 8 * 86400000])
  page()
  expect(db.all('SELECT * FROM uno_contact_sync_log')).toHaveLength(1)
  expect(page().contacts[0].display_name).toBe('Two')
  const checkpoint = page().next_cursor
  db.run('INSERT INTO uno_native_expiry(domain,record_id,expires_at) VALUES(?,?,?)', ['contact', A, Date.now() - 1])
  expect(page(checkpoint).contacts).toHaveLength(0) // TTL is not a remote deletion.
  db.run('DELETE FROM mailbox_contacts WHERE session_id=? AND jid=?', [phone, A])
  expect(page(checkpoint).contacts[0]).toMatchObject({ user_id: A, deleted: true })
})

test('batch concurrency and keyset pagination include every item without OFFSET/SCAN/COUNT per page', async () => {
  await Promise.all(Array.from({ length: 220 }, (_, i) => put(`${100000 + i}@lid`, 'Synthetic', 1000)))
  const all = jest.spyOn(db, 'all'), first = page(undefined, 200), rest = page(first.next_cursor, 200)
  expect(first.contacts).toHaveLength(200); expect(rest.contacts).toHaveLength(20)
  expect(new Set([...first.contacts, ...rest.contacts].map(x => x.user_id)).size).toBe(220)
  expect(all.mock.calls.every(([sql]) => !/\b(?:OFFSET|SCAN|COUNT)\s*\(?/i.test(sql))).toBe(true)
  expect(db.all('EXPLAIN QUERY PLAN SELECT * FROM uno_contact_sync_log WHERE session_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?', [phone, 0, 1000, 200]).map(x => x.detail).join(' ')).toMatch(/INDEX uno_contact_sync_sequence/)
})

test('unknown schema, provider, operation state and corrupt records are explicit errors', async () => {
  expect(() => queryContactChanges(phone, { ...config, provider: 'baileys' }, {}, db)).toThrow('contact_sync_requires_zapo')
  expect(() => queryContactChanges(phone, { ...config, sessionStorage: undefined }, {}, db)).toThrow('contact_sync_requires_sqlite')
  expect(() => queryContactChanges(phone, { ...config, sessionStorage: { ...config.sessionStorage!, state: 'restoring' } }, {}, db)).toThrow('session_storage_operation_in_progress')
  await put(A); page()
  db.run('UPDATE mailbox_contacts SET phone_number=? WHERE session_id=? AND jid=?', ['not-a-phone', phone, A])
  expect(() => page()).toThrow('contact_sync_record_invalid')
  db.exec('DROP TABLE mailbox_contacts')
  expect(() => page()).toThrow('contact_sync_store_not_ready')
})
