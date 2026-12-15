jest.mock('../../src/services/redis', () => ({ getRedis: jest.fn(), BASE_KEY: 'unoapi-', configKey: (phone: string) => `unoapi-config:${phone}`, sessionPhoneIndexKey: () => 'unoapi-sessions:index' }))
jest.mock('../../src/services/session_storage/capability', () => ({ storageRoot: jest.fn(), requireStorageVolume: jest.fn() }))
import { createClient } from '@redis/client'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { getRedis } from '../../src/services/redis'
import type { Config } from '../../src/services/config'
import { configs } from '../../src/services/config'
import { storageRoot, requireStorageVolume } from '../../src/services/session_storage/capability'
import { openSessionDatabase, closeAllSessionDatabases, getSessionSqlitePath } from '../../src/services/session_storage/database'
import { runStorageDeletion } from '../../src/services/session_storage/deletion_runtime'
import { deletionReceiptKey } from '../../src/services/session_storage/deletion'
import { SESSION_WEBHOOK_KEYS } from '../../src/services/session_webhook_store'

// Explicit opt-in to a disposable local Redis. No WhatsApp, HTTP, S3 or production data.
const url = process.env.SESSION_STORAGE_DELETE_TEST_REDIS_URL
const integration = url && process.env.SESSION_STORAGE_DELETE_TEST_CONFIRM === 'disposable-local-redis' ? describe : describe.skip
integration('permanent SQLite deletion with actual Redis Lua and actual files', () => {
  const phone = '9990100000200', taskId = randomUUID(), storageId = randomUUID()
  const body = { phone, storageId, generation: 1, confirm: true as const, deleteHistory: true as const }
  const redis = createClient({ url, socket: { reconnectStrategy: false, connectTimeout: 2000 } })
  const configKey = `unoapi-config:${phone}`, lock = `unoapi-session-storage:task:lock:${phone}`, lease = `unoapi-lease:zapo-session:${phone}`
  const backupLock = `unoapi-session-storage:backup-scheduler-lock:${phone}`, lastBackup = `unoapi-session-storage:last-backup:${phone}`
  const keys = [configKey, lock, lease, backupLock, lastBackup, deletionReceiptKey(phone, body), 'unoapi-sessions:index', 'unoapi-config:auth-token-index', `unoapi-status:${phone}`, 'manager-identity:{v1}:assignments', 'manager-identity:{v1}:history', ...Object.values(SESSION_WEBHOOK_KEYS)]
  let root: string, config: Config
  const savedRole = process.env.UNOAPI_PROCESS_ROLE, savedOwner = process.env.UNOAPI_STORAGE_WORKER_ID
  beforeAll(async () => {
    if (!['localhost', '127.0.0.1'].includes(new URL(url!).hostname)) throw new Error('local Redis required')
    await redis.connect()
    if (await redis.exists(keys)) throw new Error('test keys already exist; refusing to overwrite')
    process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_STORAGE_WORKER_ID = 'server_1'
    jest.mocked(getRedis).mockResolvedValue(redis as any)
  })
  beforeEach(async () => {
    await redis.del(keys)
    root = mkdtempSync(join(tmpdir(), 'viper-delete-integration-'))
    config = { provider: 'zapo', server: 'server_1', useRedis: true, autoConnect: false, sessionStorageUnlinked: true, authToken: 'synthetic', baseStore: root,
      sessionStorage: { backend: 'sqlite', storageId, owner: 'server_1', generation: 1, state: 'offline' } } as Config
    jest.mocked(storageRoot).mockReturnValue(root); jest.mocked(requireStorageVolume).mockReturnValue(root)
    openSessionDatabase(phone, config, { create: true }).putValue('history', 'synthetic')
    closeAllSessionDatabases()
    await redis.set(configKey, JSON.stringify(config)); await redis.set(lock, taskId); await redis.set(lastBackup, 'preserve-backup')
    await redis.sAdd('unoapi-sessions:index', phone); await redis.sAdd('unoapi-config:auth-token-index', 'synthetic')
    await redis.hSet('manager-identity:{v1}:assignments', phone, 'synthetic-owner')
    await redis.hSet(SESSION_WEBHOOK_KEYS.destinations, 'test', JSON.stringify({ id: 'test', server: 'server_1', enabled: true, revision: 1, session_ids: [phone], events: ['session.removed'] }))
    writeFileSync(join(root, 'backup.viperstorage'), 'preserve')
  })
  afterEach(async () => {
    configs.delete(phone); closeAllSessionDatabases()
    if (!resolve(root).startsWith(resolve(tmpdir(), 'viper-delete-integration-'))) throw new Error('unsafe test cleanup')
    rmSync(root, { recursive: true, force: true }); await redis.del(keys)
  })
  afterAll(async () => {
    if (redis.isOpen) await redis.quit()
    if (savedRole === undefined) delete process.env.UNOAPI_PROCESS_ROLE; else process.env.UNOAPI_PROCESS_ROLE = savedRole
    if (savedOwner === undefined) delete process.env.UNOAPI_STORAGE_WORKER_ID; else process.env.UNOAPI_STORAGE_WORKER_ID = savedOwner
  })

  test('confirms removal only after files, config, index and assignment are gone; keeps backup and audit', async () => {
    expect(await runStorageDeletion(phone, config, body, taskId, async () => {})).toMatchObject({ deleted: true, historyDeleted: true, backupsPreserved: true, remoteLogout: false })
    expect(existsSync(getSessionSqlitePath(phone, config))).toBe(false)
    expect(await redis.get(configKey)).toBeNull(); expect(await redis.sMembers('unoapi-sessions:index')).toEqual([])
    expect(await redis.hGet('manager-identity:{v1}:assignments', phone)).toBeNull()
    expect(await redis.lLen('manager-identity:{v1}:history')).toBe(1)
    expect(await redis.hLen(SESSION_WEBHOOK_KEYS.outbox)).toBe(1)
    expect(await redis.get(lastBackup)).toBe('preserve-backup'); expect(existsSync(join(root, 'backup.viperstorage'))).toBe(true)
    expect(JSON.parse((await redis.get(deletionReceiptKey(phone, body)))!)).toMatchObject({ state: 'ready', taskId, storageId })
  })

  test('an automatic backup reservation blocks deletion before any file unlink', async () => {
    await redis.set(backupLock, 'backup-owner')
    await expect(runStorageDeletion(phone, config, body, taskId, async () => {})).rejects.toThrow('delete_conflict')
    expect(existsSync(getSessionSqlitePath(phone, config))).toBe(true)
    expect(JSON.parse((await redis.get(configKey))!).sessionStorage.state).toBe('offline')
    expect(await redis.get(backupLock)).toBe('backup-owner')
  })

  test('lost task reservation cannot remove files or a replacement lock', async () => {
    await expect(runStorageDeletion(phone, config, body, taskId, async value => { if (value.phase === 'deleting') await redis.set(lock, 'replacement') })).rejects.toThrow('delete_conflict')
    expect(existsSync(getSessionSqlitePath(phone, config))).toBe(true); expect(await redis.get(lock)).toBe('replacement')
    expect(JSON.parse((await redis.get(configKey))!).sessionStorage.state).toBe('deleting')
  })

  test('crash after file removal resumes the same generation without fabricating an empty database', async () => {
    await expect(runStorageDeletion(phone, config, body, taskId, async value => { if (value.phase === 'removing_registration') throw new Error('synthetic interruption') })).rejects.toThrow('synthetic interruption')
    expect(existsSync(getSessionSqlitePath(phone, config))).toBe(false)
    const marked = JSON.parse((await redis.get(configKey))!); expect(marked.sessionStorage.state).toBe('deleting')
    const nextTask = randomUUID(); await redis.set(lock, nextTask)
    expect(await runStorageDeletion(phone, marked, body, nextTask, async () => {})).toMatchObject({ deleted: true })
    expect(await redis.get(configKey)).toBeNull(); expect(existsSync(getSessionSqlitePath(phone, config))).toBe(false)
  })
})
