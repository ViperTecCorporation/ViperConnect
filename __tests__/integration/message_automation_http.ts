jest.mock('../../src/defaults', () => ({ ...jest.requireActual('../../src/defaults'), UNOAPI_AUTH_TOKEN: 'synthetic-root-token', WEBHOOK_CB_ENABLED: false }))
jest.mock('../../src/amqp', () => ({ amqpPublish: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../../src/services/rate_limit', () => ({ allowSend: jest.fn().mockResolvedValue({ allowed: true }) }))
jest.mock('../../src/services/meta_alias', () => ({ resolveSessionPhoneByMetaId: jest.fn(async id => id === 'synthetic-meta-phone-id' ? '14155550101' : id) }))
jest.mock('../../src/services/queued_webhook', () => ({ ...jest.requireActual('../../src/services/queued_webhook'), readWebhookBindings: jest.fn() }))
jest.mock('../../src/services/messages/session_message_status', () => ({ recordSessionWebhookStatuses: jest.fn().mockResolvedValue(undefined) }))

import request from 'supertest'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mock } from 'jest-mock-extended'
import { App } from '../../src/app'
import Security from '../../src/services/security'
import { IncomingAmqp } from '../../src/services/incoming_amqp'
import { OutgoingAmqp } from '../../src/services/outgoing_amqp'
import { OutgoingCloudApi } from '../../src/services/outgoing_cloud_api'
import { IncomingJob } from '../../src/jobs/incoming'
import { OutgoingJob } from '../../src/jobs/outgoing'
import { defaultConfig, type Config } from '../../src/services/config'
import type { Incoming } from '../../src/services/incoming'
import type { Outgoing } from '../../src/services/outgoing'
import type { SessionStore } from '../../src/services/session_store'
import { getDataStoreSqlite } from '../../src/services/session_storage/data_store_sqlite'
import { openSessionDatabase, closeAllSessionDatabases } from '../../src/services/session_storage/database'
import { readWebhookBindings } from '../../src/services/queued_webhook'
import { amqpPublish } from '../../src/amqp'
import { UNOAPI_SERVER_NAME } from '../../src/defaults'

const phone = '14155550101', recipient = '14155550102', providerId = 'SYNTHETIC_PROVIDER_PARTNER_ID'
const automation = { source: 'vipererp', type: 'payment_reminder', reference_id: 'synthetic-123456' }
let root: string, receiver: Server, app: App, config: Config, provider: Incoming
let oldEnv: NodeJS.ProcessEnv
const received: any[] = []
const wire = (value: any) => JSON.parse(JSON.stringify(value))
beforeAll(async () => {
  oldEnv = { ...process.env }; process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_STORAGE_WORKER_ID = UNOAPI_SERVER_NAME
  root = mkdtempSync(join(tmpdir(), 'viperconnect-automation-synthetic-'))
  config = { ...defaultConfig, provider: 'zapo', server: UNOAPI_SERVER_NAME, outgoingIdempotency: false,
    baseStore: root, sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner: UNOAPI_SERVER_NAME, generation: 1, state: 'active', fixture: true } } as Config
  openSessionDatabase(phone, config, { create: true })
  const dataStore = await getDataStoreSqlite(phone, config)
  config.getStore = async () => ({ dataStore } as any)
  receiver = createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk }); req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(200).end('{}') })
  })
  receiver.listen(0, '127.0.0.1'); await once(receiver, 'listening')
  const port = (receiver.address() as any).port
  config.webhooks = [{ ...defaultConfig.webhooks[0], id: 'synthetic-viperchat', urlAbsolute: `http://127.0.0.1:${port}/webhooks/whatsapp/${phone}`,
    sendNewMessages: true, sendIncomingMessages: true, sendOutgoingMessages: true }]
  ;(readWebhookBindings as jest.Mock).mockImplementation(async () => config.webhooks)
  provider = mock<Incoming>()
  ;(provider.send as jest.Mock).mockImplementation(async (_phone, payload, options) => {
    expect(payload).not.toHaveProperty('automation')
    expect(await dataStore.loadMessageAutomation!(options.unoMessageId)).toEqual(automation)
    await dataStore.setUnoId(providerId, options.unoMessageId)
    await dataStore.setKey(providerId, { id: providerId, fromMe: true, remoteJid: recipient })
    await dataStore.setKey(options.unoMessageId, { id: providerId, fromMe: true, remoteJid: recipient })
    return { ok: { messages: [{ id: options.unoMessageId }] } }
  })
  const sessions = mock<SessionStore>(); sessions.getTokens.mockImplementation(async id => id === phone ? ['synthetic-session-token'] : [])
  const security = new Security(sessions)
  app = new App(new IncomingAmqp(async () => config), mock<Outgoing>(), '', async () => config,
    sessions, jest.fn(), jest.fn(), {} as any, {} as any, security.run.bind(security))
})
afterAll(async () => {
  if (app) await new Promise<void>(resolve => app.socket.close(() => resolve()))
  if (receiver) await new Promise<void>(resolve => receiver.close(() => resolve()))
  closeAllSessionDatabases()
  if (root) {
    if (!resolve(root).startsWith(resolve(tmpdir()) + '\\') && !resolve(root).startsWith(resolve(tmpdir()) + '/')) throw new Error('unsafe_synthetic_cleanup')
    rmSync(root, { recursive: true, force: true })
  }
  process.env = oldEnv
})
test('authenticated API -> JSON queues -> SQLite -> stripped provider -> local HTTP partner echo', async () => {
  const payload = { to: recipient, type: 'text', text: { body: 'Synthetic only; no WhatsApp send' }, automation }
  expect((await request(app.server).post(`/v15.0/${phone}/messages`).send(payload)).status).toBe(401)
  expect((await request(app.server).post('/v15.0/14155550199/messages').set('Authorization', 'Bearer synthetic-session-token').send(payload)).status).toBe(403)
  expect(amqpPublish).not.toHaveBeenCalled()
  const accepted = await request(app.server).post('/v15.0/synthetic-meta-phone-id/messages').set('Authorization', 'Bearer synthetic-session-token').send(payload)
  expect(accepted.status).toBe(200)
  const id = accepted.body.messages[0].id
  const queued = wire((amqpPublish as jest.Mock).mock.calls[0][3])
  expect(queued.id).toBe(id); expect(queued.payload.automation).toEqual(automation)
  const outgoing = new OutgoingAmqp(async () => config)
  await new IncomingJob(provider, outgoing, async () => config).consume(phone, queued)
  const echoJob = (amqpPublish as jest.Mock).mock.calls.map(call => call[3]).find(event => event.payload?.entry?.[0]?.changes?.[0]?.value?.message_echoes)
  expect(echoJob).toBeDefined()
  const transport = new OutgoingCloudApi(async () => config, jest.fn(async () => false), jest.fn())
  const job = new OutgoingJob(async () => config, transport)
  await job.consume(phone, wire(echoJob))
  expect(received[0].entry[0].changes[0].value.message_echoes[0]).toMatchObject({ id, provider_message_id: providerId, automation })
  // Retry of the same webhook, and a replay without the inline block, retain the
  // same IDs and restore metadata from persisted storage; neither calls provider.
  await job.consume(phone, wire(echoJob))
  const replay = wire(echoJob); delete replay.payload.entry[0].changes[0].value.message_echoes[0].automation
  closeAllSessionDatabases()
  await job.consume(phone, replay)
  expect(received).toHaveLength(3)
  for (const event of received) expect(event.entry[0].changes[0].value.message_echoes[0]).toMatchObject({ id, provider_message_id: providerId, automation })
  expect(provider.send).toHaveBeenCalledTimes(1)
})
