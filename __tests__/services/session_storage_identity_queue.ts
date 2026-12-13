jest.mock('../../src/amqp', () => ({ amqpConsume: jest.fn(), amqpRpc: jest.fn() }))
jest.mock('../../src/services/config_redis', () => ({ getConfigRedis: jest.fn() }))
jest.mock('../../src/services/session_storage/runtime', () => ({ executeStorageOperation: jest.fn() }))
jest.mock('../../src/services/session_storage/data_store_sqlite', () => ({ getDataStoreSqlite: jest.fn() }))
import { amqpConsume, amqpRpc } from '../../src/amqp'
import { getConfigRedis } from '../../src/services/config_redis'
import { getDataStoreSqlite } from '../../src/services/session_storage/data_store_sqlite'
import { executeStorageOperation } from '../../src/services/session_storage/runtime'
import { startSessionStorageConsumer, sessionStorageRpc } from '../../src/services/session_storage/rpc'
import { isIdentityRead, sessionStorageQueue } from '../../src/services/session_storage/identity_queue'

const phone = '999123456789'
const config = { server: 'owner', sessionStorage: { owner: 'owner', backend: 'sqlite', generation: 3, state: 'active' } } as any
const saved = { ...process.env }
beforeEach(() => {
  jest.clearAllMocks()
  process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_SERVER_NAME = 'owner'; process.env.UNOAPI_STORAGE_WORKER_ID = 'owner'
  jest.mocked(getConfigRedis).mockResolvedValue(config)
  jest.mocked(getDataStoreSqlite).mockResolvedValue({ loadUnoId: jest.fn().mockResolvedValue('synthetic-uno') } as any)
  jest.mocked(amqpRpc).mockResolvedValue({ value: null })
})
afterEach(() => { process.env = { ...saved } })

test('allows only local identity reads, never network resolution, media, scanning or writes', () => {
  for (const op of ['query.contact', 'data.getPnForLid', 'data.getLidForPn', 'data.getJid', 'data.loadUnoId', 'data.loadMediaPayload', 'data.getImageUrl']) expect(isIdentityRead(op)).toBe(true)
  for (const op of ['data.loadJid', 'data.loadGroupMetada', 'query.media', 'query.contacts', 'restore', 'data.setJid', 'data.setMessage', undefined]) expect(isIdentityRead(op)).toBe(false)
  expect(sessionStorageQueue('owner', true)).toBe('unoapi.session-storage.owner.identity')
  expect(sessionStorageQueue('owner')).toBe('unoapi.session-storage.owner')
  expect(() => sessionStorageQueue('private://secret')).toThrow('session_storage_invalid_owner')
})

test('routes critical reads separately while leaving every mutation and legacy media on the serial queue', async () => {
  const startedAt = 1800000000000
  // Admission/dispatch advances seven milliseconds after the original read
  // starts. Its wire deadline stays fixed; transport gets only the remainder.
  const clock = jest.spyOn(Date, 'now').mockReturnValue(startedAt + 7).mockReturnValueOnce(startedAt)
  try {
    for (const op of ['query.contact', 'data.loadUnoId', 'data.setMessage', 'query.media']) await sessionStorageRpc(phone, config, op, [])
    expect(jest.mocked(amqpRpc).mock.calls.map(call => call[1])).toEqual([
      'unoapi.session-storage.owner.identity', 'unoapi.session-storage.owner.identity',
      'unoapi.session-storage.owner', 'unoapi.session-storage.owner',
    ])
    expect(jest.mocked(amqpRpc).mock.calls[0][3]).toMatchObject({ generation: 3, operation: 'query.contact',
      requestedAt: startedAt, deadlineAt: startedAt + 15000, queuedAt: startedAt + 7 })
    expect(jest.mocked(amqpRpc).mock.calls[0][4]).toMatchObject({ timeoutMs: 14993, maxRetries: 0 })
  } finally { clock.mockRestore() }
})

test('slow legacy media does not hold an independent identity read and old queued reads still execute', async () => {
  await startSessionStorageConsumer()
  expect(amqpConsume).toHaveBeenCalledTimes(2)
  const calls = jest.mocked(amqpConsume).mock.calls
  expect(calls.map(call => call[4])).toEqual(Array(2).fill(expect.objectContaining({ prefetch: 1 })))
  const identity = calls[0][3], legacy = calls[1][3]
  let release!: () => void
  jest.mocked(executeStorageOperation).mockImplementation(() => new Promise(resolve => { release = () => resolve(undefined) }))
  const slow = legacy('', { phone, generation: 3, operation: 'query.media', args: [] })
  await new Promise(resolve => setImmediate(resolve))
  const request = { phone, generation: 3, operation: 'data.loadUnoId', args: ['provider'] }
  expect(await identity('', request)).toEqual({ value: 'synthetic-uno' })
  for (let index = 0; index < 1500; index++) {
    expect(await identity('', { ...request, args: ['synthetic-' + index] })).toEqual({ value: 'synthetic-uno' })
  }
  expect(await legacy('', request)).toEqual({ value: 'synthetic-uno' })
  release(); await slow
})

test('identity queue rejects writes/media and retains expired-read, owner and generation protections', async () => {
  await startSessionStorageConsumer()
  const identity = jest.mocked(amqpConsume).mock.calls[0][3]
  for (const op of ['data.setMessage', 'query.media', 'restore']) {
    expect(await identity('', { phone, operation: op, generation: 3, args: [] })).toEqual({ storageError: 'session_storage_identity_read_required', status: 400 })
  }
  const request = { phone, operation: 'data.loadUnoId', generation: 2, args: [] }
  expect(await identity('', request)).toMatchObject({ storageError: 'session_storage_generation_changed' })
  expect(await identity('', { ...request, generation: 3, requestedAt: 1, deadlineAt: 15001 })).toMatchObject({ storageError: 'session_storage_request_expired' })
  jest.mocked(getConfigRedis).mockResolvedValue({ ...config, sessionStorage: { ...config.sessionStorage, state: 'restoring' } })
  expect(await identity('', { ...request, generation: 3 })).toMatchObject({ storageError: 'session_storage_operation_in_progress' })
  jest.mocked(getConfigRedis).mockResolvedValue({ ...config, sessionStorage: { ...config.sessionStorage, owner: 'other' } })
  expect(await identity('', { ...request, generation: 3 })).toMatchObject({ storageError: 'session_storage_wrong_owner' })
  expect(getDataStoreSqlite).not.toHaveBeenCalled(); expect(executeStorageOperation).not.toHaveBeenCalled()
})
