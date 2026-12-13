/* Real local Redis + SDK stores + immutable migration + SQLite snapshot.
 * Synthetic credentials only; no application bootstrap or WhatsApp connection. */
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { randomUUID } = require('node:crypto')
const url = new URL(process.env.ZAPO_LAB_REDIS_URL || 'redis://127.0.0.1:16385')
assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '16385')
assert.equal(url.protocol, 'redis:'); assert.equal(url.pathname, '')
Object.assign(process.env, { REDIS_URL: url.toString(), AMQP_URL: 'amqp://rpc_lab:synthetic-test-only@127.0.0.1:5675',
  UNO_LOG_LEVEL: 'fatal', NODE_ENV: 'test', UNOAPI_STORAGE_SYNTHETIC_ONLY: 'true' })
const Redis = require('ioredis')
const { createRedisStore, WaSessionRedisStore } = require('@zapo-js/store-redis')
const { createSqliteStore } = require('@zapo-js/store-sqlite')
const { migrateNativeRedisToSqlite, sqliteSdkConnection } = require('../dist/src/services/session_storage/native_migration')
const { SessionDatabase, openSessionDatabase, getSessionSqlitePath, closeAllSessionDatabases } = require('../dist/src/services/session_storage/database')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zapo113-fixture-'))
const redis = new Redis(url.toString(), { lazyConnect: true, maxRetriesPerRequest: 1 })
const prefix = 'zapo113_' + randomUUID().replace(/-/g, '') + ':'
const phone = '999123456789', other = '999123456788', bytes = (n = 32) => Buffer.alloc(n, 123)
let copy
async function main() {
  await redis.connect()
  const backend = createRedisStore({ redis, keyPrefix: prefix })
  const auth = { noiseKeyPair: { pubKey: bytes(), privKey: bytes() }, registrationInfo: { registrationId: 123, identityKeyPair: { pubKey: bytes(33), privKey: bytes() } },
    signedPreKey: { keyId: 7, keyPair: { pubKey: bytes(33), privKey: bytes() }, signature: bytes(64) }, advSecretKey: bytes(),
    serverStaticKey: bytes(), serverStaticPqKey: bytes(800), meJid: phone + ':1@s.whatsapp.net' }
  await backend.stores.auth(phone).save(auth)
  const key = (keyId, lastResort) => ({ keyId, lastResort, keyPair: { pubKey: bytes(1568), privKey: bytes(3168) }, signature: bytes(64) })
  const preKey = backend.stores.preKey(phone)
  await preKey.putKyberPreKeys([key(2, false), key(4, true)])
  await preKey.reserveKyberPreKeyIds(5); await preKey.setPqMigrated(true)
  await backend.stores.preKey(other).putKyberPreKeys([key(8, true)])
  const address = { user: '123456789012', server: 'lid_pq', device: 1 }
  const session = { version: 4, local: { regId: 123, pubKey: bytes(33) }, remote: { regId: 456, pubKey: bytes(33) }, rootKey: bytes(),
    sendChain: { ratchetKey: { pubKey: bytes(33), privKey: bytes() }, nextMsgIndex: 2, chainKey: bytes() }, recvChains: [],
    initialExchangeInfo: { remoteOneTimeId: null, remoteSignedId: 7, localOneTimePubKey: bytes(33), kyberPreKeyId: 4, kemCiphertext: bytes(1568) },
    prevSendChainHighestIndex: 1, aliceBaseKey: null, prevSessions: [] }
  await backend.stores.session(phone).setSession(address, session)
  const config = { baseStore: root, sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner: 'synthetic-owner', generation: 1, state: 'migrating', fixture: true } }
  openSessionDatabase(phone, config, { create: true })
  const result = await migrateNativeRedisToSqlite(redis, phone, prefix, getSessionSqlitePath(phone, config))
  const db = openSessionDatabase(phone, config)
  const sqlite = createSqliteStore({ connection: sqliteSdkConnection(db) })
  assert.deepEqual(await sqlite.stores.preKey(phone).getKyberPreKeyById(2), await preKey.getKyberPreKeyById(2))
  assert.deepEqual(await sqlite.stores.session(phone).getSession(address), await backend.stores.session(phone).getSession(address))
  assert.deepEqual((await sqlite.stores.auth(phone).load()).serverStaticPqKey, new Uint8Array(bytes(800)))
  assert.equal(await sqlite.stores.preKey(phone).getPqMigrated(), true)
  const snapshot = path.join(root, 'snapshot.sqlite'); await db.backup(snapshot)
  copy = new SessionDatabase(snapshot)
  const restored = createSqliteStore({ connection: sqliteSdkConnection(copy) })
  assert.equal(await restored.stores.preKey(phone).reserveKyberPreKeyIds(1), 6)
  const consumed = await Promise.all(Array.from({ length: 4 }, () => restored.stores.preKey(phone).consumeKyberPreKeyById(2)))
  assert.equal(consumed.filter(Boolean).length, 1)
  assert.equal((await restored.stores.preKey(phone).consumeKyberPreKeyById(4)).keyId, 4)
  assert.equal((await restored.stores.preKey(phone).consumeKyberPreKeyById(4)).keyId, 4)
  const ttlStore = new WaSessionRedisStore({ redis, keyPrefix: prefix, sessionId: 'ttl-fixture', ttlMs: 5000 })
  await ttlStore.setSession(address, session)
  const ttlKey = prefix + 'signal:sess:ttl-fixture:' + address.user + ':lid_pq:1'
  await redis.pexpire(ttlKey, 2000); assert.ok(await ttlStore.getSession(address)); assert.ok(await redis.pttl(ttlKey) > 4000)
  await preKey.clear()
  assert.equal(await preKey.getKyberPreKeyById(2), null)
  assert.equal((await backend.stores.preKey(other).getKyberPreKeyById(8)).keyId, 8)
  console.log(JSON.stringify({ result: 'passed', realRedis: true, actualSdkStores: true, immutableMigration: true,
    sqliteSnapshot: true, oneTimeConsumedExactlyOnce: true, lastResortPreserved: true, slidingTtl: true, clearIsolation: true, records: result.records,
    realSessions: false, sdk: require('zapo-js/package.json').version }))
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  copy?.close(); closeAllSessionDatabases()
  if (redis.status === 'ready') {
    let cursor = '0'
    do { const page = await redis.scan(cursor, 'MATCH', prefix + '*', 'COUNT', 200); cursor = page[0]
      assert.ok(page[1].every(key => key.startsWith(prefix))); if (page[1].length) await redis.unlink(...page[1])
    } while (cursor !== '0')
    await redis.quit()
  } else redis.disconnect()
  assert.equal(path.dirname(root), path.resolve(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true })
})
