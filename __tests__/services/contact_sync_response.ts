import { validateContactSyncResponse } from '../../src/services/contacts/contact_sync_response'
const contact = { user_id: '10001@lid', version: 'opaque', deleted: false, last_updated_ms: 1, provider_phone_number: '551199990000' }
const page = { schema_version: 1, session_id: 'opaque-session', contacts: [contact], next_cursor: 'opaque', has_more: false }
test('whitelists the v1 page/read payload and preserves exact provider identity', () => {
  expect(validateContactSyncResponse({ ...page, secret: 'private', contacts: [{ ...contact, auth: 'private' }] }, true)).toEqual(page)
  expect(validateContactSyncResponse({ schema_version: 1, session_id: 'opaque-session', contact }, false)).toEqual({ schema_version: 1, session_id: 'opaque-session', contact })
})
test.each([undefined, {}, { ...page, contacts: undefined }, { ...page, next_cursor: null }, { ...page, has_more: 'false' },
  { ...page, contacts: [{ ...contact, user_id: 'number' }] }, { ...page, contacts: [{ ...contact, last_updated_ms: -1 }] },
  { ...page, contacts: [{ ...contact, provider_phone_number: '5511@lid' }] }, { ...page, contacts: [{ ...contact, username: 'x'.repeat(65) }] }])('rejects malformed DTO rather than advancing the cursor: %p', value => {
  expect(() => validateContactSyncResponse(value, true)).toThrow('contact_sync_response_invalid')
})
test('a tombstone is valid in delta but cannot be presented as an existing contact', () => {
  const deleted = { ...contact, deleted: true }
  expect((validateContactSyncResponse({ ...page, contacts: [deleted] }, true) as any).contacts[0].deleted).toBe(true)
  expect(() => validateContactSyncResponse({ schema_version: 1, session_id: 'opaque-session', contact: deleted }, false)).toThrow('contact_sync_response_invalid')
})
