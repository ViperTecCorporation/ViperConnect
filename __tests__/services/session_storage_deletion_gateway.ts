jest.mock('../../src/services/redis', () => ({ getRedis: jest.fn(), getSessionPhones: jest.fn() }))
jest.mock('../../src/services/config_redis', () => ({ getConfigRedis: jest.fn() }))
jest.mock('../../src/services/session_storage/rpc', () => ({ sessionStorageRpc: jest.fn() }))
import { getRedis } from '../../src/services/redis'
import { getConfigRedis } from '../../src/services/config_redis'
import { sessionStorageRpc } from '../../src/services/session_storage/rpc'
import { sessionStorageGateway, executeStorageOperation } from '../../src/services/session_storage/runtime'
import { deletionReceiptKey } from '../../src/services/session_storage/deletion'
import type { Config } from '../../src/services/config'
const phone = '9990100000200', id = '93b7b52a-64a9-4b56-b871-76adcdfac120'
const body = { phone, storageId: id, generation: 1, confirm: true, deleteHistory: true }
let values: Map<string, string>
beforeEach(() => { jest.clearAllMocks(); values = new Map(); jest.mocked(getRedis).mockResolvedValue({ get: jest.fn(async key => values.get(key) || null) } as any) })

test('a repeated confirmed deletion returns its durable task without reading config, opening SQLite or dispatching again', async () => {
  const receipt = { state: 'ready', phone, storageId: id, generation: 1, taskId: id }
  const task = { id, phone, operation: 'delete', status: 'ready', result: { deleted: true } }
  values.set(deletionReceiptKey(phone, body), JSON.stringify(receipt))
  values.set(`unoapi-session-storage:task:${phone}:${id}`, JSON.stringify(task))
  expect(await sessionStorageGateway.delete(phone, body)).toEqual(task)
  expect(getConfigRedis).not.toHaveBeenCalled(); expect(sessionStorageRpc).not.toHaveBeenCalled()
})

test('a missing or foreign receipt never becomes successful deletion', async () => {
  await expect(sessionStorageGateway.delete(phone, body)).rejects.toThrow('session_not_found')
  values.set(deletionReceiptKey(phone, body), JSON.stringify({ state: 'ready', phone: '9990100000201', storageId: id, generation: 1, taskId: id }))
  await expect(sessionStorageGateway.delete(phone, body)).rejects.toThrow('session_not_found')
  expect(sessionStorageRpc).not.toHaveBeenCalled()
})

test('a new registration prevents using an older deletion receipt as success', async () => {
  values.set(`unoapi-config:${phone}`, JSON.stringify({ sessionStorage: { storageId: 'new' } }))
  jest.mocked(getConfigRedis).mockResolvedValueOnce({ sessionStorage: { storageId: 'new', generation: 2 } } as Config)
  jest.mocked(sessionStorageRpc).mockRejectedValueOnce(new Error('generation changed'))
  await expect(sessionStorageGateway.delete(phone, body)).rejects.toThrow('unavailable')
  expect(sessionStorageRpc).toHaveBeenCalledWith(phone, expect.objectContaining({ sessionStorage: { storageId: 'new', generation: 2 } }), 'delete', [body])
})

test.each(['migrate', 'backup', 'metrics', 'query.contacts', 'restore', 'state.commands'])('deleting blocks owner operation %s before work', async operation => {
  await expect(executeStorageOperation(phone, { sessionStorage: { state: 'deleting' } } as Config, operation, [])).rejects.toThrow('operation_in_progress')
})
