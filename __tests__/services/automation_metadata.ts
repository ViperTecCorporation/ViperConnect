import { mock } from 'jest-mock-extended'
import type { DataStore } from '../../src/services/data_store'
import { automationMessageIds, parseMessageAutomation, prepareAutomationEchoes, validateMessageAutomation, withoutMessageAutomation } from '../../src/services/messages/automation_metadata'

const automation = { source: 'vipererp', type: 'payment_reminder', reference_id: 'synthetic-123456' }
const envelope = (echo: any) => ({ entry: [{ changes: [{ value: { message_echoes: [echo] } }] }] })

test('validates a strict opaque block without interpreting its business meaning', () => {
  expect(parseMessageAutomation(automation)).toEqual(automation)
  expect(parseMessageAutomation(automation)).not.toBe(automation)
  expect(parseMessageAutomation(undefined)).toBeUndefined()
  expect(parseMessageAutomation({ ...automation, reference_id: 'ação/opaque:0000123' })?.reference_id).toBe('ação/opaque:0000123')
})
test.each([null, false, [], 'erp', {}, { ...automation, extra: true }, { ...automation, reference_id: 123 },
  { ...automation, reference_id: '' }, { ...automation, reference_id: 'x'.repeat(129) }, { ...automation, reference_id: ' a ' },
  { ...automation, reference_id: 'a\nb' }, { ...automation, source: 'x'.repeat(65) }, { ...automation, source: 'a b' },
  { source: 'vipererp', type: 'reminder' }, new Date(), Object.create({ ...automation }),
])('rejects malformed metadata %j', value => {
  expect(() => parseMessageAutomation(value)).toThrow('automation_invalid')
})
test('status commands cannot label an existing message as automated', () => {
  expect(() => validateMessageAutomation({ status: 'read', automation })).toThrow('automation_requires_message')
  expect(() => validateMessageAutomation({ automation })).toThrow('automation_requires_message')
  const payload = { type: 'text', text: { body: 'synthetic' }, automation }
  validateMessageAutomation(payload)
  expect(withoutMessageAutomation(payload)).toEqual({ type: 'text', text: payload.text })
  expect(payload.automation).toEqual(automation)
  const ordinary = { type: 'text' }
  expect(withoutMessageAutomation(ordinary)).toBe(ordinary)
})
test('validates opaque message IDs and bounds aliases', () => {
  expect(automationMessageIds('uno', ['wa', 'uno'])).toEqual(['uno', 'wa'])
  for (const id of ['', ' padded ', 'a\nb', 'a'.repeat(513)]) expect(() => automationMessageIds(id)).toThrow('automation_message_id_invalid')
  expect(() => automationMessageIds('uno', Array.from({ length: 9 }, (_, i) => `${i}`))).toThrow('automation_message_id_invalid')
})
test('restores metadata by public/provider alias on replay without changing partner correlation IDs', async () => {
  const store = mock<DataStore>()
  store.loadMessageAutomation!.mockImplementation(async id => id === 'wa' ? automation : undefined)
  const echo = { id: 'uno', provider_message_id: 'wa', context: { id: 'reference', provider_message_id: 'wa-reference' } }
  const payload = envelope(echo)
  await prepareAutomationEchoes(payload, true, store)
  expect(echo).toEqual({ ...echo, automation })
  expect((echo as any).automation).toEqual(automation)
  expect(echo.id).toBe('uno'); expect(echo.provider_message_id).toBe('wa')
  expect(echo.context).toEqual({ id: 'reference', provider_message_id: 'wa-reference' })
})
test('metadata is destination-specific, never propagated on generic messages or receipts', async () => {
  const echo = { id: 'uno', automation }, payload: any = envelope(echo)
  const value = payload.entry[0].changes[0].value
  value.messages = [{ id: 'incoming', automation }]; value.statuses = [{ id: 'uno', status: 'sent', automation }]
  await prepareAutomationEchoes(payload, false)
  expect(echo).not.toHaveProperty('automation')
  expect(value.messages[0]).not.toHaveProperty('automation'); expect(value.statuses[0]).not.toHaveProperty('automation')
})
test('inline queued metadata survives retention expiry and missing optional store capability', async () => {
  const payload: any = envelope({ id: 'uno', automation })
  await prepareAutomationEchoes(payload, true)
  expect(payload.entry[0].changes[0].value.message_echoes[0].automation).toEqual(automation)
  await prepareAutomationEchoes({}, true)
})
test('conflicts and persistence errors cannot silently produce an unlabelled echo', async () => {
  const store = mock<DataStore>(); store.loadMessageAutomation!.mockResolvedValue({ ...automation, reference_id: 'other' })
  await expect(prepareAutomationEchoes(envelope({ id: 'uno', automation }), true, store)).rejects.toThrow('automation_conflict')
  store.loadMessageAutomation!.mockRejectedValue(new Error('synthetic store unavailable'))
  await expect(prepareAutomationEchoes(envelope({ id: 'uno' }), true, store)).rejects.toThrow('synthetic store unavailable')
})
