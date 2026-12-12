import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { SessionSqliteBackups, snapshotSqlite, SqliteBackupManifest } from '../../src/services/session_storage/backup'
import { assertSqliteWalSafeVersion } from '../../src/services/session_storage/sqlite_safety'
import { decodeBackupStream, encodeBackupStream } from '../../src/services/session_storage/backup_stream'
import { encryptSessionStream } from '../../src/services/session_transfer/archive_stream'

const Database = module.require('node:sqlite').DatabaseSync
const files: typeof import('node:fs/promises') = module.require('node:fs/promises')
const phone = '999123456789', password = 'synthetic-backup-password'
let directory: string, db: any
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'viper-backup-test-')); db = new Database(join(directory, 'session.sqlite')); assertSqliteWalSafeVersion(db.prepare('SELECT sqlite_version() AS version').get()?.version); db.exec('PRAGMA journal_mode=WAL'); db.exec('CREATE TABLE ids(provider TEXT PRIMARY KEY, uno TEXT, secret BLOB, expires_at INTEGER)'); db.prepare('INSERT INTO ids VALUES (?,?,?,?)').run('PROVIDER', 'UNO', Buffer.from([0, 255, 1]), 1999999999999) })
afterEach(async () => { if (db?.isOpen) db.close(); await rm(directory, { recursive: true, force: true }) })

function fixture() {
  const objects = new Map<string, Buffer>(), manifests = new Map<string, SqliteBackupManifest>()
  const store = { save: jest.fn(async (key: string, stream: Readable) => { const chunks: Buffer[] = []; for await (const chunk of stream) chunks.push(chunk); objects.set(key, Buffer.concat(chunks)) }), open: jest.fn(async (key: string) => Readable.from([objects.get(key)!])) }
  const index = { put: jest.fn(async (m: SqliteBackupManifest) => { manifests.set(m.id, m) }), get: jest.fn(async (id: string) => manifests.get(id)) }
  const storage = { backend: 'sqlite' as const, storageId: randomUUID(), owner: 'server_1', generation: 2, state: 'offline' as const }
  const input = { phone, path: join(directory, 'session.sqlite'), storage, password }
  return { objects, manifests, store, index, input, service: new SessionSqliteBackups(store, index) }
}

async function legacyArchive(f: ReturnType<typeof fixture>, manifest: SqliteBackupManifest, protection?: 'aes-256-gcm') {
  const legacy = { ...manifest }, records: unknown[] = []; let meta: any
  delete legacy.protection; if (protection) legacy.protection = protection
  for await (const frame of decodeBackupStream(Readable.from([f.objects.get(manifest.objectKey)!]))) {
    if (frame.kind === 'meta') meta = { ...frame.value, manifest: legacy }
    else if (frame.kind === 'records') records.push(...frame.value)
  }
  const chunks: Buffer[] = [], source = async function* () { yield* records }
  for await (const chunk of encryptSessionStream(meta, source(), password)) chunks.push(chunk)
  f.objects.set(manifest.objectKey, Buffer.concat(chunks)); f.manifests.set(legacy.id, legacy)
  return legacy
}

test('actual online snapshot includes live WAL data and is independently readable', async () => {
  const output = join(directory, 'snapshot.sqlite')
  const digest = await snapshotSqlite(join(directory, 'session.sqlite'), output)
  const image = await readFile(output)
  expect(digest).toEqual({ bytes: image.length, sha256: createHash('sha256').update(image).digest('hex') })
  const copy = new Database(output, { readOnly: true }), row = copy.prepare('SELECT * FROM ids').get()
  expect({ ...row, secret: Buffer.from(row.secret) }).toEqual({ provider: 'PROVIDER', uno: 'UNO', secret: Buffer.from([0, 255, 1]), expires_at: 1999999999999 }); copy.close()
  await expect(snapshotSqlite(join(directory, 'session.sqlite'), output)).rejects.toHaveProperty('code', 'EEXIST')
  await expect(snapshotSqlite(output, output)).rejects.toThrow('session_storage_snapshot_source_invalid')
})

test('control-plane changes detected after isolated snapshot still prevent upload and publication', async () => {
  const f = fixture(), unchanged = jest.fn(async () => false)
  await expect(f.service.backup({ ...f.input, validateSnapshot: unchanged })).rejects.toThrow('session_storage_backup_shared_state_changed')
  expect(unchanged).toHaveBeenCalledTimes(1)
  expect(f.store.save).not.toHaveBeenCalled(); expect(f.index.put).not.toHaveBeenCalled()
  expect(db.prepare('SELECT provider FROM ids').get()?.provider).toBe('PROVIDER')
})

test('new unencrypted streaming backup/restore needs no key and preserves binary IDs/expiry and mobile companion metadata, offline only', async () => {
  const f = fixture(), supplement = { registration: { encryptedFixture: 'not-a-real-key' }, companionEpoch: { generation: 4 } }
  const manifest = await f.service.backup({ ...f.input, password: undefined, kind: 'mobile-primary', supplement })
  expect(manifest.objectKey).toBe(`backups/session-storage/${phone}/${manifest.id}.viperstorage`)
  expect(manifest.protection).toBe('none'); expect(f.objects.get(manifest.objectKey)!.toString()).toContain('viperconnect-storage-backup-stream')
  expect(f.store.save.mock.calls[0][1].readableObjectMode).toBe(false)
  expect(f.store.save.mock.calls[0][1].readableHighWaterMark).toBe(256 * 1024)
  expect(f.objects.get(manifest.objectKey)!.toString()).toContain('not-a-real-key')
  const path = join(directory, 'restored.sqlite'), result = await f.service.restore({ phone, backupId: manifest.id, stagedPath: path })
  expect(result.autoConnect).toBe(false); expect(result.supplement).toEqual(supplement)
  const copy = new Database(path, { readOnly: true }); expect(copy.prepare('SELECT * FROM ids').get()).toEqual(db.prepare('SELECT * FROM ids').get()); copy.close()
  expect(f.index.put).toHaveBeenCalledTimes(1)
})

test('encrypted SQLite backup/restore preserves post-quantum keys, auth and counters byte-for-byte', async () => {
  db.exec('CREATE TABLE signal_kyber_prekey(session_id TEXT,key_id INTEGER,pub_key BLOB,priv_key BLOB,signature BLOB,last_resort INTEGER); CREATE TABLE auth_credentials(session_id TEXT,server_static_pq_key BLOB); CREATE TABLE signal_meta(session_id TEXT,next_kyber_prekey_id INTEGER,pq_migrated INTEGER)')
  db.prepare('INSERT INTO signal_kyber_prekey VALUES (?,?,?,?,?,?)').run(phone, 9, Buffer.alloc(1568, 1), Buffer.alloc(3168, 255), Buffer.alloc(64, 2), 1)
  db.prepare('INSERT INTO auth_credentials VALUES (?,?)').run(phone, Buffer.alloc(800, 3))
  db.prepare('INSERT INTO signal_meta VALUES (?,?,?)').run(phone, 12, 1)
  const f = fixture(), manifest = await f.service.backup(f.input), path = join(directory, 'restored-pq.sqlite')
  await f.service.restore({ phone, backupId: manifest.id, password, stagedPath: path })
  const copy = new Database(path, { readOnly: true })
  try {
    for (const table of ['signal_kyber_prekey', 'auth_credentials', 'signal_meta']) expect(copy.prepare(`SELECT * FROM ${table}`).all()).toEqual(db.prepare(`SELECT * FROM ${table}`).all())
    expect(copy.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok')
  } finally { copy.close() }
})

test('failed upload is not published and does not delete an earlier successful backup', async () => {
  const f = fixture(), good = await f.service.backup(f.input)
  f.store.save.mockRejectedValueOnce(new Error('s3 unavailable'))
  await expect(f.service.backup(f.input)).rejects.toThrow('s3 unavailable')
  expect(f.index.put).toHaveBeenCalledTimes(1); expect(f.manifests.has(good.id)).toBe(true)
})

test('a successful upload with corrupted readback is never published ready and preserves the earlier receipt', async () => {
  const f = fixture(), good = await f.service.backup(f.input)
  f.store.open.mockImplementationOnce(async key => {
    const original = f.objects.get(key)!, corrupted = Buffer.from(original)
    corrupted[corrupted.length - 20] ^= 1
    return Readable.from([corrupted])
  })
  await expect(f.service.backup(f.input)).rejects.toThrow()
  expect(f.index.put).toHaveBeenCalledTimes(1)
  expect([...f.manifests.keys()]).toEqual([good.id])
  expect(f.store.open).toHaveBeenCalledTimes(2)
})

test('readback transport failure does not publish a ready manifest', async () => {
  const f = fixture(); f.store.open.mockRejectedValueOnce(new Error('synthetic readback unavailable'))
  await expect(f.service.backup(f.input)).rejects.toThrow('synthetic readback unavailable')
  expect(f.index.put).not.toHaveBeenCalled()
})

test('releases the uploaded snapshot before readback and never creates a second SQLite image', async () => {
  const f = fixture(), temporary = jest.spyOn(files, 'mkdtemp'), originalOpen = f.store.open.getMockImplementation()!
  let backupDirectory = ''
  f.store.open.mockImplementationOnce(async key => {
    backupDirectory = await temporary.mock.results[0].value
    const names = await readdir(backupDirectory)
    expect(names).not.toContain('snapshot.sqlite'); expect(names).not.toContain('verified.sqlite')
    return originalOpen(key)
  })
  f.index.put.mockImplementationOnce(async manifest => {
    expect((await readdir(backupDirectory)).some(name => name === 'snapshot.sqlite' || name === 'verified.sqlite')).toBe(false)
    f.manifests.set(manifest.id, manifest)
  })
  try {
    const manifest = await f.service.backup(f.input)
    expect(f.manifests.has(manifest.id)).toBe(true)
    await expect(stat(backupDirectory)).rejects.toHaveProperty('code', 'ENOENT')
    const destination = join(directory, 'independent-restore.sqlite')
    await f.service.restore({ phone, backupId: manifest.id, stagedPath: destination })
    const copy = new Database(destination, { readOnly: true })
    try { expect(copy.prepare('SELECT * FROM ids').get()).toEqual(db.prepare('SELECT * FROM ids').get()) } finally { copy.close() }
  } finally { temporary.mockRestore() }
})

test('restore rejects a different session, legacy wrong/missing key, truncated object and pre-existing destination', async () => {
  const f = fixture(), good = await f.service.backup(f.input), output = join(directory, 'restored.sqlite')
  await expect(f.service.restore({ phone: '999987654321', backupId: good.id, password, stagedPath: output })).rejects.toThrow('session_storage_backup_not_found')
  await legacyArchive(f, good)
  await expect(f.service.restore({ phone, backupId: good.id, stagedPath: output })).rejects.toThrow('session_storage_backup_legacy_key_required')
  await expect(f.service.restore({ phone, backupId: good.id, password: 'wrong-backup-password', stagedPath: output })).rejects.toThrow('mobile_backup_invalid_or_wrong_password')
  await expect(stat(output)).rejects.toHaveProperty('code', 'ENOENT')
  await expect(f.service.restore({ phone, backupId: good.id, password, stagedPath: f.input.path })).rejects.toHaveProperty('code', 'EEXIST')
  const encrypted = f.objects.get(good.objectKey)!; f.objects.set(good.objectKey, encrypted.subarray(0, encrypted.length - 32))
  await expect(f.service.restore({ phone, backupId: good.id, password, stagedPath: output })).rejects.toThrow()
  expect(await readFile(f.input.path)).toBeDefined()
})

test.each([undefined, 'aes-256-gcm'] as const)('restores existing encrypted archives with manifest protection %s, without modifying archived bytes', async protection => {
  const f = fixture(), good = await f.service.backup(f.input), legacy = await legacyArchive(f, good, protection), before = Buffer.from(f.objects.get(good.objectKey)!)
  const destination = join(directory, 'legacy.sqlite')
  expect((await f.service.restore({ phone, backupId: legacy.id, password, stagedPath: destination })).autoConnect).toBe(false)
  expect(f.objects.get(good.objectKey)).toEqual(before)
  const copy = new Database(destination, { readOnly: true }); try { expect(copy.prepare('SELECT * FROM ids').get()).toEqual(db.prepare('SELECT * FROM ids').get()) } finally { copy.close() }
})

test('new backups ignore old password input and cannot be mislabeled as legacy or encrypted', async () => {
  const f = fixture(), good = await f.service.backup({ ...f.input, password: 'short' })
  const output = join(directory, 'plain.sqlite')
  await expect(f.service.restore({ phone, backupId: good.id, password: 'ignored', stagedPath: output })).resolves.toHaveProperty('autoConnect', false)
  for (const protection of [undefined, 'aes-256-gcm', 'unknown']) {
    f.manifests.set(good.id, { ...good, protection } as any)
    await expect(f.service.restore({ phone, backupId: good.id, stagedPath: join(directory, 'invalid.sqlite') })).rejects.toThrow('session_storage_backup_invalid')
  }
})

test('backup refuses missing mobile registration, wrong backend and transitional state', async () => {
  const f = fixture()
  await expect(f.service.backup({ ...f.input, kind: 'mobile-primary' })).rejects.toThrow('session_storage_mobile_registration_required')
  await expect(f.service.backup({ ...f.input, storage: { ...f.input.storage, backend: 'redis' } })).rejects.toThrow('session_storage_backup_requires_sqlite')
  await expect(f.service.backup({ ...f.input, storage: { ...f.input.storage, state: 'migrating' } })).rejects.toThrow('session_storage_backup_requires_sqlite')
  expect(f.store.save).not.toHaveBeenCalled()
})

test('a non-SQLite source cannot reach upload/readback/publication', async () => {
  const f = fixture(), invalid = join(directory, 'invalid-source.sqlite')
  await writeFile(invalid, Buffer.from('synthetic non-SQLite source'))
  await expect(f.service.backup({ ...f.input, path: invalid })).rejects.toThrow()
  expect(f.store.save).not.toHaveBeenCalled(); expect(f.store.open).not.toHaveBeenCalled(); expect(f.index.put).not.toHaveBeenCalled()
})

test('actual restore still rejects a non-SQLite image even with matching size, SHA, metadata and valid footer', async () => {
  const f = fixture(), good = await f.service.backup(f.input), data = Buffer.from('synthetic matching-digest non-database')
  const manifest = { ...good, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
  const meta = { kind: 'sqlite-session', version: 1, manifest, supplement: {} }, chunks: Buffer[] = []
  for await (const chunk of encodeBackupStream(meta, (async function* () { yield { offset: 0, data: data.toString('base64') } })())) chunks.push(chunk)
  f.objects.set(manifest.objectKey, Buffer.concat(chunks)); f.manifests.set(manifest.id, manifest)
  const target = join(directory, 'invalid-restore.sqlite')
  await expect(f.service.restore({ phone, backupId: manifest.id, stagedPath: target })).rejects.toThrow()
  await expect(stat(target)).rejects.toHaveProperty('code', 'ENOENT')
})
