jest.mock('../../src/amqp', () => ({ amqpRpc: jest.fn(), amqpConsume: jest.fn() }))
jest.mock('../../src/services/config_redis', () => ({ getConfigRedis: jest.fn() }))
jest.mock('../../src/services/session_storage/runtime', () => ({ executeStorageOperation: jest.fn(async () => ({ accepted: true })) }))
jest.mock('../../src/services/session_storage/standalone_web_worker', () => ({ executeStandaloneWebOperation: jest.fn(async () => ({ available: true })) }))
import { amqpRpc } from '../../src/amqp'
import { getConfigRedis } from '../../src/services/config_redis'
import { executeStorageOperation } from '../../src/services/session_storage/runtime'
import { executeStandaloneWebOperation } from '../../src/services/session_storage/standalone_web_worker'
import { sessionStorageRpc, handleSessionStorageRequest } from '../../src/services/session_storage/rpc'
import { storageReadTimeout } from '../../src/services/session_storage/rpc_deadline'
import { RpcTransportError } from '../../src/services/amqp_rpc_client'
import { NonRetryableQueueError } from '../../src/services/non_retryable_queue_error'
import { storageReadLimiter } from '../../src/services/session_storage/read_limiter'

const microtasks = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

const phone = '999123456789', savedEnv = { ...process.env }
beforeEach(() => { jest.clearAllMocks(); process.env.UNOAPI_STORAGE_WORKER_ID = 'owner'; jest.mocked(getConfigRedis).mockResolvedValue({ server: 'owner' } as any); jest.mocked(amqpRpc).mockResolvedValue({ value: { ok: true } }) })
afterEach(() => { process.env = { ...savedEnv } })
test('explicit read operations have bounded time and epoch deadlines; accepted mutations keep their existing timeout/semantics', async () => {
  await sessionStorageRpc(phone, { server: 'owner' } as any, 'query.contacts', [])
  const call = jest.mocked(amqpRpc).mock.calls[0], payload: any = call[3]
  expect(call[4]).toMatchObject({ maxRetries: 0 }); expect(call[4]?.timeoutMs).toBeGreaterThan(0); expect(call[4]?.timeoutMs).toBeLessThanOrEqual(15000)
  expect(payload.deadlineAt - payload.requestedAt).toBe(15000)
  await sessionStorageRpc(phone, { server: 'owner' } as any, 'restore', [{ confirm: true }])
  expect(jest.mocked(amqpRpc).mock.calls[1][4]).not.toHaveProperty('timeoutMs'); expect(jest.mocked(amqpRpc).mock.calls[1][3]).not.toHaveProperty('deadlineAt')
  for (const operation of ['backup', 'restore-upload', 'standalone.restore', 'data.setMessage', 'query.media', 'primary.auth.save']) expect(storageReadTimeout(operation)).toBeUndefined()
})
test('transport timeout/unavailability becomes an explicit safe 503 without raw queue/credentials in the error', async () => {
  jest.mocked(amqpRpc).mockRejectedValue(new Error('timeout private://secret@host'))
  await expect(sessionStorageRpc(phone, { server: 'owner' } as any, 'query.contacts')).rejects.toMatchObject({ code: 503, title: 'session_storage_worker_unavailable' })
})

test('an uncertain published mutation is terminal for automatic job retries, while pre-publication rejection is safely retryable', async () => {
  jest.mocked(amqpRpc).mockRejectedValue(new RpcTransportError('timeout', true))
  const error = await sessionStorageRpc(phone, { server: 'owner' } as any, 'data.setMessage', []).catch(value => value)
  expect(error).toBeInstanceOf(NonRetryableQueueError)
  expect(error).toMatchObject({ code: 503, title: 'session_storage_result_uncertain', resultUncertain: true })
  jest.mocked(amqpRpc).mockRejectedValue(new RpcTransportError('busy', false))
  await expect(sessionStorageRpc(phone, { server: 'owner' } as any, 'data.setMessage', [])).rejects.toMatchObject({ code: 503, title: 'session_storage_worker_unavailable' })
  jest.mocked(amqpRpc).mockRejectedValue(new RpcTransportError('unroutable', true))
  const returned = await sessionStorageRpc(phone, { server: 'owner' } as any, 'data.setMessage', []).catch(value => value)
  expect(returned).not.toBeInstanceOf(NonRetryableQueueError)
  expect(returned).toMatchObject({ code: 503, title: 'session_storage_worker_unavailable' })
})

test('same in-flight reads coalesce without sharing different arguments or generations and each caller decodes its own value', async () => {
  let release!: (value: any) => void
  jest.mocked(amqpRpc).mockImplementation(() => new Promise(resolve => { release = resolve }))
  const a = sessionStorageRpc<any>(phone, { server: 'owner' } as any, 'data.loadUnoId', ['id'])
  const b = sessionStorageRpc<any>(phone, { server: 'owner' } as any, 'data.loadUnoId', ['id'])
  await Promise.resolve(); await Promise.resolve(); expect(amqpRpc).toHaveBeenCalledTimes(1)
  release({ value: { mutable: 'original' } }); const [one,two] = await Promise.all([a,b])
  one.mutable = 'changed'; expect(two.mutable).toBe('original')
})
test('expired or malformed reads are rejected before config lookup or owner-side effects', async () => {
  const request = { phone, operation: 'query.contacts', generation: 0, args: [], requestedAt: Date.now() - 20000, deadlineAt: Date.now() - 5000 }
  expect(await handleSessionStorageRequest(request)).toEqual({ storageError: 'session_storage_request_expired', status: 503 })
  expect(getConfigRedis).not.toHaveBeenCalled(); expect(executeStorageOperation).not.toHaveBeenCalled()
})
test('an already accepted mutation is not silently cancelled by a client-supplied expired read deadline', async () => {
  expect(await handleSessionStorageRequest({ phone, operation: 'restore', generation: 0, args: [], requestedAt: 1, deadlineAt: 2 })).toEqual({ value: { accepted: true } })
  expect(executeStorageOperation).toHaveBeenCalledTimes(1)
})
test('standalone owner RPC does not resolve or create an absent session configuration', async () => {
  expect(await handleSessionStorageRequest({ phone, targetOwner: 'owner', operation: 'standalone.capability', generation: 0, args: [] })).toEqual({ value: { available: true } })
  expect(getConfigRedis).not.toHaveBeenCalled(); expect(executeStandaloneWebOperation).toHaveBeenCalledWith(phone, 'owner', 'standalone.capability', [])
})

test.each(['query.contact-changes', 'query.contact-observation'])('contact replication read %s has no retry and expires before owner work', async operation => {
  await sessionStorageRpc(phone, { server: 'owner' } as any, operation, [])
  expect(jest.mocked(amqpRpc).mock.calls[0][4]).toMatchObject({ maxRetries: 0 })
  expect(jest.mocked(amqpRpc).mock.calls[0][4]?.timeoutMs).toBeLessThanOrEqual(15000)
  expect(await handleSessionStorageRequest({ phone, operation, generation: 0, args: [], requestedAt: 1, deadlineAt: 15001 })).toEqual({ storageError: 'session_storage_request_expired', status: 503 })
  expect(getConfigRedis).not.toHaveBeenCalled(); expect(executeStorageOperation).not.toHaveBeenCalled()
})

test.each(['compat.get', 'compat.keys'])('%s is a deadline-bound coalesced read; compat mutations remain unmodified', async operation => {
  let release!: (value: any) => void
  jest.mocked(amqpRpc).mockImplementation(() => new Promise(resolve => { release = resolve }))
  const first = sessionStorageRpc(phone, { server: 'owner' } as any, operation, ['key'])
  const second = sessionStorageRpc(phone, { server: 'owner' } as any, operation, ['key'])
  await Promise.resolve(); await Promise.resolve()
  expect(amqpRpc).toHaveBeenCalledTimes(1)
  expect(jest.mocked(amqpRpc).mock.calls[0][3]).toMatchObject({ requestedAt: expect.any(Number), deadlineAt: expect.any(Number) })
  release({ value: 'read' }); expect(await Promise.all([first, second])).toEqual(['read', 'read'])
  expect(storageReadTimeout('compat.set')).toBeUndefined(); expect(storageReadTimeout('compat.delete')).toBeUndefined()
})

test('admission wait consumes the original read deadline and never publishes expired work', async () => {
  jest.useFakeTimers()
  const releases: Array<(value: any) => void> = []
  jest.mocked(amqpRpc).mockImplementation(() => new Promise(resolve => releases.push(resolve)))
  try {
    const held = Array.from({ length: 4 }, (_, i) => sessionStorageRpc(phone, { server: 'owner' } as any, 'query.contacts', [{ search: `held-${i}` }]))
    await microtasks(); expect(amqpRpc).toHaveBeenCalledTimes(4)
    const shortened = sessionStorageRpc(phone, { server: 'owner' } as any, 'query.contacts', [{ search: 'shortened' }])
    await microtasks(); jest.advanceTimersByTime(2000)
    releases[0]({ value: 'first' }); await microtasks()
    const next: any = jest.mocked(amqpRpc).mock.calls[4]
    expect(next[4].timeoutMs).toBe(13000)
    expect(next[3].deadlineAt - next[3].requestedAt).toBe(15000)
    const never = sessionStorageRpc(phone, { server: 'owner' } as any, 'query.contacts', [{ search: 'expired-before-publish' }])
    const expired = expect(never).rejects.toMatchObject({ code: 503, title: 'session_storage_request_expired' })
    await microtasks(); jest.advanceTimersByTime(15000); await expired
    expect(amqpRpc).toHaveBeenCalledTimes(5)
    releases.slice(1).forEach(release => release({ value: 'done' }))
    await Promise.all([...held, shortened]); await microtasks()
    expect(storageReadLimiter.snapshot()).toEqual({ active: 0, pending: 0, waiting: 0, bytes: 0, scopes: 0 })
  } finally { jest.useRealTimers() }
})

test('a mutation bypasses read admission and fences sharing without retrying or merging different generations/arguments', async () => {
  const releases: Array<(value: any) => void> = []
  jest.mocked(amqpRpc).mockImplementation(() => new Promise(resolve => releases.push(resolve)))
  const config = { server: 'owner', sessionStorage: { generation: 1 } } as any
  const first = sessionStorageRpc(phone, config, 'compat.get', ['key'])
  const mutation = sessionStorageRpc(phone, config, 'compat.set', ['key', 'new'])
  const fresh = sessionStorageRpc(phone, config, 'compat.get', ['key'])
  const different = sessionStorageRpc(phone, config, 'compat.get', ['other-key'])
  const generation = sessionStorageRpc(phone, { ...config, sessionStorage: { generation: 2 } }, 'compat.get', ['key'])
  await microtasks()
  expect(amqpRpc).toHaveBeenCalledTimes(5)
  expect(jest.mocked(amqpRpc).mock.calls.filter(call => (call[3] as any).operation === 'compat.set')).toHaveLength(1)
  releases.forEach(release => release({ value: 'ok' }))
  await Promise.all([first, mutation, fresh, different, generation]); await microtasks()
  expect(storageReadLimiter.snapshot().pending).toBe(0)
})
