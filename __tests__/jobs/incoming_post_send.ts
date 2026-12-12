jest.mock('../../src/amqp', () => ({ amqpPublish: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../../src/services/messages/session_message_status', () => ({ recordSessionWebhookStatuses: jest.fn().mockResolvedValue(undefined) }))
jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }))

import { Readable } from 'stream'
import fetch from 'node-fetch'
import { mock } from 'jest-mock-extended'
import { IncomingJob } from '../../src/jobs/incoming'
import type { Incoming } from '../../src/services/incoming'
import type { Outgoing } from '../../src/services/outgoing'
import type { DataStore } from '../../src/services/data_store'
import type { MediaStore } from '../../src/services/media_store'
import { defaultConfig } from '../../src/services/config'
import { UNOAPI_SERVER_NAME } from '../../src/defaults'
import { recordSessionWebhookStatuses } from '../../src/services/messages/session_message_status'
import { amqpPublish } from '../../src/amqp'

const phone = '14155550101', publicId = 'synthetic-public-id', providerId = 'synthetic-provider-id'
const payload = { to: 'synthetic-group@g.us', type: 'document', document: { link: 'http://media.invalid/synthetic.apk', filename: 'synthetic.apk', mime_type: 'application/vnd.android.package-archive' } }
const envelope = () => ({ id: publicId, payload, options: {} })
const cacheResponse = () => ({ ok: true, status: 200, body: Readable.from([Buffer.alloc(1024)]), arrayBuffer: async () => Buffer.alloc(1024) })

function fixture(idempotency = true) {
  const incoming = mock<Incoming>(), outgoing = mock<Outgoing>(), dataStore = mock<DataStore>(), mediaStore = mock<MediaStore>()
  let acknowledged = false, media: any
  dataStore.loadKey.mockImplementation(async () => acknowledged ? { id: providerId, remoteJid: payload.to, fromMe: true } : undefined)
  dataStore.loadProviderId.mockResolvedValue(providerId)
  dataStore.setUnoId.mockResolvedValue(publicId)
  dataStore.loadMediaPayload.mockImplementation(async () => media)
  dataStore.setMediaPayload.mockImplementation(async (_id, value) => { media = value })
  mediaStore.saveMediaBuffer.mockResolvedValue(true)
  mediaStore.saveMediaStream.mockImplementation(async (_name, stream) => { for await (const _chunk of stream) { /* drain synthetic bytes */ } return true })
  incoming.send.mockImplementation(async () => { acknowledged = true; return { ok: { messages: [{ id: publicId }] } } })
  const config = { ...defaultConfig, provider: 'zapo' as const, server: UNOAPI_SERVER_NAME, outgoingIdempotency: idempotency,
    webhooks: [{ ...defaultConfig.webhooks[0], sendNewMessages: true, sendUpdateMessages: true }],
    getStore: async () => ({ dataStore, mediaStore }) as any }
  const job = new IncomingJob(incoming, outgoing, async () => config)
  const statuses = () => (outgoing.sendHttp as jest.Mock).mock.calls.flatMap(call => call[2]?.entry?.[0]?.changes?.[0]?.value?.statuses || [])
  return { incoming, outgoing, dataStore, mediaStore, job, statuses, config }
}

beforeEach(() => { jest.clearAllMocks(); (fetch as unknown as jest.Mock).mockResolvedValue(cacheResponse()) })

test('provider ACK is published before a pending cache download (production APK timing)', async () => {
  const f = fixture()
  let release!: (value: any) => void
  ;(fetch as unknown as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const consuming = f.job.consume(phone, envelope())
  try {
    for (let i = 0; i < 30 && !release; i++) await new Promise(resolve => setImmediate(resolve))
    expect(release).toBeDefined()
    expect(f.statuses()).toEqual(expect.arrayContaining([expect.objectContaining({ id: publicId, status: 'sent' })]))
  } finally { release?.(cacheResponse()); await consuming }
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
})

test.each([true, false])('post-ACK timeout resumes completion, never provider send; idempotency=%s', async idempotency => {
  const f = fixture(idempotency)
  ;(fetch as unknown as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('synthetic cache timeout'), { name: 'AbortError' }))
  await expect(f.job.consume(phone, envelope())).rejects.toThrow('synthetic cache timeout')
  expect(f.statuses()).toEqual(expect.arrayContaining([expect.objectContaining({ id: publicId, status: 'sent' })]))
  await f.job.consume(phone, envelope(), { countRetries: 2, maxRetries: 5 })
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  expect(f.mediaStore.saveMediaStream).toHaveBeenCalledTimes(1)
  expect(f.dataStore.setMediaPayload).toHaveBeenCalledWith(publicId, expect.objectContaining({ id: `${phone}/${publicId}` }))
  expect(f.statuses().some(status => status.status === 'failed')).toBe(false)
})

test('transport reset before provider ACK remains retryable and does not invent confirmation', async () => {
  const f = fixture()
  f.incoming.send.mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
  await expect(f.job.consume(phone, envelope(), { countRetries: 1, maxRetries: 5 })).rejects.toMatchObject({ code: 'ECONNRESET' })
  expect(f.statuses()).toHaveLength(0)
  await f.job.consume(phone, envelope(), { countRetries: 2, maxRetries: 5 })
  expect(f.incoming.send).toHaveBeenCalledTimes(2) // first attempt failed before the synthetic provider accepted it
  expect(f.statuses()).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'sent' })]))
})

test('receipt publication failure after ACK is retried without sending again or downloading before confirmation', async () => {
  const f = fixture()
  f.outgoing.sendHttp.mockRejectedValueOnce(new Error('synthetic webhook unavailable'))
  await expect(f.job.consume(phone, envelope())).rejects.toThrow('synthetic webhook unavailable')
  expect(fetch).not.toHaveBeenCalled()
  await f.job.consume(phone, envelope(), { countRetries: 2, maxRetries: 5 })
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  expect(f.statuses()).toEqual(expect.arrayContaining([expect.objectContaining({ id: publicId, status: 'sent' })]))
})

test('echo failure after caching resumes the echo without another download or provider send', async () => {
  const f = fixture()
  f.outgoing.sendHttp.mockImplementationOnce(async () => undefined).mockRejectedValueOnce(new Error('synthetic echo queue unavailable'))
  await expect(f.job.consume(phone, envelope())).rejects.toThrow('synthetic echo queue unavailable')
  await f.job.consume(phone, envelope(), { countRetries: 2, maxRetries: 5 })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(f.mediaStore.saveMediaStream).toHaveBeenCalledTimes(1)
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  const echoes = (f.outgoing.sendHttp as jest.Mock).mock.calls.flatMap(call => call[2]?.entry?.[0]?.changes?.[0]?.value?.messages || [])
  expect(echoes).toHaveLength(2) // at-least-once publication retains the same public/provider identities
  expect(echoes.every(echo => echo.id === publicId && echo.provider_message_id === providerId && echo.group_id === payload.to)).toBe(true)
})

test('media-ID payloads preserve their public echo without requiring a link or download', async () => {
  const f = fixture()
  await f.job.consume(phone, { id: publicId, payload: { to: payload.to, type: 'document', document: { id: 'existing-media', filename: 'existing.apk' } } })
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
  const echo = (f.outgoing.sendHttp as jest.Mock).mock.calls.find(call => call[2]?.entry?.[0]?.changes?.[0]?.value?.messages)?.[2]
  expect(echo.entry[0].changes[0].value.messages[0].document).toEqual({ id: 'existing-media', filename: 'existing.apk' })
})

test('text echo publication can also resume after ACK without a second provider send', async () => {
  const f = fixture(), text = { id: publicId, payload: { to: payload.to, type: 'text', text: { body: 'Synthetic text' } } }
  f.outgoing.sendHttp.mockImplementationOnce(async () => undefined).mockRejectedValueOnce(new Error('synthetic echo unavailable'))
  await expect(f.job.consume(phone, text)).rejects.toThrow('synthetic echo unavailable')
  await f.job.consume(phone, text)
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
  const echoes = (f.outgoing.sendHttp as jest.Mock).mock.calls.flatMap(call => call[2]?.entry?.[0]?.changes?.[0]?.value?.messages || [])
  expect(echoes).toHaveLength(2)
  expect(echoes.every(echo => echo.text.body === text.payload.text.body && echo.id === publicId)).toBe(true)
})

test.each(['delivered', 'read', 'played', 'deleted'])('a resumed ACK never regresses known %s state', async previous => {
  const f = fixture()
  f.dataStore.loadKey.mockResolvedValue({ id: providerId, fromMe: true, remoteJid: payload.to })
  f.dataStore.loadStatus.mockResolvedValue(previous as any)
  await f.job.consume(phone, envelope())
  expect(f.incoming.send).not.toHaveBeenCalled()
  expect(f.statuses()).toEqual([expect.objectContaining({ id: publicId, status: previous, provider_message_id: providerId })])
})

test.each(['read', 'played'])('provider %s arriving before public-ID mapping is not followed by regressive sent/delivered events', async previous => {
  const f = fixture()
  f.dataStore.loadStatus.mockImplementation(async id => id === providerId ? previous : undefined)
  await f.job.consume(phone, envelope())
  expect(f.statuses()).toEqual([expect.objectContaining({ status: previous })])
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
})

test('a foreign incoming key is not evidence that an outgoing send was accepted', async () => {
  const f = fixture()
  f.dataStore.loadKey.mockResolvedValue({ id: 'foreign-key', fromMe: false, remoteJid: payload.to })
  await f.job.consume(phone, envelope())
  expect(f.incoming.send).not.toHaveBeenCalled()
  expect(f.statuses()).toHaveLength(0)
  expect(fetch).not.toHaveBeenCalled()
})

test('an own key with a known failed status does not fabricate a successful receipt', async () => {
  const f = fixture()
  f.dataStore.loadKey.mockResolvedValue({ id: providerId, fromMe: true, remoteJid: payload.to })
  f.dataStore.loadStatus.mockResolvedValue('failed')
  await f.job.consume(phone, envelope())
  expect(f.incoming.send).not.toHaveBeenCalled()
  expect(f.statuses()).toHaveLength(0)
})

test.each([true, false])('an unavailable send guard fails closed rather than resending; idempotency=%s', async idempotency => {
  const f = fixture(idempotency)
  f.dataStore.loadKey.mockRejectedValue(new Error('synthetic guard unavailable'))
  await expect(f.job.consume(phone, envelope())).rejects.toThrow('synthetic guard unavailable')
  expect(f.incoming.send).not.toHaveBeenCalled()
  expect(f.statuses()).toHaveLength(0)
})

test('explicit provider failure wins over an accompanying ok ID, without cache, echo or sent status', async () => {
  const f = fixture()
  const failed = { object: 'whatsapp_business_account', entry: [{ id: phone, changes: [{ field: 'messages', value: {
    statuses: [{ id: providerId, status: 'failed', errors: [{ code: 463, title: 'synthetic restriction' }] }],
  } }] }] }
  f.incoming.send.mockResolvedValueOnce({ ok: { messages: [{ id: publicId }] }, error: failed })
  await f.job.consume(phone, envelope())
  expect(fetch).not.toHaveBeenCalled()
  expect(f.statuses()).toEqual([expect.objectContaining({ id: publicId, status: 'failed' })])
  expect(f.mediaStore.saveMediaStream).not.toHaveBeenCalled()
})

test('without webhooks the ACK is still recorded and published to the status queue before cache', async () => {
  const f = fixture()
  f.config.webhooks = []
  await f.job.consume(phone, envelope())
  expect(f.outgoing.sendHttp).not.toHaveBeenCalled()
  expect(recordSessionWebhookStatuses).toHaveBeenCalledWith(phone, expect.objectContaining({ object: 'whatsapp_business_account' }), f.config)
  expect(amqpPublish).toHaveBeenCalled()
  expect((recordSessionWebhookStatuses as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan((fetch as unknown as jest.Mock).mock.invocationCallOrder[0])
})
