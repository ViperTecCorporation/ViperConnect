import { StorageReadLimiter, storageReadLimits } from '../../src/services/session_storage/read_limiter'
import { amqpRpcLimits } from '../../src/services/amqp_rpc_client'

const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const limits = { active: 2, perScope: 1, pending: 4, perScopePending: 3, bytes: 128, entryBytes: 64 }

test('fair bounded reads wait without blocking a different scope, then release all state on success/failure', async () => {
  const gate = new StorageReadLimiter(limits), releases: Array<(value: string) => void> = []
  const load = jest.fn(() => new Promise<string>(resolve => releases.push(resolve)))
  const end = Date.now() + 10000
  const tasks = [gate.run('one', 10, end, load), gate.run('one', 10, end, load), gate.run('two', 10, end, load)]
  await tick(); expect(load).toHaveBeenCalledTimes(2)
  expect(gate.snapshot()).toEqual({ active: 2, pending: 3, waiting: 1, bytes: 30, scopes: 2 })
  releases[0]('first'); await tick(); expect(load).toHaveBeenCalledTimes(3)
  releases[1]('other'); releases[2]('second')
  expect(await Promise.all(tasks)).toEqual(['first', 'second', 'other'])
  await tick(); expect(gate.snapshot()).toEqual({ active: 0, pending: 0, waiting: 0, bytes: 0, scopes: 0 })
  await expect(gate.run('one', 10, end, async () => { throw new Error('read-failed') })).rejects.toThrow('read-failed')
  await tick(); expect(gate.snapshot().scopes).toBe(0)
})

test('count, per-scope, per-entry and total-byte limits fail explicitly without starting rejected work', async () => {
  const gate = new StorageReadLimiter(limits), release: Array<() => void> = []
  const load = jest.fn(() => new Promise<void>(resolve => release.push(resolve)))
  const end = Date.now() + 10000
  const tasks = Array.from({ length: 3 }, () => gate.run('one', 10, end, load))
  await expect(gate.run('one', 1, end, load)).rejects.toMatchObject({ code: 503, title: 'session_storage_busy' })
  tasks.push(gate.run('two', 10, end, load))
  await expect(gate.run('three', 1, end, load)).rejects.toMatchObject({ title: 'session_storage_busy' })
  await tick()
  for (let i = 0; i < tasks.length; i++) { release[i]?.(); await tick() }
  await Promise.all(tasks); await tick()
  await expect(gate.run('one', 65, end, load)).rejects.toMatchObject({ title: 'session_storage_busy' })
  const byteGate = new StorageReadLimiter({ ...limits, bytes: 15 })
  let finish!: () => void
  const held = byteGate.run('one', 10, end, () => new Promise<void>(resolve => { finish = resolve }))
  await expect(byteGate.run('two', 10, end, load)).rejects.toMatchObject({ title: 'session_storage_busy' })
  await tick(); finish(); await held; await tick()
  expect(byteGate.snapshot().bytes).toBe(0)
})

test('the original deadline expires in admission without invoking the waiting callback', async () => {
  jest.useFakeTimers()
  const gate = new StorageReadLimiter(limits)
  let finish!: () => void
  try {
    const held = gate.run('one', 1, Date.now() + 1000, () => new Promise<void>(resolve => { finish = resolve }))
    const waiting = jest.fn(async () => 'must-not-publish')
    const expired = expect(gate.run('one', 1, Date.now() + 50, waiting)).rejects.toMatchObject({ title: 'session_storage_request_expired' })
    await tick(); jest.advanceTimersByTime(50); await expired
    expect(waiting).not.toHaveBeenCalled(); expect(gate.snapshot()).toMatchObject({ pending: 1, waiting: 0, bytes: 1 })
    await expect(gate.run('two', 1, Date.now(), waiting)).rejects.toMatchObject({ title: 'session_storage_request_expired' })
    finish(); await held; await tick(); expect(gate.snapshot().scopes).toBe(0)
  } finally { jest.useRealTimers() }
})

test('read capacity obeys the same validated custom transport ENV limits, including tiny configurations', () => {
  expect(amqpRpcLimits({})).toEqual({ pending: 64, perScope: 8, bytes: 16777216, reserved: 8 })
  expect(amqpRpcLimits({ AMQP_RPC_MAX_PENDING: '-1', AMQP_RPC_MAX_PER_SCOPE: '9999', AMQP_RPC_MAX_PENDING_BYTES: 'NaN' })).toEqual(amqpRpcLimits({}))
  expect(storageReadLimits(amqpRpcLimits({ AMQP_RPC_MAX_PENDING: '12', AMQP_RPC_MAX_PER_SCOPE: '2', AMQP_RPC_MAX_PENDING_BYTES: '1024' })))
    .toMatchObject({ active: 3, perScope: 1, bytes: 1024, entryBytes: 1024 })
  expect(storageReadLimits(amqpRpcLimits({ AMQP_RPC_MAX_PENDING: '1', AMQP_RPC_MAX_PER_SCOPE: '1' }))).toMatchObject({ active: 1, perScope: 1 })
})
