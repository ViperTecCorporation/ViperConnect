import express from 'express'
import request from 'supertest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createSqliteStore, ensureSqliteMigrations } from '@zapo-js/store-sqlite'
import type { Config } from '../../src/services/config'
import { ContactSyncService } from '../../src/services/contacts/contact_sync'
import { ContactSyncController } from '../../src/controllers/contact_sync_controller'
import { openSessionDatabase, closeAllSessionDatabases, SessionDatabase } from '../../src/services/session_storage/database'
import { sqliteSdkConnection } from '../../src/services/session_storage/native_migration'
import { queryContactChanges } from '../../src/services/session_storage/contact_changes_query'

jest.mock('../../src/amqp', () => ({ amqpRpc: jest.fn(), amqpConsume: jest.fn() }))
const phone = '5500000000001', lid = '10001@lid'
test('HTTP, SDK, journal, reopen and synthetic SQLite restore preserve contacts while invalidating the old generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'viper-contact-sync-e2e-')), environment = { ...process.env }
  let restored: SessionDatabase | undefined
  try {
    process.env.UNOAPI_PROCESS_ROLE = 'worker'; process.env.UNOAPI_SERVER_NAME = 'server_1'; delete process.env.UNOAPI_STORAGE_WORKER_ID
    let config = { provider: 'zapo', baseStore: root, sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner: 'server_1', generation: 1, state: 'active', fixture: true } } as Config
    const db = openSessionDatabase(phone, config, { create: true }), connection = sqliteSdkConnection(db)
    await ensureSqliteMigrations(connection, ['mailbox'])
    const contacts = createSqliteStore({ connection }).stores!.contacts!(phone)
    await contacts.upsert({ jid: lid, lid, phoneNumber: '551199990000', displayName: 'Contato Sintético', username: 'synthetic_only', lastUpdatedMs: 1 })
    const sync = new ContactSyncService(async () => config), controller = new ContactSyncController(sync)
    expect((await sync.changes(phone, {})).contacts).toHaveLength(1)
    const app = express().use(express.json())
    app.get('/:phone/contacts/changes', controller.changes.bind(controller))
    app.get('/:phone/contacts/:user_id', controller.read.bind(controller))
    app.patch('/:phone/contacts/:user_id', controller.patch.bind(controller))
    const first = (await request(app).get(`/${phone}/contacts/changes`).expect(200)).body
    const snapshotPath = join(root, 'synthetic-snapshot.sqlite')
    await db.backup(snapshotPath)
    closeAllSessionDatabases()
    const reopened = (await request(app).get(`/${phone}/contacts/${lid}`).expect(200)).body
    expect(reopened.contact.version).toBe(first.contacts[0].version)
    expect((await request(app).get(`/${phone}/contacts/changes`).query({ cursor: first.next_cursor }).expect(200)).body.contacts).toEqual([])
    await request(app).patch(`/${phone}/contacts/${lid}`).send({ expected_version: reopened.contact.version, full_name: 'Must not write' }).expect(501)
    expect((await request(app).get(`/${phone}/contacts/${lid}`).expect(200)).body.contact.display_name).toBe('Contato Sintético')
    restored = new SessionDatabase(snapshotPath)
    config = { ...config, sessionStorage: { ...config.sessionStorage!, generation: 2 } }
    expect(() => queryContactChanges(phone, config, { cursor: first.next_cursor }, restored)).toThrow('contact_sync_generation_changed')
    const recovered = queryContactChanges(phone, config, {}, restored)
    expect(recovered.session_id).not.toBe(first.session_id)
    expect(recovered.contacts[0]).toMatchObject({ user_id: lid, display_name: 'Contato Sintético', provider_phone_number: '551199990000', username: 'synthetic_only' })
    expect(recovered.contacts[0].version).not.toBe(first.contacts[0].version)
  } finally { restored?.close(); closeAllSessionDatabases(); rmSync(root, { recursive: true, force: true }); process.env = environment }
})
