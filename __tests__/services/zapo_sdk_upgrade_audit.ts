import { dirname, join } from 'node:path'
import { createSqliteStore } from '@zapo-js/store-sqlite'
import { createNoopLogger } from 'zapo-js'

// Audit installed SDK policy without connecting, opening a DB or emitting keys.
const sdkRoot = dirname(require.resolve('zapo-js/package.json'))
const { createSignalPqPolicy } = require(join(sdkRoot, 'dist/signal/session/pq-scope.js'))
const { isMlKemSupported } = require(join(sdkRoot, 'dist/crypto/kem/MlKem.js'))
const { WaComms } = require(join(sdkRoot, 'dist/transport/WaComms.js'))

test('Signal PQ can activate from provider flags independently of the opt-in Noise transport', () => {
  const noIO = jest.fn(() => { throw new Error('audit_database_io_forbidden') })
  const backend = createSqliteStore({ connection: {
    driver: 'better-sqlite3', exec: noIO, run: noIO, get: noIO, all: noIO,
    runInTransaction: noIO, close: noIO,
  } })
  const preKey = backend.stores.preKey('synthetic-upgrade-audit')
  const flags: Record<string, boolean> = { pq_keys_upload: false, pq_1on1_message_enabled: false }
  const policy = createSignalPqPolicy((name: string) => flags[name], preKey)
  expect(policy.isKeyUploadEnabled()).toBe(false)
  expect(policy.isOneToOneEnabled()).toBe(false)
  flags.pq_keys_upload = true
  expect(!!policy.isKeyUploadEnabled()).toBe(isMlKemSupported())
  expect(!!policy.isOneToOneEnabled()).toBe(false)
  flags.pq_1on1_message_enabled = true
  expect(!!policy.isOneToOneEnabled()).toBe(isMlKemSupported())
  const comms = new WaComms({ noise: {} }, createNoopLogger())
  expect(comms.buildNoiseConfigForAttempt().usedPq).toBe(false)
  expect(noIO).not.toHaveBeenCalled()
})

test('a prekey store without the new capabilities keeps Signal PQ off even with flags on', () => {
  const policy = createSignalPqPolicy(() => true, {})
  expect(!!policy.isKeyUploadEnabled()).toBe(false)
  expect(!!policy.isOneToOneEnabled()).toBe(false)
})

test('server flags remain dynamic and disabling upload also disables outbound 1:1 PQ', () => {
  const preKeyMethods = [
    'putKyberPreKeys', 'getKyberPreKeyById', 'consumeKyberPreKeyById', 'removeKyberPreKeys',
    'getLatestKyberLastResortKey', 'reserveKyberPreKeyIds', 'getPqMigrated', 'setPqMigrated',
  ]
  const store = Object.fromEntries(preKeyMethods.map(name => [name, jest.fn()]))
  let enabled = true
  const policy = createSignalPqPolicy(() => enabled, store)
  expect(!!policy.isOneToOneEnabled()).toBe(isMlKemSupported())
  enabled = false
  expect(!!policy.isKeyUploadEnabled()).toBe(false)
  expect(!!policy.isOneToOneEnabled()).toBe(false)
  expect(Object.values(store).every(mock => mock.mock.calls.length === 0)).toBe(true)
})
