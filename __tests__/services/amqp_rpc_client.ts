import { EventEmitter } from 'node:events'
import { AmqpRpcClient, RpcTransportError, RpcRequest } from '../../src/services/amqp_rpc_client'
import { StorageReadLimiter, storageReadLimits } from '../../src/services/session_storage/read_limiter'

const tick = () => new Promise(resolve => setImmediate(resolve))
const fixture = (limits?: { pending: number; perScope: number; bytes: number; reserved?: number }) => {
  const channels: any[] = []
  const connection = Object.assign(new EventEmitter(), {
    createConfirmChannel: jest.fn(async () => {
      const channel: any = Object.assign(new EventEmitter(), {
        assertQueue: jest.fn(async () => ({ queue: `reply-${channels.length}` })),
        consume: jest.fn(async (_queue, receive) => { channel.receive = receive; return { consumerTag: 'shared' } }),
        publish: jest.fn(() => true), deleteQueue: jest.fn(async () => undefined), close: jest.fn(async () => undefined),
      })
      channels.push(channel); return channel
    }),
  })
  const client = new AmqpRpcClient(async () => connection as any, limits)
  const request = (change: Partial<RpcRequest> = {}) => client.request({ exchange: 'business', routingKey: 'owner',
    content: Buffer.from('{"operation":"synthetic"}'), properties: { persistent: true }, timeoutMs: 1000, ...change })
  const reply = (channel: any, index: number, result: unknown, confirm = true) => {
    const call = channel.publish.mock.calls[index]
    channel.receive({ properties: { correlationId: call[3].correlationId }, content: Buffer.from(JSON.stringify({ ok: true, result })) })
    if (confirm) call[4](null)
  }
  return { connection, channels, client, request, reply }
}

test('1000 sequential requests reuse one queue/consumer and release entries, timers and byte budget', async () => {
  const f = fixture()
  try {
    for (let index = 0; index < 1000; index++) {
      const response = f.request(); await tick(); f.reply(f.channels[0], index, index)
      expect(await response).toBe(index)
    }
    expect(f.connection.createConfirmChannel).toHaveBeenCalledTimes(1)
    expect(f.channels[0].assertQueue).toHaveBeenCalledTimes(1)
    expect(f.channels[0].assertQueue.mock.calls[0][1]).toMatchObject({ arguments: { 'x-expires': 60000 } })
    expect(f.channels[0].consume).toHaveBeenCalledTimes(1)
    expect(f.client.snapshot()).toMatchObject({ pending: 0, pendingBytes: 0, completed: 1000, replyQueuesCreated: 1 })
  } finally { await f.client.close() }
})

test('concurrent initialization and out-of-order/duplicate/foreign replies cannot cross requests', async () => {
  const f = fixture()
  try {
    const responses = Array.from({ length: 40 }, () => f.request())
    await tick(); const c = f.channels[0]
    c.receive({ properties: { correlationId: 'foreign' }, content: Buffer.from('{"ok":true,"result":"wrong"}') })
    for (let index = 39; index >= 0; index--) { f.reply(c, index, index); f.reply(c, index, 'duplicate') }
    expect(await Promise.all(responses)).toEqual(Array.from({ length: 40 }, (_, index) => index))
    expect(f.client.snapshot()).toMatchObject({ lateReplies: 41, pending: 0, replyQueuesCreated: 1 })
  } finally { await f.client.close() }
})

test('waits for request publisher confirm even when server reply arrives first', async () => {
  const f = fixture(); let complete = false
  try {
    const response = f.request().then(value => { complete = true; return value })
    await tick(); f.reply(f.channels[0], 0, 'answer', false); await tick()
    expect(complete).toBe(false)
    f.channels[0].publish.mock.calls[0][4](null)
    expect(await response).toBe('answer')
  } finally { await f.client.close() }
})

test('global, per-session, reserved critical capacity and byte admission reject before publishing', async () => {
  const f = fixture({ pending: 4, perScope: 2, bytes: 10000, reserved: 1 })
  const active: Promise<any>[] = []
  try {
    active.push(f.request({ scope: 'tenant-one' }), f.request({ scope: 'tenant-one' }))
    await expect(f.request({ scope: 'tenant-one' })).rejects.toMatchObject({ reason: 'busy', published: false })
    active.push(f.request({ scope: 'tenant-two' }))
    await expect(f.request({ scope: 'tenant-three' })).rejects.toMatchObject({ reason: 'busy', published: false })
    active.push(f.request({ scope: 'identity', critical: true }))
    await expect(f.request({ critical: true })).rejects.toMatchObject({ reason: 'busy' })
    await tick(); expect(f.channels[0].publish).toHaveBeenCalledTimes(4)
    for (let index = 0; index < 4; index++) f.reply(f.channels[0], index, index)
    await Promise.all(active)
    await expect(f.request({ content: Buffer.alloc(10001) })).rejects.toMatchObject({ reason: 'busy', published: false })
    expect(f.client.snapshot()).toMatchObject({ pending: 0, pendingBytes: 0 })
  } finally { await f.client.close() }
})

test('the read scheduler respects a smaller custom transport scope while leaving an independent mutation slot', async () => {
  const custom = { pending: 12, perScope: 2, bytes: 10000, reserved: 8 }, f = fixture(custom)
  const gate = new StorageReadLimiter(storageReadLimits(custom))
  try {
    const reads = Array.from({ length: 40 }, () => gate.run('one', 10, Date.now() + 10000, () => f.request({ scope: 'one' })))
    const mutation = f.request({ scope: 'one' })
    let replied = 0
    while (replied < 41) {
      await tick()
      const c = f.channels[0]
      while (replied < c.publish.mock.calls.length) { f.reply(c, replied, replied); replied++ }
    }
    await Promise.all([...reads, mutation]); await tick()
    expect(f.client.snapshot()).toMatchObject({ rejected: 0, timedOut: 0, pending: 0, pendingBytes: 0, peakPending: 2 })
    expect(gate.snapshot()).toEqual({ active: 0, pending: 0, waiting: 0, bytes: 0, scopes: 0 })
  } finally { await f.client.close() }
})

test('broker block and drain pause unsent requests without adding per-request listeners', async () => {
  const f = fixture()
  try {
    const first = f.request(); await tick(); const c = f.channels[0]
    f.reply(c, 0, 1); await first
    f.connection.emit('blocked')
    const second = f.request(); const third = f.request(); await tick()
    expect(c.publish).toHaveBeenCalledTimes(1)
    c.publish.mockReturnValueOnce(false)
    f.connection.emit('unblocked'); await tick()
    expect(c.publish).toHaveBeenCalledTimes(2)
    c.emit('drain'); await tick(); expect(c.publish).toHaveBeenCalledTimes(3)
    f.reply(c, 2, 3); f.reply(c, 1, 2)
    expect(await Promise.all([second, third])).toEqual([2, 3])
    expect(c.listenerCount('drain')).toBe(1)
  } finally { await f.client.close() }
})

test.each(['nack', 'return', 'invalid', 'close', 'error', 'cancel'])('%s fails explicitly and never republishes accepted requests', async fault => {
  const f = fixture()
  const task = f.request(); const rejected = expect(task).rejects.toBeInstanceOf(Error)
  await tick(); const c = f.channels[0], call = c.publish.mock.calls[0]
  if (fault === 'nack') call[4](new Error('nack'))
  if (fault === 'return') c.emit('return', { properties: { correlationId: call[3].correlationId } })
  if (fault === 'invalid') c.receive({ properties: { correlationId: call[3].correlationId }, content: Buffer.from('broken') })
  if (fault === 'close') c.emit('close')
  if (fault === 'error') c.emit('error', new Error('failed'))
  if (fault === 'cancel') c.receive(null)
  if (fault === 'return' || fault === 'invalid') call[4](null)
  await rejected; expect(c.publish).toHaveBeenCalledTimes(1)
  await f.client.close()
  expect(f.client.snapshot()).toMatchObject({ pending: 0, pendingBytes: 0 })
})

test('reconnect creates one replacement queue; events from the old channel cannot cancel the new generation', async () => {
  const f = fixture()
  try {
    const task = f.request(); const rejected = expect(task).rejects.toMatchObject({ published: true })
    await tick(); const old = f.channels[0]; old.emit('close'); await rejected
    const fresh = f.request(); await tick(); expect(f.channels.length).toBe(2)
    old.receive(null); old.emit('error', new Error('old callback'))
    f.reply(f.channels[1], 0, 'fresh'); expect(await fresh).toBe('fresh')
    expect(f.connection.listenerCount('blocked')).toBe(1)
    expect(f.client.snapshot().replyQueuesCreated).toBe(2)
  } finally { await f.client.close() }
})

test('timeout distinguishes unsent versus potentially executed requests and late replies do not recreate state', async () => {
  const f = fixture()
  try {
    const first = f.request({ timeoutMs: 20 }); const rejected = expect(first).rejects.toMatchObject({ reason: 'timeout', published: true })
    await tick(); f.channels[0].publish.mock.calls[0][4](null); await rejected
    f.reply(f.channels[0], 0, 'late')
    f.connection.emit('blocked')
    await expect(f.request({ timeoutMs: 20 })).rejects.toMatchObject({ reason: 'timeout', published: false })
    expect(f.client.snapshot()).toMatchObject({ pending: 0, pendingBytes: 0, timedOut: 2, lateReplies: 1 })
  } finally { await f.client.close() }
})

test('closing while connect is unresolved prevents an orphan reply queue from being created later', async () => {
  let release!: (value: any) => void
  const connection = Object.assign(new EventEmitter(), { createConfirmChannel: jest.fn() })
  const client = new AmqpRpcClient(() => new Promise(resolve => { release = resolve }))
  const task = client.request({ exchange: 'e', routingKey: 'r', content: Buffer.from('{}'), properties: {}, timeoutMs: 1000 })
  const rejected = expect(task).rejects.toBeInstanceOf(RpcTransportError)
  await client.close(); release(connection); await rejected; await tick()
  expect(connection.createConfirmChannel).not.toHaveBeenCalled()
  expect(client.snapshot().pending).toBe(0)
})

test('a returned request still consumes quota until confirmation, then its retained bytes are released', async () => {
  const f = fixture({ pending: 2, perScope: 1, bytes: 10000 })
  try {
    const task = f.request({ scope: 'one' }); const rejected = expect(task).rejects.toMatchObject({ reason: 'unroutable' })
    await tick(); const c=f.channels[0], call=c.publish.mock.calls[0]
    c.emit('return',{properties:{correlationId:call[3].correlationId}}); await rejected
    expect(f.client.snapshot().pendingBytes).toBeGreaterThan(0)
    await expect(f.request({ scope: 'one' })).rejects.toMatchObject({ reason: 'busy', published: false })
    call[4](null); expect(f.client.snapshot()).toMatchObject({ pendingBytes: 0, unconfirmed: 0 })
  } finally { await f.client.close() }
})

test('unconfirmed timeout discards only the RPC channel, releasing confirm buffers rather than leaking them', async () => {
  const f = fixture()
  try {
    const task=f.request({timeoutMs:20}); const rejected=expect(task).rejects.toMatchObject({published:true,reason:'timeout'})
    await tick(); await rejected; await tick()
    expect(f.channels[0].close).toHaveBeenCalled()
    expect(f.client.snapshot()).toMatchObject({pending:0,unconfirmed:0,pendingBytes:0})
  } finally { await f.client.close() }
})

test('slow channel retirement retains quota and prevents replacement channels accumulating', async () => {
  const f = fixture({ pending: 2, perScope: 1, bytes: 10000 })
  let release!: () => void
  try {
    const task = f.request({ scope: 'one', timeoutMs: 20 })
    const rejected = expect(task).rejects.toMatchObject({ published: true, reason: 'timeout' })
    await tick()
    f.channels[0].deleteQueue.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    await rejected
    expect(f.client.snapshot()).toMatchObject({ pending: 0, unconfirmed: 1 })
    await expect(f.request({ scope: 'one' })).rejects.toMatchObject({ reason: 'busy', published: false })
    await expect(f.request({ scope: 'two', timeoutMs: 20 })).rejects.toMatchObject({ reason: 'timeout', published: false })
    expect(f.connection.createConfirmChannel).toHaveBeenCalledTimes(1)
    release(); await tick()
    const fresh = f.request({ scope: 'one' }); await tick()
    f.reply(f.channels[1], 0, 'recovered')
    expect(await fresh).toBe('recovered')
    expect(f.client.snapshot()).toMatchObject({ pending: 0, unconfirmed: 0, pendingBytes: 0 })
  } finally { release?.(); await f.client.close() }
})

test('remote errors and oversized replies never become success or retain payloads', async () => {
  const f=fixture({pending:4,perScope:2,bytes:1000})
  try {
    const first=f.request(); const failed=expect(first).rejects.toThrow('AMQP RPC failed')
    await tick(); const c=f.channels[0], call=c.publish.mock.calls[0]
    c.receive({properties:{correlationId:call[3].correlationId},content:Buffer.from('{"ok":false,"error":{"code":409}}')});call[4](null);await failed
    const second=f.request();const large=expect(second).rejects.toMatchObject({reason:'reply_budget_exceeded'})
    await tick();const next=c.publish.mock.calls[1];c.receive({properties:{correlationId:next[3].correlationId},content:Buffer.alloc(1001)});next[4](null);await large
    expect(f.client.snapshot()).toMatchObject({pending:0,pendingBytes:0,unconfirmed:0})
  } finally { await f.client.close() }
})

test('failed consumer initialization removes its own unused reply queue and the next request initializes cleanly', async () => {
  const f=fixture()
  const clock=jest.spyOn(Date,'now')
  const create=f.connection.createConfirmChannel.getMockImplementation()!
  f.connection.createConfirmChannel.mockImplementationOnce(async()=>{
    const channel=await create();channel.consume.mockRejectedValueOnce(new Error('synthetic_consume_refusal'));return channel
  })
  try {
    await expect(f.request()).rejects.toBeInstanceOf(Error)
    await tick()
    expect(f.channels[0].deleteQueue).toHaveBeenCalledWith('reply-1')
    await expect(f.request()).rejects.toBeInstanceOf(Error)
    expect(f.connection.createConfirmChannel).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(Date.now()+1001)
    const fresh=f.request();await tick();f.reply(f.channels[1],0,'recovered')
    expect(await fresh).toBe('recovered')
    expect(f.client.snapshot()).toMatchObject({pending:0,pendingBytes:0,replyConsumers:1})
  }finally{clock.mockRestore();await f.client.close()}
})
