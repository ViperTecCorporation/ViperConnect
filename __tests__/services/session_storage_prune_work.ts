import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createSqliteStore } from '@zapo-js/store-sqlite'
import type { Config } from '../../src/services/config'
import { closeAllSessionDatabases, openSessionDatabase } from '../../src/services/session_storage/database'
import { sqliteSdkConnection } from '../../src/services/session_storage/native_migration'
import { decorateSqliteBackend, pruneSqliteNativeMailboxPass } from '../../src/services/session_storage/native_backend'
import { maintainSessionSqlite } from '../../src/services/session_storage/maintenance'

const phone = '999123456789', foreign = '999987654321'
let directory: string, config: Config, previous: NodeJS.ProcessEnv
beforeEach(() => {
  previous = { ...process.env }; process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_SERVER_NAME = 'synthetic_owner'; delete process.env.UNOAPI_STORAGE_WORKER_ID
  directory = mkdtempSync(join(tmpdir(), 'sqlite-prune-work-'))
  config = { baseStore: directory, sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner: 'synthetic_owner', generation: 1, state: 'offline', fixture: true } } as Config
  openSessionDatabase(phone, config, { create: true })
})
afterEach(() => { closeAllSessionDatabases(); process.env = previous; rmSync(directory, { recursive: true, force: true }) })

test('scope filtering cannot turn a ten-candidate no-op into an unbounded protected-key scan', () => {
  const db = openSessionDatabase(phone, config)
  db.exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<300)
    INSERT INTO uno_kv SELECT 'unoapi:zapo:auth:${phone}:'||printf('%04d',i),X'01','raw',1 FROM n`)
  db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-id:${phone}:later`, Buffer.from('eligible'), 'raw', 1])
  let examined = 0, deleted = 0
  for (let pass = 0; pass < 40; pass++) {
    const result = db.pruneExpiredPass(100, 10, phone, 1)
    expect(result.examined).toBeLessThanOrEqual(10); expect(result.deleted).toBeLessThanOrEqual(result.examined)
    examined += result.examined; deleted += result.deleted
    if (deleted) break
  }
  expect(examined).toBeGreaterThan(300)
  expect(deleted).toBe(1)
  expect(db.get('SELECT COUNT(*) AS n FROM uno_kv')?.n).toBe(300)
  const plan = db.all('EXPLAIN QUERY PLAN SELECT rowid,key,expires_at FROM uno_kv INDEXED BY uno_kv_expiry WHERE expires_at=? AND rowid>? ORDER BY rowid LIMIT ?', [1, 100, 10]).map(row => row.detail).join(' ')
  expect(plan).toContain('uno_kv_expiry'); expect(plan).toContain('rowid>?'); expect(plan).not.toContain('SCAN '); expect(plan).not.toContain('TEMP B-TREE')
})

test('candidate budget is shared across tables, with fair rotation and exact session/private-key boundaries', () => {
  const db = openSessionDatabase(phone, config)
  for (let index = 0; index < 30; index++) db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-config:${phone}:${index}`, Buffer.from('protected'), 'raw', 1])
  db.run('INSERT INTO uno_hash VALUES(?,?,?,?)', [`unoapi-contact-info:${phone}:eligible`, 'name', Buffer.from('ok'), 1])
  db.run('INSERT INTO uno_hash VALUES(?,?,?,?)', [`unoapi-contact-info:${phone}0:foreign`, 'name', Buffer.from('keep'), 1])
  for (const key of [`unoapi-id:${foreign}:x`, `unoapi-own-profile-cover:v1:${phone}:generation`, `unoapi:zapo:signal:${phone}:x`]) db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [key, Buffer.from('keep'), 'raw', 1])
  let deleted = 0
  for (let pass = 0; pass < 10; pass++) { const result = db.pruneExpiredPass(100, 2, phone, 1); expect(result.examined).toBeLessThanOrEqual(2); deleted += result.deleted }
  expect(deleted).toBe(1)
  expect(db.get('SELECT COUNT(*) AS n FROM uno_hash')?.n).toBe(1)
  expect(db.get('SELECT COUNT(*) AS n FROM uno_kv')?.n).toBe(33)
})

test('wrap finds earlier late inserts; generation reset and renewed expiry cannot silently lose rows', () => {
  const db = openSessionDatabase(phone, config)
  for (let index = 0; index < 40; index++) db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-config:${phone}:${index}`, Buffer.from('keep'), 'raw', 1])
  db.pruneExpiredPass(100, 10, phone, 1)
  db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-id:${phone}:late`, Buffer.from('late'), 'raw', 0])
  let deleted = 0
  for (let pass = 0; pass < 10; pass++) deleted += db.pruneExpiredPass(100, 10, phone, 1).deleted
  expect(deleted).toBe(1)
  db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-id:${phone}:new-generation`, Buffer.from('new'), 'raw', -1])
  expect(db.pruneExpiredPass(100, 10, phone, 2).deleted).toBe(1)
  db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-id:${phone}:renewed`, Buffer.from('renew'), 'raw', -2])
  const run = db.run.bind(db)
  const spy = jest.spyOn(db, 'run').mockImplementation((sql, args = []) => {
    if (sql.startsWith('DELETE FROM uno_kv WHERE rowid=')) run('UPDATE uno_kv SET expires_at=1000 WHERE key=?', [`unoapi-id:${phone}:renewed`])
    return run(sql, args)
  })
  try { expect(db.pruneExpiredPass(100, 10, phone, 3).deleted).toBe(0) } finally { spy.mockRestore() }
  expect(db.get('SELECT expires_at FROM uno_kv WHERE key=?', [`unoapi-id:${phone}:renewed`])?.expires_at).toBe(1000)
})

test('native stale expiry fences make bounded keyset progress without erasing the fences', async () => {
  const db = openSessionDatabase(phone, config), sdk = createSqliteStore({ connection: sqliteSdkConnection(db) })
  const backend = decorateSqliteBackend(sdk, phone, config)
  await backend.stores!.contacts!(phone).upsert({ jid: 'zz-last@lid', displayName: 'expired', lastUpdatedMs: Date.now() })
  db.exec("WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<200) INSERT INTO uno_native_expiry SELECT 'contact','a'||printf('%04d',i)||'@lid',1 FROM n")
  db.run("UPDATE uno_native_expiry SET expires_at=1 WHERE domain='contact' AND record_id='zz-last@lid'")
  db.run('INSERT INTO mailbox_contacts(session_id,jid,last_updated_ms) VALUES(?,?,?)', [foreign, 'zz-last@lid', 1])
  let deleted = 0, examined = 0
  for (let pass = 0; pass < 40; pass++) { const result = pruneSqliteNativeMailboxPass(phone, config, 100, 10); expect(result.examined).toBeLessThanOrEqual(10); deleted += result.deleted; examined += result.examined; if (deleted) break }
  expect(examined).toBeGreaterThan(200); expect(deleted).toBe(1)
  expect(db.get('SELECT COUNT(*) AS n FROM uno_native_expiry')?.n).toBe(201)
  expect(db.get('SELECT jid FROM mailbox_contacts WHERE session_id=?', [foreign])?.jid).toBe('zz-last@lid')
})

test('native timestamp fallback scans bounded PK pages when a pre-existing time index is unavailable', async () => {
  const db = openSessionDatabase(phone, config), sdk = createSqliteStore({ connection: sqliteSdkConnection(db) })
  await sdk.stores!.messages!(phone).upsert({ id: 'a000', threadJid: '123@lid', fromMe: false, timestampMs: Date.now() })
  db.transaction(() => {
    for (let index = 1; index < 60; index++) db.run('INSERT INTO mailbox_messages(session_id,message_id,thread_jid,from_me,timestamp_ms) VALUES(?,?,?,?,?)', [phone, `a${String(index).padStart(3, '0')}`, '123@lid', 0, Date.now()])
    db.run('INSERT INTO mailbox_messages(session_id,message_id,thread_jid,from_me,timestamp_ms) VALUES(?,?,?,?,?)', [phone, 'zz-expired', '123@lid', 0, 1])
  })
  expect(db.get("SELECT name FROM sqlite_master WHERE type='index' AND name='uno_history_message_order'")).toBeUndefined()
  let removed = 0
  for (let pass = 0; pass < 30; pass++) { const result = pruneSqliteNativeMailboxPass(phone, config, Date.now(), 5); expect(result.examined).toBeLessThanOrEqual(5); removed += result.deleted; if (removed) break }
  expect(removed).toBe(1)
  expect(db.get('SELECT COUNT(*) AS n FROM mailbox_messages')?.n).toBe(60)
})

test('maintenance limits total candidates, alternates one-credit priority and reports scan exhaustion separately', async () => {
  const db = openSessionDatabase(phone, config), sdk = createSqliteStore({ connection: sqliteSdkConnection(db) })
  const backend = decorateSqliteBackend(sdk, phone, config)
  await backend.stores!.contacts!(phone).upsert({ jid: 'eligible@lid', displayName: 'expired', lastUpdatedMs: 1 })
  db.run("UPDATE uno_native_expiry SET expires_at=1 WHERE domain='contact'")
  for (let index = 0; index < 20; index++) db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-config:${phone}:${index}`, Buffer.from('keep'), 'raw', 1])
  const first = maintainSessionSqlite(phone, config, { now: 100, rowBudget: 1 })
  expect(first).toMatchObject({ candidateBudget: 1, totalExamined: 1, totalDeleted: 0, candidateBudgetReached: true, budgetReached: false })
  const second = maintainSessionSqlite(phone, config, { now: 100, rowBudget: 1 })
  expect(second.totalExamined).toBeLessThanOrEqual(1); expect(second.deletedNative).toBe(1)
})

test('a byte-expiry candidate with two physical IDs resumes its unfinished half before advancing', async () => {
  const db = openSessionDatabase(phone, config), sdk = createSqliteStore({ connection: sqliteSdkConnection(db) })
  const backend = decorateSqliteBackend(sdk, phone, config)
  await backend.stores!.messages!(phone).upsert({ id: 'seed', threadJid: '123@lid', fromMe: false, timestampMs: Date.now() })
  db.transaction(() => {
    for (const id of ['a1', 'a1:message_bytes', 'a2', 'a2:message_bytes']) db.run('INSERT INTO mailbox_messages(session_id,message_id,thread_jid,from_me,timestamp_ms) VALUES(?,?,?,?,?)', [phone, id, '123@lid', 0, Date.now()])
    for (const id of ['a1:message_bytes', 'a2:message_bytes']) db.run('INSERT INTO uno_native_expiry VALUES(?,?,?)', ['msg', id, 1])
  })
  // Three deletions stop partway through candidate a2:message_bytes. Its base
  // row a2 must be revisited, not hidden behind an advanced cursor until wrap.
  expect(pruneSqliteNativeMailboxPass(phone, config, Date.now(), 3).deleted).toBe(3)
  expect(db.get('SELECT message_id FROM mailbox_messages WHERE message_id=?', ['a2'])?.message_id).toBe('a2')
  expect(pruneSqliteNativeMailboxPass(phone, config, Date.now(), 1).deleted).toBe(1)
  expect(db.get('SELECT message_id FROM mailbox_messages WHERE message_id=?', ['a2'])).toBeUndefined()
  expect(db.get("SELECT COUNT(*) AS n FROM uno_native_expiry WHERE expires_at=1")?.n).toBe(2)
})

test('native-first maintenance respects row and candidate budgets even when one fence deletes two IDs', async () => {
  const db = openSessionDatabase(phone, config), sdk = createSqliteStore({ connection: sqliteSdkConnection(db) })
  const backend = decorateSqliteBackend(sdk, phone, config)
  await backend.stores!.messages!(phone).upsert({ id: 'seed', threadJid: '123@lid', fromMe: false, timestampMs: Date.now() })
  db.transaction(() => {
    for (const id of ['a1', 'a1:message_bytes']) db.run('INSERT INTO mailbox_messages(session_id,message_id,thread_jid,from_me,timestamp_ms) VALUES(?,?,?,?,?)', [phone, id, '123@lid', 0, Date.now()])
    db.run('INSERT INTO uno_native_expiry VALUES(?,?,?)', ['msg', 'a1:message_bytes', 1])
    for (let index = 0; index < 3; index++) db.run('INSERT INTO uno_kv VALUES(?,?,?,?)', [`unoapi-id:${phone}:expired-${index}`, Buffer.from('ok'), 'raw', 1])
  })
  expect(maintainSessionSqlite(phone, config, { rowBudget: 1 }).deletedCompatibility).toBe(1)
  const result = maintainSessionSqlite(phone, config, { rowBudget: 3 })
  expect(result.deletedNative).toBe(2)
  expect(result.deletedCompatibility).toBe(1)
  expect(result.totalDeleted).toBe(3)
  expect(result.totalExamined).toBeLessThanOrEqual(3)
})
