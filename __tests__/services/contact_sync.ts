jest.mock('../../src/amqp', () => ({ amqpRpc: jest.fn(), amqpConsume: jest.fn() }))
import { ContactSyncService } from '../../src/services/contacts/contact_sync'
import { SendError } from '../../src/services/send_error'

const phone = '5500000000001', saved = { ...process.env }
const config: any = { provider: 'zapo', sessionStorage: { backend: 'sqlite', owner: 'worker_2', generation: 7 } }
afterEach(() => { process.env = { ...saved }; jest.restoreAllMocks() })

test('capabilities are additive, SQLite/Zapo-specific, and never advertise outbound CAS', async () => {
  const load: any = jest.fn().mockResolvedValue(config), rpc = jest.fn()
  const sync = new ContactSyncService(load, rpc)
  expect(await sync.capabilities(phone)).toMatchObject({ schema_version: 1, read: true, delta: true, outbound: false, outbound_cas: false })
  load.mockResolvedValue({ provider: 'zapo' })
  expect(await sync.capabilities(phone)).toMatchObject({ read: false, delta: false, reason: 'contact_sync_requires_sqlite' })
  await expect(sync.changes(phone, {})).rejects.toMatchObject({ code: 501, title: 'contact_sync_requires_sqlite' })
  load.mockResolvedValue({ provider: 'baileys' })
  expect(await sync.capabilities(phone)).toMatchObject({ read: false, delta: false, reason: 'contact_sync_requires_zapo' })
  await expect(sync.read(phone, '10001@lid')).rejects.toMatchObject({ code: 409 })
  expect(rpc).not.toHaveBeenCalled()
})

test('web and non-owner worker send bounded reads only to the configured owning worker', async () => {
  process.env.UNOAPI_PROCESS_ROLE = 'web'
  const load: any = jest.fn().mockResolvedValue(config), rpc: any = jest.fn().mockResolvedValue({ schema_version: 1, session_id: 'opaque', contacts: [], has_more: false, next_cursor: 'next' })
  const sync = new ContactSyncService(load, rpc)
  await sync.changes(phone, { cursor: 'opaque', limit: 1 })
  expect(rpc).toHaveBeenLastCalledWith(phone, config, 'query.contact-changes', [{ cursor: 'opaque', limit: 1 }])
  process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_STORAGE_WORKER_ID = 'worker_1'
  rpc.mockResolvedValue({ schema_version: 1, session_id: 'opaque', contact: { user_id: '10001@lid', version: 'opaque', deleted: false, last_updated_ms: 1 } })
  await sync.read(phone, '10001@lid')
  expect(rpc).toHaveBeenLastCalledWith(phone, config, 'query.contact-observation', ['10001@lid'])
  load.mockResolvedValue({ ...config, sessionStorage: { ...config.sessionStorage, state: 'migrating' } })
  await expect(sync.changes(phone, {})).rejects.toMatchObject({ code: 409, title: 'session_storage_operation_in_progress' })
  expect(rpc).toHaveBeenCalledTimes(2)
})

test('transport/generation failure is not an empty successful directory and PATCH never queues an import', async () => {
  process.env.UNOAPI_PROCESS_ROLE = 'web'
  const load: any = jest.fn().mockResolvedValue(config), rpc: any = jest.fn().mockRejectedValue(new SendError(409, 'session_storage_generation_changed'))
  const sync = new ContactSyncService(load, rpc)
  await expect(sync.changes(phone, {})).rejects.toMatchObject({ code: 409, title: 'session_storage_generation_changed' })
  rpc.mockClear()
  await expect(sync.patch(phone)).rejects.toMatchObject({ code: 501, title: 'contact_sync_outbound_not_supported' })
  expect(rpc).not.toHaveBeenCalled()
})

test('an old/malformed worker response cannot be reported as success', async () => {
  process.env.UNOAPI_PROCESS_ROLE = 'web'
  const rpc: any = jest.fn().mockResolvedValue(undefined), sync = new ContactSyncService(jest.fn().mockResolvedValue(config), rpc)
  await expect(sync.changes(phone, {})).rejects.toMatchObject({ code: 503, title: 'contact_sync_response_invalid' })
})
