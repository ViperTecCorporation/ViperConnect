import { randomUUID } from 'node:crypto'
import { defaultConfig, type Config } from '../../src/services/config'
import { deleteSqliteSession, validateStorageDeletion, type StorageDeletionDependencies } from '../../src/services/session_storage/deletion'

const phone = '9990100000200', storageId = randomUUID(), taskId = randomUUID()
const input = { phone, storageId, generation: 2, confirm: true as const, deleteHistory: true as const }
function scenario(patch: Partial<Config> = {}) {
  let config: Config = { ...defaultConfig, provider: 'zapo', server: 'server_1', useRedis: true, autoConnect: false, sessionStorageUnlinked: true,
    sessionStorage: { backend: 'sqlite', storageId, generation: 2, owner: 'server_1', state: 'offline' }, ...patch }
  const lease = { key: 'lease', token: 'token', check: jest.fn(async () => {}) }
  const deps: StorageDeletionDependencies = {
    owner: 'server_1', read: jest.fn(async () => ({ raw: JSON.stringify(config), config })), hasClient: jest.fn(() => false),
    quiesce: jest.fn(async () => {}), resume: jest.fn(), owned: jest.fn(async run => run(lease)),
    inspect: jest.fn(async () => {}), mark: jest.fn(async (_raw, id) => { config = { ...config, sessionStorageTaskId: id, sessionStorage: { ...config.sessionStorage!, state: 'deleting' } }; return JSON.stringify(config) }),
    check: jest.fn(async raw => { if (raw !== JSON.stringify(config)) throw new Error('fence lost') }),
    erase: jest.fn(async (_config, check) => { await check() }), finish: jest.fn(async () => {}),
  }
  return { deps, lease, progress: jest.fn(async () => {}), current: () => config }
}

test.each([
  null, {}, { ...input, phone: '9990100000201' }, { ...input, confirm: false }, { ...input, deleteHistory: false },
  { ...input, storageId: '../outside' }, { ...input, storageId: null }, { ...input, generation: 0 }, { ...input, path: '/private' },
])('requires exact phone, identity, generation and both confirmations: %j', body => {
  expect(() => validateStorageDeletion(phone, body)).toThrow('session_storage_delete_confirmation_required')
})

test('reserves and fences deletion before erasing, then confirms local deletion only', async () => {
  const s = scenario()
  expect(await deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).toEqual({ deleted: true, historyDeleted: true, backupsPreserved: true, mediaPreserved: true, remoteLogout: false })
  expect(s.deps.inspect).toHaveBeenCalledWith(expect.any(Object), false)
  expect(s.deps.mark).toHaveBeenCalledTimes(1); expect(s.deps.erase).toHaveBeenCalledTimes(1); expect(s.deps.finish).toHaveBeenCalledTimes(1)
  expect((s.deps.mark as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan((s.deps.erase as jest.Mock).mock.invocationCallOrder[0])
  expect(s.deps.resume).toHaveBeenCalledTimes(1)
})

test.each([
  { autoConnect: true }, { sessionStorageUnlinked: false }, { mobilePrimaryDraftId: 'primary' }, { mobilePrimaryDeleting: true },
  { server: 'foreign' }, { provider: 'baileys' }, { useRedis: false }, { sessionStorageTaskId: 'other-task' },
])('refuses incompatible or active configuration without touching files: %j', async patch => {
  const s = scenario(patch as Partial<Config>)
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow()
  expect(s.deps.inspect).not.toHaveBeenCalled(); expect(s.deps.erase).not.toHaveBeenCalled(); expect(s.deps.finish).not.toHaveBeenCalled()
})

test.each(['active', 'migrating', 'restoring'])('refuses state %s', async state => {
  const s = scenario(); s.current().sessionStorage!.state = state as any
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow('requires_unlinked')
  expect(s.deps.mark).not.toHaveBeenCalled()
})

test('a client or active call transport is never disconnected by this action', async () => {
  const s = scenario(); (s.deps.hasClient as jest.Mock).mockReturnValue(true)
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow('requires_unlinked')
  expect(s.deps.owned).not.toHaveBeenCalled(); expect(s.deps.erase).not.toHaveBeenCalled()
})

test('a changed generation cannot erase a replacement database', async () => {
  const s = scenario(); s.current().sessionStorage!.generation++
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow('generation_changed')
  expect(s.deps.erase).not.toHaveBeenCalled()
})

test('configuration change during drain aborts before the durable marker', async () => {
  const s = scenario(); (s.deps.quiesce as jest.Mock).mockImplementation(async () => { s.current().label = 'changed' })
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow('configuration_changed')
  expect(s.deps.mark).not.toHaveBeenCalled(); expect(s.deps.resume).toHaveBeenCalled()
})

test('lost reservation aborts before files; no success or implicit reconnection', async () => {
  const s = scenario(); (s.deps.check as jest.Mock).mockRejectedValue(new Error('lost'))
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow('lost')
  expect(s.current().sessionStorage!.state).toBe('deleting')
  expect(s.deps.erase).not.toHaveBeenCalled(); expect(s.deps.finish).not.toHaveBeenCalled(); expect(s.deps.resume).toHaveBeenCalled()
})

test('partial filesystem failure leaves deleting state for explicit recovery', async () => {
  const s = scenario(); (s.deps.erase as jest.Mock).mockRejectedValue(new Error('disk'))
  await expect(deleteSqliteSession(phone, input, taskId, s.deps, s.progress)).rejects.toThrow('disk')
  expect(s.current().sessionStorage!.state).toBe('deleting'); expect(s.current().autoConnect).toBe(false)
  expect(s.deps.finish).not.toHaveBeenCalled(); expect(s.deps.resume).toHaveBeenCalled()
})

test('explicitly resumes the same storage generation after an interruption', async () => {
  const s = scenario(); s.current().sessionStorage!.state = 'deleting'; s.current().sessionStorageTaskId = 'old-task'
  await deleteSqliteSession(phone, input, taskId, s.deps, s.progress)
  expect(s.deps.inspect).toHaveBeenCalledWith(expect.any(Object), true)
  expect(s.deps.finish).toHaveBeenCalledTimes(1)
})
