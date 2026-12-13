jest.mock('../../src/amqp', () => ({ amqpConsume: jest.fn(), amqpRpc: jest.fn() }))
jest.mock('../../src/services/config_redis', () => ({ getConfigRedis: jest.fn() }))
jest.mock('../../src/services/session_storage/data_store_sqlite', () => ({ getDataStoreSqlite: jest.fn() }))
jest.mock('../../src/services/logger', () => ({ __esModule: true, default: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } }))

import { amqpConsume, amqpRpc } from '../../src/amqp'
import { getConfigRedis } from '../../src/services/config_redis'
import { getDataStoreSqlite } from '../../src/services/session_storage/data_store_sqlite'
import { storageWorkerIdentity } from '../../src/services/session_storage/capability'
import { storageOwner } from '../../src/services/session_storage/routing'
import { handleSessionStorageRequest, sessionStorageRpc, startSessionStorageConsumer } from '../../src/services/session_storage/rpc'

const saved = { ...process.env }, phone = '999123456789'
const config = (owner: string) => ({ provider: 'zapo', server: owner, sessionStorage: {
  backend: 'sqlite', storageId: 'abdec123-1234-4123-8123-123456789012', owner, generation: 7, state: 'active',
} }) as any
const request = () => ({ phone, generation: 7, operation: 'data.loadUnoId', args: ['provider-id'] })
const loadUnoId = jest.fn(async () => 'persisted-uno-id')

beforeEach(() => {
  process.env = { ...saved }
  delete process.env.UNOAPI_SERVER_NAME; delete process.env.UNOAPI_STORAGE_WORKER_ID
  process.env.UNOAPI_PROCESS_ROLE = 'worker'
  jest.clearAllMocks()
  jest.mocked(getConfigRedis).mockResolvedValue(config('server_1'))
  jest.mocked(getDataStoreSqlite).mockResolvedValue({ loadUnoId } as any)
})
afterEach(() => { process.env = { ...saved } })

test.each([undefined, ''])('an existing server_1 SQLite session works without redundant server/worker ENV (server=%s)', async server => {
  if (server !== undefined) process.env.UNOAPI_SERVER_NAME = server
  const stored = config('server_1'), before = JSON.stringify(stored)
  jest.mocked(getConfigRedis).mockResolvedValue(stored)
  expect(storageWorkerIdentity()).toMatchObject({ valid: true, server: 'server_1', worker: 'server_1' })
  expect(storageOwner()).toBe('server_1')
  expect(await startSessionStorageConsumer()).toEqual({ started: true })
  expect(jest.mocked(amqpConsume).mock.calls.map(call => call[1])).toEqual([
    'unoapi.session-storage.server_1.identity', 'unoapi.session-storage.server_1',
  ])
  expect(await handleSessionStorageRequest(request())).toEqual({ value: 'persisted-uno-id' })
  expect(getDataStoreSqlite).toHaveBeenCalledWith(phone, stored)
  expect(JSON.stringify(stored)).toBe(before)
})

test('a persisted worker_1 owner is never inferred, renamed or opened by the default server_1 worker', async () => {
  const stored = config('worker_1'), before = JSON.stringify(stored)
  jest.mocked(getConfigRedis).mockResolvedValue(stored)
  expect(await handleSessionStorageRequest(request())).toEqual({ storageError: 'session_storage_wrong_owner', status: 409 })
  expect(getDataStoreSqlite).not.toHaveBeenCalled()
  expect(JSON.stringify(stored)).toBe(before)
  process.env.UNOAPI_SERVER_NAME = 'worker_1'
  expect(storageWorkerIdentity()).toMatchObject({ valid: true, server: 'worker_1', worker: 'worker_1' })
  expect(await handleSessionStorageRequest(request())).toEqual({ value: 'persisted-uno-id' })
  expect(JSON.stringify(stored)).toBe(before)
})

test.each(['worker_1', 'worker_2'])('explicit multiworker identity %s does not consume or open another owner', async owner => {
  process.env.UNOAPI_SERVER_NAME = owner
  expect(await startSessionStorageConsumer()).toEqual({ started: true })
  expect(jest.mocked(amqpConsume).mock.calls.map(call => call[1])).toEqual([
    `unoapi.session-storage.${owner}.identity`, `unoapi.session-storage.${owner}`,
  ])
  const other = owner === 'worker_1' ? 'worker_2' : 'worker_1'
  jest.mocked(getConfigRedis).mockResolvedValue(config(other))
  expect(await handleSessionStorageRequest(request())).toMatchObject({ storageError: 'session_storage_wrong_owner', status: 409 })
  expect(getDataStoreSqlite).not.toHaveBeenCalled()
})

test.each(['server_1', 'worker_1'])('Web routes to persisted %s and a matching worker reads the unchanged generation', async owner => {
  const stored = config(owner), before = JSON.stringify(stored)
  process.env.UNOAPI_PROCESS_ROLE = 'web'
  jest.mocked(getConfigRedis).mockResolvedValue(stored)
  jest.mocked(amqpRpc).mockImplementation(async (_exchange, _queue, _key, payload) => {
    const environment = { ...process.env }
    try {
      process.env.UNOAPI_PROCESS_ROLE = 'worker'
      if (owner === 'worker_1') process.env.UNOAPI_SERVER_NAME = owner
      else delete process.env.UNOAPI_SERVER_NAME
      delete process.env.UNOAPI_STORAGE_WORKER_ID
      expect(storageWorkerIdentity()).toMatchObject({ valid: true, server: owner })
      return await handleSessionStorageRequest(payload)
    } finally { process.env = environment }
  })
  expect(await sessionStorageRpc(phone, stored, 'data.loadUnoId', ['provider-id'])).toBe('persisted-uno-id')
  expect(amqpRpc).toHaveBeenCalledWith(expect.any(String), `unoapi.session-storage.${owner}.identity`, '',
    expect.objectContaining({ phone, generation: 7 }), expect.objectContaining({ maxRetries: 0 }))
  expect(JSON.stringify(stored)).toBe(before)
  expect(process.env.UNOAPI_PROCESS_ROLE).toBe('web')
})

test('a Web or unspecified process role still cannot open local SQLite through the default identity', async () => {
  process.env.UNOAPI_PROCESS_ROLE = 'web'
  expect(await handleSessionStorageRequest(request())).toMatchObject({ storageError: 'session_storage_wrong_owner', status: 409 })
  delete process.env.UNOAPI_PROCESS_ROLE
  expect(await handleSessionStorageRequest(request())).toMatchObject({ storageError: 'session_storage_wrong_owner', status: 409 })
  expect(getDataStoreSqlite).not.toHaveBeenCalled()
})
