import { EventEmitter } from 'node:events'
jest.mock('../../src/defaults', () => ({ ...jest.requireActual('../../src/defaults'), UNOAPI_META_GROUPS_ENABLED: true }))
jest.mock('../../src/services/redis', () => ({ BASE_KEY: 'unoapi-', redisKeys: jest.fn(), getGroup: jest.fn(), getContactName: jest.fn(),
  getContactInfo: jest.fn(), getPnForLid: jest.fn(), getLidForPn: jest.fn(), getProfilePicture: jest.fn(), setGroup: jest.fn(), redisSetIfNotExists: jest.fn() }))
jest.mock('../../src/amqp', () => ({ amqpRpc: jest.fn(), amqpConsume: jest.fn() }))
import { GroupsController } from '../../src/controllers/groups_controller'
import { amqpRpc } from '../../src/amqp'
import * as redis from '../../src/services/redis'
import { AmqpRpcClient } from '../../src/services/amqp_rpc_client'
import { sessionStorageRpc } from '../../src/services/session_storage/rpc'
import { storageReadLimiter } from '../../src/services/session_storage/read_limiter'
import { SendError } from '../../src/services/send_error'
import { IncomingAmqp } from '../../src/services/incoming_amqp'

const phone = '999123456789'
const config: any = { provider: 'zapo', server: 'synthetic-owner', sessionStorage: { backend: 'sqlite', owner: 'synthetic-owner',
  storageId: '00000000-0000-4000-8000-000000000001', generation: 1, state: 'active' } }
const response = () => ({ statusCode: 200, body: undefined as any, status(code: number) { this.statusCode = code; return this }, json(body: any) { this.body = body; return this } })
const immediate = () => new Promise(resolve => setImmediate(resolve))

test('672 groups and more than eight participants across three concurrent requests preserve order/paging without transport rejection; mutations bypass reads', async () => {
  jest.clearAllMocks()
  const ids = Array.from({ length: 672 }, (_, i) => `120363${String(i).padStart(8, '0')}@g.us`)
  const participants = Array.from({ length: 40 }, (_, i) => ({ id: `${880000000000 + i}@lid`, name: `Participant ${i}` }))
  let receive!: (message: any) => void, maxWaiting = 0, mutationExecutions = 0
  const operations: string[] = []
  const channel: any = Object.assign(new EventEmitter(), {
    assertQueue: async () => ({ queue: 'synthetic-reply' }),
    consume: async (_queue: string, callback: any) => { receive = callback; return { consumerTag: 'synthetic' } },
    close: async () => undefined, deleteQueue: async () => undefined,
    publish: (_exchange: string, _key: string, content: Buffer, properties: any, confirm: any) => {
      const request = JSON.parse(content.toString()), [key] = request.args
      operations.push(request.operation); maxWaiting = Math.max(maxWaiting, storageReadLimiter.snapshot().waiting)
      setImmediate(() => {
        let value: any
        if (request.operation === 'compat.keys') value = ids.map(id => `unoapi-group:${phone}:${id}`).reverse()
        else if (request.operation === 'compat.get' && key.startsWith('group:')) value = { subject: key.slice(6), participants }
        else if (request.operation === 'compat.get' && key.startsWith('pn:')) value = `${550000000000 + Number(key.slice(3).split('@')[0]) % 1000}@s.whatsapp.net`
        else if (request.operation === 'data.getImageUrl') value = 'https://example.invalid/synthetic-picture'
        else if (request.operation === 'data.setMessage') { mutationExecutions++; value = 'saved' }
        receive({ properties: { correlationId: properties.correlationId }, content: Buffer.from(JSON.stringify({ ok: true, result: { value } })) })
        confirm(null)
      })
      return true
    },
  })
  const connection: any = Object.assign(new EventEmitter(), { createConfirmChannel: async () => channel })
  const transport = new AmqpRpcClient(async () => connection)
  jest.mocked(amqpRpc).mockImplementation((exchange, queue, _key, payload: any, options: any) => transport.request({
    exchange, routingKey: queue, content: Buffer.from(JSON.stringify(payload)), properties: {}, timeoutMs: options.timeoutMs || 1000, scope: `${queue}:${payload.phone}`,
  }))
  jest.mocked(redis.redisKeys).mockImplementation(() => sessionStorageRpc(phone, config, 'compat.keys', ['groups']))
  jest.mocked(redis.getGroup).mockImplementation((_phone, jid) => sessionStorageRpc(phone, config, 'compat.get', [`group:${jid}`]))
  jest.mocked(redis.getPnForLid).mockImplementation((_phone, lid) => sessionStorageRpc(phone, config, 'compat.get', [`pn:${lid}`]))
  jest.mocked(redis.getContactInfo).mockImplementation((_phone, jid) => sessionStorageRpc(phone, config, 'compat.get', [`info:${jid}`]))
  jest.mocked(redis.redisSetIfNotExists).mockResolvedValue(false as any)
  const controller = new GroupsController({} as any, {} as any, {} as any, async () => ({ ...config,
    getStore: async () => ({ dataStore: { getImageUrl: (jid: string) => sessionStorageRpc(phone, config, 'data.getImageUrl', [jid]) } }),
  }) as any)
  const pages = [response(), response(), response()], offsets = [0, 31, 200], members = response()
  try {
    const lists = pages.map((res, i) => controller.list({ params: { phone }, query: { cursor: offsets[i], limit: 31 } } as any, res as any))
    const people = controller.participants({ params: { phone, groupId: ids[0] }, query: {} } as any, members as any)
    await immediate()
    const mutation = sessionStorageRpc(phone, config, 'data.setMessage', ['synthetic-message'])
    await Promise.all([...lists, people, mutation]); await immediate()
    pages.forEach((res, i) => {
      expect(res.statusCode).toBe(200)
      expect(res.body.groups.map((group: any) => group.id)).toEqual(ids.slice(offsets[i], offsets[i] + 31))
      expect(res.body.paging.cursors.after).toBe(String(offsets[i] + 31))
    })
    expect(members.statusCode).toBe(200)
    expect(members.body.participants.map((member: any) => member.user_id)).toEqual(participants.map(member => member.id))
    expect(members.body.participants.map((member: any) => member.name)).toEqual(participants.map(member => member.name))
    expect(mutationExecutions).toBe(1); expect(operations).toContain('data.setMessage')
    expect(maxWaiting).toBeGreaterThan(0)
    expect(transport.snapshot()).toMatchObject({ rejected: 0, timedOut: 0, pending: 0, pendingBytes: 0 })
    expect(storageReadLimiter.snapshot()).toEqual({ active: 0, pending: 0, waiting: 0, bytes: 0, scopes: 0 })
  } finally { await transport.close() }
})

test.each(['session_storage_busy', 'session_storage_request_expired'])('group list propagates %s as 503, never an empty success', async code => {
  jest.clearAllMocks()
  jest.mocked(redis.redisKeys).mockRejectedValue(new SendError(503, code))
  const result = response(), controller = new GroupsController({} as any, {} as any, {} as any)
  await controller.list({ params: { phone }, query: {} } as any, result as any)
  expect(result.statusCode).toBe(503); expect(result.body).toEqual({ error: code })
})

test('a group cache failure keeps the original 500 contract instead of returning a partial/empty list', async () => {
  jest.clearAllMocks()
  jest.mocked(redis.redisKeys).mockResolvedValue([`unoapi-group:${phone}:one@g.us`])
  jest.mocked(redis.getGroup).mockRejectedValue(new Error('synthetic-cache-failure'))
  const result = response(), controller = new GroupsController({} as any, {} as any, {} as any)
  await controller.list({ params: { phone }, query: {} } as any, result as any)
  expect(result.statusCode).toBe(500); expect(result.body).toEqual({ error: 'synthetic-cache-failure' })
})

test.each([['shared', [0, 0, 0], 5], ['distinct', [0, 5, 10], 15]] as const)(
  'real IncomingAmqp handles three meta group pages with %s cold photos without unadmitted RPCs', async (_kind, offsets, expectedPhotos) => {
    jest.clearAllMocks()
    const ids = Array.from({ length: 151 }, (_, i) => `120363${String(i).padStart(8, '0')}@g.us`)
    let receive!: (message: any) => void, pictureCalls = 0, mutations = 0
    const channel: any = Object.assign(new EventEmitter(), {
      assertQueue: async () => ({ queue: 'synthetic-cold-picture-reply' }),
      consume: async (_queue: string, callback: any) => { receive = callback; return { consumerTag: 'synthetic' } },
      close: async () => undefined, deleteQueue: async () => undefined,
      publish: (_exchange: string, _key: string, content: Buffer, properties: any, confirm: any) => {
        const payload = JSON.parse(content.toString())
        if (payload.action === 'groupProfilePicture') pictureCalls++
        if (payload.action === 'groupUpdateSubject') mutations++
        const reply = () => {
          let result: any
          if (payload.action === 'groupProfilePicture') result = { url: `https://example.invalid/${payload.args[0]}` }
          else if (payload.action === 'groupUpdateSubject') result = 'updated'
          else if (payload.operation === 'data.getImageUrl') result = { value: null }
          else throw new Error('unexpected-synthetic-operation')
          receive({ properties: { correlationId: properties.correlationId }, content: Buffer.from(JSON.stringify({ ok: true, result })) })
          confirm(null)
        }
        if (payload.action === 'groupProfilePicture') setTimeout(reply, 20)
        else setImmediate(reply)
        return true
      },
    })
    const transport = new AmqpRpcClient(async () => Object.assign(new EventEmitter(), { createConfirmChannel: async () => channel }) as any)
    jest.mocked(amqpRpc).mockImplementation((exchange, queue, routingKey, payload: any, options: any) => transport.request({
      exchange, routingKey: queue, content: Buffer.from(JSON.stringify(payload)), properties: {}, timeoutMs: options.timeoutMs || 1000,
      scope: `${queue}:${payload.phone || routingKey}`,
    }))
    jest.mocked(redis.redisKeys).mockResolvedValue(ids.map(id => `unoapi-group:${phone}:${id}`).reverse())
    jest.mocked(redis.getGroup).mockImplementation(async (_phone, jid) => ({ subject: jid, participants: [] }) as any)
    const incoming = new IncomingAmqp(async () => config)
    const controller = new GroupsController(incoming, {} as any, {} as any, async () => ({ ...config,
      getStore: async () => ({ dataStore: { getImageUrl: (jid: string) => sessionStorageRpc(phone, config, 'data.getImageUrl', [jid]) } }),
    }) as any)
    const pages = offsets.map(() => response())
    try {
      const requests = pages.map((res, i) => controller.list({ params: { phone }, query: { cursor: offsets[i], limit: 5 } } as any, res as any))
      await immediate()
      const mutation = incoming.groupUpdateSubject(phone, ids[150], 'synthetic-new-subject')
      await Promise.all([...requests, mutation]); await immediate()
      pages.forEach((res, i) => {
        expect(res.statusCode).toBe(200)
        expect(res.body.groups.map((group: any) => group.id)).toEqual(ids.slice(offsets[i], offsets[i] + 5))
        expect(res.body.paging.cursors.after).toBe(String(offsets[i] + 5))
      })
      expect(transport.snapshot()).toMatchObject({ rejected: 0, timedOut: 0, pending: 0, pendingBytes: 0 })
      expect(pictureCalls).toBe(expectedPhotos); expect(mutations).toBe(1)
      expect(storageReadLimiter.snapshot()).toEqual({ active: 0, pending: 0, waiting: 0, bytes: 0, scopes: 0 })
    } finally { await transport.close() }
  },
)
