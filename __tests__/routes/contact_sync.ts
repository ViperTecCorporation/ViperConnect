import express from 'express'
import request from 'supertest'
import { ContactSyncController } from '../../src/controllers/contact_sync_controller'
import type { ContactSync } from '../../src/services/contacts/contact_sync_types'
import { SendError } from '../../src/services/send_error'
import { managerAccess } from '../../src/services/manager_access'

const phone = '5500000000001', lid = '10001@lid'
const contact = { user_id: lid, phone_number: '5511999990000', provider_phone_number: '551199990000', version: 'opaque-version', deleted: false, last_updated_ms: 1000 }
const sync: jest.Mocked<ContactSync> = { capabilities: jest.fn(), changes: jest.fn(), read: jest.fn(), patch: jest.fn() }
const authenticate = jest.fn()
const controller = new ContactSyncController(sync)
const app = express().use(express.json()).use(managerAccess({ authenticate } as never, async value => value))
app.use((req, res, next) => { if (req.headers.authorization !== '[manager-authenticated]') return res.sendStatus(401); next() })
app.get('/:phone/contacts/capabilities', controller.capabilities.bind(controller))
app.get('/:phone/contacts/changes', controller.changes.bind(controller))
app.get('/:phone/contacts/:user_id', controller.read.bind(controller))
app.patch('/:phone/contacts/:user_id', controller.patch.bind(controller))
const get = (suffix: string, target = phone) => request(app).get(`/${target}/contacts/${suffix}`).set('Authorization', 'Bearer mgr_key_test')
beforeEach(() => {
  jest.clearAllMocks()
  authenticate.mockResolvedValue({ id: 'synthetic-user', role: 'user', kind: 'api', phones: [phone] })
  sync.capabilities.mockResolvedValue({ schema_version: 1, read: true, delta: true, outbound_cas: false, outbound: false })
  sync.changes.mockResolvedValue({ schema_version: 1, session_id: 'opaque-session', contacts: [contact], next_cursor: 'opaque-cursor', has_more: false })
  sync.read.mockResolvedValue({ schema_version: 1, session_id: 'opaque-session', contact })
  sync.patch.mockRejectedValue(new SendError(501, 'contact_sync_outbound_not_supported'))
})

test('serves capabilities, changes and exact-LID observations without altering provider PN or exposing cursor secrets', async () => {
  await get('capabilities').expect(200)
  const response = await get('changes?limit=100&cursor=opaque').expect(200)
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.body.contacts[0]).toEqual(contact)
  expect(sync.changes).toHaveBeenCalledWith(phone, { cursor: 'opaque', limit: 100 })
  expect((await get(encodeURIComponent(lid)).expect(200)).body.contact).toEqual(contact)
  expect(sync.read).toHaveBeenCalledWith(phone, lid)
})

test('existing personal credential/session scope denies foreign sessions before any service call', async () => {
  await get('changes', '5500000000002').expect(403)
  await request(app).patch('/5500000000002/contacts/10001@lid').set('Authorization', 'Bearer mgr_key_test').send({ expected_version: 'v', full_name: 'Example' }).expect(403)
  authenticate.mockResolvedValue(null)
  await get('capabilities').expect(401)
  expect(sync.changes).not.toHaveBeenCalled(); expect(sync.capabilities).not.toHaveBeenCalled(); expect(sync.patch).not.toHaveBeenCalled()
})

test.each(['changes?limit=201', 'changes?limit=0', 'changes?limit=abc', 'changes?limit=1&limit=2', 'changes?cursor=', 'changes?cursor[x]=x', 'changes?offset=1', 'changes?search=name'])('rejects malformed/unsupported query %s', async suffix => {
  await get(suffix).expect(400)
  expect(sync.changes).not.toHaveBeenCalled()
})

test.each([404, 409, 410, 501, 503])('preserves explicit error %s and never returns an empty successful page', async code => {
  sync.changes.mockRejectedValue(new SendError(code, 'stable_sync_error'))
  expect((await get('changes').expect(code)).body).toEqual({ error: 'stable_sync_error' })
})

test('unknown read failures return sanitized 503, remain alive and do not advance a cursor', async () => {
  sync.changes.mockRejectedValueOnce(new Error('SELECT secret FROM private_table'))
  expect((await get('changes').expect(503)).body).toEqual({ error: 'contact_sync_unavailable' })
  await get('changes').expect(200)
})

test('PATCH reserves validation but fails closed without importing, even with a matching observation token', async () => {
  const response = await request(app).patch(`/${phone}/contacts/${lid}`).set('Authorization', 'Bearer mgr_key_test')
    .send({ expected_version: contact.version, full_name: 'Contato Exemplo', phone_number: '5511999990000' }).expect(501)
  expect(response.body).toEqual({ error: 'contact_sync_outbound_not_supported' })
  expect(sync.patch).toHaveBeenCalledWith(phone)
  expect(sync.read).not.toHaveBeenCalled(); expect(sync.changes).not.toHaveBeenCalled()
})

test.each([{}, { full_name: 'Example' }, { expected_version: 'v' }, { expected_version: 'v', phone_number: 'not-a-number' },
  { expected_version: 'v', full_name: '', extra: true }])('invalid PATCH cannot reach the reserved operation: %p', async body => {
  await request(app).patch(`/${phone}/contacts/${lid}`).set('Authorization', 'Bearer mgr_key_test').send(body).expect(400)
  expect(sync.patch).not.toHaveBeenCalled()
})

test('a number, username, group or device-specific alias cannot replace canonical LID', async () => {
  for (const id of ['5511999990000', '@username', '10001@g.us', '10001:2@lid']) await get(encodeURIComponent(id)).expect(400)
  expect(sync.read).not.toHaveBeenCalled()
})
