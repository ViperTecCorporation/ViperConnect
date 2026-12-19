jest.mock('../../src/amqp', () => ({ amqpPublish: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../../src/services/messages/session_message_status', () => ({ recordSessionWebhookStatuses: jest.fn().mockResolvedValue(undefined) }))

import { mock } from 'jest-mock-extended'
import { IncomingJob } from '../../src/jobs/incoming'
import type { Incoming } from '../../src/services/incoming'
import type { Outgoing } from '../../src/services/outgoing'
import type { DataStore } from '../../src/services/data_store'
import type { MediaStore } from '../../src/services/media_store'
import { defaultConfig } from '../../src/services/config'
import { UNOAPI_SERVER_NAME } from '../../src/defaults'
import { parseMessageAutomation } from '../../src/services/messages/automation_metadata'

const phone = '14155550101', publicId = 'synthetic-uno', providerId = 'SYNTHETIC_WA'
const automation = { source: 'vipererp', type: 'payment_reminder', reference_id: 'synthetic-123456' }
const text = { to: '14155550102', type: 'text', text: { body: 'Synthetic only' }, automation }
const roundtrip = (value: any) => JSON.parse(JSON.stringify(value))
function fixture() {
  const incoming = mock<Incoming>(), outgoing = mock<Outgoing>(), dataStore = mock<DataStore>(), mediaStore = mock<MediaStore>()
  let acknowledged = false
  const metadata = new Map<string, any>()
  dataStore.bindMessageAutomation!.mockImplementation(async (id, value, aliases = []) => {
    const parsed = parseMessageAutomation(value)
    for (const k of [id, ...aliases]) if (metadata.has(k) && JSON.stringify(metadata.get(k)) !== JSON.stringify(parsed)) throw new Error('automation_conflict')
    for (const k of [id, ...aliases]) metadata.set(k, roundtrip(parsed))
  })
  dataStore.loadMessageAutomation!.mockImplementation(async id => metadata.get(id))
  dataStore.loadKey.mockImplementation(async () => acknowledged ? { id: providerId, remoteJid: text.to, fromMe: true } : undefined)
  dataStore.loadProviderId.mockImplementation(async () => acknowledged ? providerId : undefined)
  dataStore.setUnoId.mockResolvedValue(publicId)
  incoming.send.mockImplementation(async (_phone, payload) => {
    expect(payload).not.toHaveProperty('automation')
    expect(metadata.get(publicId)).toEqual(automation)
    acknowledged = true
    return { ok: { messages: [{ id: publicId }] } }
  })
  const chatwoot = { ...defaultConfig.webhooks[0], urlAbsolute: 'https://viperchat.example.test/webhooks/whatsapp/14155550101', sendNewMessages: true }
  const generic = { ...chatwoot, id: 'generic', urlAbsolute: 'https://example.test/events' }
  const config = { ...defaultConfig, provider: 'zapo' as const, server: UNOAPI_SERVER_NAME, outgoingIdempotency: false,
    webhooks: [chatwoot, generic], getStore: async () => ({ dataStore, mediaStore }) as any }
  const job = () => new IncomingJob(incoming, outgoing, async () => config)
  const echoes = () => outgoing.sendHttp.mock.calls.flatMap(call => (call[2] as any)?.entry?.[0]?.changes?.[0]?.value?.message_echoes || [])
  return { incoming, outgoing, dataStore, metadata, config, job, echoes }
}

test.each(['text', 'audio', 'image', 'video', 'document', 'pix', 'interactive'])('transports automation for %s without sending it to WhatsApp', async kind => {
  const f = fixture()
  const type = kind === 'pix' ? 'interactive' : kind
  const content = ['audio', 'image', 'video', 'document'].includes(type)
    ? { id: 'synthetic-media', mime_type: type === 'document' ? 'application/pdf' : `${type}/synthetic` }
    : kind === 'pix' ? { type: 'payment_request', action: { parameters: { payment_settings: [{ type: 'pix_static_code', pix_static_code: { merchant_name: 'Synthetic merchant', key_type: 'EVP', key: 'synthetic-pix-key' } }] } } }
      : type === 'interactive' ? { type: 'button', body: { text: 'Synthetic' }, action: { buttons: [] } }
      : { body: 'Synthetic' }
  const payload = { to: text.to, type, [type]: content, automation }
  await f.job().consume(phone, roundtrip({ id: publicId, payload }))
  expect(f.incoming.send).toHaveBeenCalledWith(phone, { to: text.to, type, [type]: content }, expect.anything())
  expect(f.echoes()).toEqual([expect.objectContaining({ id: publicId, provider_message_id: providerId, automation })])
  const genericMessages = f.outgoing.sendHttp.mock.calls.flatMap(call => (call[2] as any)?.entry?.[0]?.changes?.[0]?.value?.messages || [])
  expect(genericMessages).toHaveLength(1); expect(genericMessages[0]).not.toHaveProperty('automation')
  expect(f.metadata.get(providerId)).toEqual(automation)
  if (kind === 'pix') expect(f.echoes()[0]).toMatchObject({ type: 'text', text: { body: expect.stringContaining('synthetic-pix-key') }, automation })
})
test('pre-ACK retry and serialized redelivery retain automation', async () => {
  const f = fixture(), queued = roundtrip({ id: publicId, payload: text })
  f.incoming.send.mockRejectedValueOnce(Object.assign(new Error('synthetic reset before ACK'), { code: 'ECONNRESET' }))
  await expect(f.job().consume(phone, queued, { countRetries: 1, maxRetries: 5 })).rejects.toThrow('synthetic reset')
  await f.job().consume(phone, roundtrip(queued), { countRetries: 2, maxRetries: 5 })
  expect(f.echoes()[0].automation).toEqual(automation)
  expect(queued.payload.automation).toEqual(automation)
})
test('post-ACK webhook failure resumes with a fresh job instance, never sending twice', async () => {
  const f = fixture()
  f.outgoing.sendHttp.mockImplementation(async (_phone, _webhook, event: any) => {
    if (event.entry[0].changes[0].value.message_echoes) throw new Error('synthetic echo queue unavailable')
  })
  await expect(f.job().consume(phone, roundtrip({ id: publicId, payload: text }))).rejects.toThrow('synthetic echo queue unavailable')
  f.outgoing.sendHttp.mockResolvedValue(undefined)
  await f.job().consume(phone, roundtrip({ id: publicId, payload: text }))
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  expect(f.echoes().every(e => e.id === publicId && e.provider_message_id === providerId && JSON.stringify(e.automation) === JSON.stringify(automation))).toBe(true)
})
test('recovery without a supplied block restores the original immutable metadata', async () => {
  const f = fixture()
  await f.job().consume(phone, roundtrip({ id: publicId, payload: text }))
  const { automation: _ignored, ...payload } = text
  await f.job().consume(phone, roundtrip({ id: publicId, payload, action: 'recover_delivery' }))
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
  expect(f.echoes()).toHaveLength(2)
  expect(f.echoes()[1]).toMatchObject({ id: publicId, provider_message_id: providerId, automation })
  await expect(f.job().consume(phone, { id: publicId, payload: { ...text, automation: { ...automation, reference_id: 'changed' } }, action: 'recover_delivery' })).rejects.toThrow('automation_conflict')
  expect(f.incoming.send).toHaveBeenCalledTimes(1)
})
test('metadata persistence failure prevents an unlabelled provider send', async () => {
  const f = fixture()
  f.dataStore.bindMessageAutomation!.mockRejectedValue(new Error('synthetic storage unavailable'))
  await expect(f.job().consume(phone, { id: publicId, payload: text })).rejects.toThrow('synthetic storage unavailable')
  expect(f.incoming.send).not.toHaveBeenCalled(); expect(f.outgoing.sendHttp).not.toHaveBeenCalled()
})
test('absent automation leaves ordinary message content and metadata storage untouched', async () => {
  const f = fixture(); f.incoming.send.mockResolvedValue({ ok: { messages: [{ id: publicId }] } })
  const { automation: _ignored, ...payload } = text
  await f.job().consume(phone, { id: publicId, payload })
  expect(f.dataStore.bindMessageAutomation).not.toHaveBeenCalled(); expect(f.dataStore.loadMessageAutomation).not.toHaveBeenCalled()
  expect(f.incoming.send).toHaveBeenCalledWith(phone, payload, expect.anything())
  expect(f.echoes()[0]).not.toHaveProperty('automation')
})
