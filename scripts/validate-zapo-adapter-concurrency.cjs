// Synthetic only: the real ClientZapo, provider factory, lifecycle, SQLite and
// SDK run against the official loopback peer. No real ENV/session volumes.
// The Redis control-plane read/invalidation boundary is an explicit fixture;
// this is not a full RabbitMQ worker bootstrap or an external account test.
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-concurrency-'))
Object.assign(process.env, {
  NODE_ENV: 'test', UNO_LOG_LEVEL: 'silent', LOG_LEVEL: 'error',
  UNOAPI_SERVER_NAME: 'adapter_concurrency_fixture', UNOAPI_STORAGE_WORKER_ID: 'adapter_concurrency_fixture',
  UNOAPI_PROCESS_ROLE: 'worker', UNOAPI_STORAGE_SYNTHETIC_ONLY: 'false',
  SESSION_STORAGE_ROOT: root, REDIS_URL: 'redis://127.0.0.1:1',
  VOIP_SERVICE_URL: '', VOIP_BRIDGE_URL: '', PROXY_URL: '',
})
const count = Number(process.env.ADAPTER_LAB_CLIENTS || 10)
const rounds = Number(process.env.ADAPTER_LAB_MESSAGES || 20)
const settleMs = Number(process.env.ADAPTER_LAB_SETTLE_MS || 3500)
const pq = process.env.ADAPTER_LAB_PQ === 'true'
assert(Number.isInteger(count) && count > 0 && count <= 10)
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 100)
assert(Number.isInteger(settleMs) && settleMs >= 0 && settleMs <= 60000)
const sdk = require('zapo-js')
const inboundLivenessPatch = fs.readFileSync(path.join(path.dirname(require.resolve('zapo-js/package.json')), 'dist/transport/WaComms.js'), 'utf8')
  .includes('VIPER_ZAPO_INBOUND_LIVENESS_V2')
const { FakeWaServer, seedFakeMobilePrimary } = require('@zapo-js/fake-server')
const { defaultConfig, configs } = require('../dist/src/services/config')
const { clients } = require('../dist/src/services/client')
const clientModule = require('../dist/src/services/client_zapo')
const { ZapoStoreRegistry } = require('../dist/src/services/zapo/zapo_store_registry')
const { guardZapoSdkConnect } = require('../dist/src/services/zapo/zapo_sdk_recovery')
const { getDataStoreSqlite } = require('../dist/src/services/session_storage/data_store_sqlite')
const { getMediaStoreFile } = require('../dist/src/services/media_store_file')
const { SessionStore } = require('../dist/src/services/session_store')
const { openSessionDatabase, closeAllSessionDatabases } = require('../dist/src/services/session_storage/database')
const redisModule = require('../dist/src/services/redis')
const originalRedis = redisModule.getRedis, OriginalClient = clientModule.ClientZapo
const registry = new ZapoStoreRegistry(), contexts = new Map(), observations = {}, queryContexts = {}, queryLabels = new Map()
let notifications = 0, groupListReplies = 0, sent = 0, received = 0, premature = 0, phase = 'fixtures'
const started = Date.now()
const allowedEvents = new Set(['query node timeout', 'noise handshake failed', 'failed to decode noise frame',
  'keepalive ping failed, reconnecting socket', 'keepalive ping success', 'socket open failed',
  'socket closed, scheduling reconnect', 'frame handler queue is full, resuming socket to preserve bounds',
  'uploaded pq prekeys to server', 'pq prekey upload errored'])
const sdkLogger = (bindings = {}) => {
  const write = (event, metadata) => {
    if (allowedEvents.has(event)) observations[event] = (observations[event] || 0) + 1
    const queryScope = bindings.context || bindings.xmlns || queryLabels.get(bindings.id)
    if (event === 'query node timeout' && /^[a-zA-Z:.-]{1,60}$/.test(queryScope || '')) {
      queryContexts[queryScope] = (queryContexts[queryScope] || 0) + 1
    }
    if (event === 'query failed' && /^query timeout /.test(metadata?.message || '')
      && /^[a-zA-Z:.-]{1,60}$/.test(metadata?.context || '')) {
      queryContexts[metadata.context] = (queryContexts[metadata.context] || 0) + 1
    }
  }
  return { level: 'error', trace: write, debug: write, info: write, warn: write, error: write,
    child: more => sdkLogger({ ...bindings, ...more }) }
}
const logger = sdkLogger()
const textOf = message => message?.conversation || message?.extendedTextMessage?.text
const until = async (predicate, timeout = 15000) => {
  const deadline = Date.now() + timeout
  while (!predicate()) { assert(Date.now() < deadline, `synthetic deadline exceeded: ${phase}`); await delay(10) }
}
class FixtureInventory extends SessionStore {
  async getPhones() { return [...contexts.keys()] }
  async getTokens() { return [] }
}
const inventory = new FixtureInventory()
// Only shared control-plane metadata/invalidations are replaced. Every session
// data read/write below still executes the actual SQLite adapter and fences.
redisModule.getRedis = async () => ({
  get: async key => {
    const match = /^unoapi-config:(9990000000\d{2})$/.exec(key)
    assert(match && contexts.has(match[1]), 'foreign control-plane access forbidden')
    return JSON.stringify(contexts.get(match[1]).config)
  },
  publish: async (channel, _value) => {
    assert.equal(channel, 'unoapi:session-messages:changes')
    notifications++
    return 0
  },
})
const listener = { process: async (phone, messages, type) => {
  assert(contexts.has(phone), 'foreign listener session forbidden')
  const context = contexts.get(phone)
  context.listenerEvents[type] = (context.listenerEvents[type] || 0) + 1
  if (type === 'qrcode') throw new Error('synthetic adapter must reuse seeded auth')
  if (type === 'notify') for (const message of messages) {
    if (textOf(message.message)?.startsWith('adapter-synthetic-in-')) {
      context.incomingIds.add(message.key.id)
      received++
    }
  }
} }
const getConfig = async phone => {
  assert(contexts.has(phone), 'foreign configuration forbidden')
  const config = contexts.get(phone).config
  configs.set(phone, config)
  return config
}
async function main() {
  assert(inboundLivenessPatch, 'the final V2 inbound-liveness SDK patch is required')
  for (let index = 0; index < count; index++) {
    const phone = `9990000000${String(index).padStart(2, '0')}`
    const server = await FakeWaServer.start({ tcp: true })
    // Fake-server 1.4 answers group metadata but does not implement the group
    // directory queried by the real adapter on open. Supply exactly an empty
    // participating directory, not a blanket IQ-success handler. Without this
    // fixture one group.list IQ times out per account even when text succeeds.
    server.registerIqHandler({ xmlns: 'w:g2', type: 'get', childTag: 'participating' }, iq => {
      assert.equal(iq.attrs.to, 'g.us')
      groupListReplies++
      return { tag: 'iq', attrs: { type: 'result', id: iq.attrs.id, from: iq.attrs.to }, content: [] }
    }, 'adapter-empty-participating-groups')
    if (pq) server.setAbProps({ props: [
      { configCode: 21198, configValue: 'true' }, { configCode: 24160, configValue: 'true' },
    ] })
    const context = { phone, server, listenerEvents: {}, incomingIds: new Set(), rawIncoming: 0, unavailable: 0, constructors: 0, sdkConstructors: 0, sdkConnects: 0 }
    const config = { ...defaultConfig, provider: 'zapo', server: process.env.UNOAPI_SERVER_NAME,
      autoConnect: true, useRedis: false, useS3: false, baseStore: root,
      proxyUrl: '', webhooks: [], sendProfilePicture: false,
      sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner: process.env.UNOAPI_SERVER_NAME, generation: 1, state: 'active' },
    }
    context.config = config
    contexts.set(phone, context); configs.set(phone, config)
    openSessionDatabase(phone, config, { create: true })
    const store = registry.get(config, phone)
    context.store = store
    context.primary = await seedFakeMobilePrimary(store, phone, { phoneNumber: phone, lidUser: `9991000000${String(index).padStart(2, '0')}` })
    const dataStore = await getDataStoreSqlite(phone, config)
    context.dataStore = dataStore
    const unoStore = { dataStore, sessionStore: inventory, state: {}, saveCreds: async () => undefined,
      mediaStore: getMediaStoreFile(phone, config, async () => dataStore) }
    config.getStore = async session => { assert.equal(session, phone); return unoStore }
    server.onAuthenticatedPipeline(pipeline => { if (pipeline.clientPayload?.kind === 'login') context.pipeline = pipeline })
  }
  // Keep every ClientZapo method intact. Only constructor injection selects the
  // official fake socket/CA and records how many SDK instances are constructed.
  clientModule.ClientZapo = class SyntheticClientZapo extends OriginalClient {
    constructor(phone, listenerArg, readConfig, onNewLogin) {
      const context = contexts.get(phone)
      assert(context, 'foreign client forbidden')
      const factory = (options, run, fence) => {
        context.sdkConstructors++
        const native = guardZapoSdkConnect(new sdk.WaClient({ ...options,
          chatSocketUrls: [context.server.url],
          mobileTransport: { deviceInfo: context.primary.deviceInfo, tcpUrl: context.server.tcpUrl },
          testHooks: { noiseRootCa: context.server.noiseRootCa },
          keepAliveIntervalMs: 1000, deadSocketTimeoutMs: 20000,
        }, logger), connect => { context.sdkConnects++; return run(connect) }, fence)
        context.native = native
        native.on('debug_transport_node_out', ({ node }) => {
          if (node.tag === 'iq' && node.attrs?.id && /^[a-zA-Z:.-]{1,60}$/.test(node.attrs.xmlns || '')) {
            queryLabels.set(node.attrs.id, node.attrs.xmlns)
          }
        })
        native.on('message', event => { if (textOf(event.message)?.startsWith('adapter-synthetic-in-')) context.rawIncoming++ })
        native.on('message_unavailable', () => { context.unavailable++ })
        return native
      }
      super(phone, listenerArg, readConfig, onNewLogin, registry, factory)
      context.constructors++; context.adapter = this
    }
  }
  const { getClientProvider } = require('../dist/src/services/providers/client_factory')
  const { autoConnect } = require('../dist/src/services/auto_connect')
  const onNewLogin = async () => { throw new Error('synthetic seeded auth unexpectedly paired') }
  phase = 'real-adapter-startup'
  const startup = autoConnect(inventory, listener, getConfig, getClientProvider, onNewLogin, 'zapo')
  const duplicate = []
  for (let pass = 0; pass < 50; pass++) {
    for (const context of contexts.values()) if (context.adapter && !context.duplicate) {
      context.duplicate = true
      duplicate.push(getClientProvider({ phone: context.phone, listener, getConfig, onNewLogin }).then(value => {
        if (!value.connected) premature++
        assert.equal(value, context.adapter)
      }))
    }
    await delay(5)
  }
  await startup; await Promise.all(duplicate)
  await until(() => [...contexts.values()].every(context => context.adapter?.connected && context.native?.getState().connected))
  await until(() => [...contexts.values()].every(context => {
    const policy = context.native.deps.passiveTasks.pqPolicy
    return !!policy.isKeyUploadEnabled() === pq && !!policy.isOneToOneEnabled() === pq
  }))
  assert.equal(clients.size, count)
  assert.equal(premature, 0, 'factory returned an unconnected real adapter')
  phase = 'fake-peer-setup'
  for (const context of contexts.values()) {
    assert.equal(context.constructors, 1)
    assert.equal(context.sdkConstructors, 1)
    assert.equal(context.sdkConnects, 1)
    assert.equal(await inventory.getStatus(context.phone), 'online')
    context.pipeline ||= await context.server.waitForAuthenticatedPipeline(15000)
    await context.server.expectIq({ xmlns: 'passive', type: 'set' }, { timeoutMs: 15000 })
    const lid = `99970000${context.phone.slice(-4)}@lid`
    // FakePeer 1.4 exposes classic Signal bundles, not Kyber peer keys. PQ-on
    // exercises SDK policy and prekey provisioning, not real PQ-peer interop.
    context.peer = await context.server.createFakePeer({ jid: lid }, context.pipeline)
    context.peerLid = lid
    await context.store.session(context.phone).contacts.upsert({ jid: lid, lid, phoneNumber: `99980000${context.phone.slice(-4)}`, lastUpdatedMs: Date.now() })
    // Seed the exact canonical peer LID/PN mapping; no phone lookup is invented
    // by the adapter, and the fake peer owns the LID's actual Signal material.
  }
  phase = 'real-adapter-bidirectional-send'
  await Promise.all([...contexts.values()].map(async (context, index) => {
    for (let round = 0; round < rounds; round++) {
      const expected = `adapter-synthetic-out-${index}-${round}`, unoId = `adapter-${index}-${round}`
      const args = { phone: context.phone, listener, getConfig, onNewLogin }
      const [sender, overlappingLookup] = await Promise.all([getClientProvider(args), getClientProvider(args)])
      assert.equal(sender, context.adapter); assert.equal(overlappingLookup, sender)
      const peerMessage = context.peer.expectMessage({ timeoutMs: 20000 })
      void peerMessage.catch(() => undefined)
      const result = await sender.send({ to: context.peer.jid, type: 'text', text: { body: expected } }, { unoMessageId: unoId })
      assert(!result.error, 'real adapter returned a send error')
      assert.equal(result.ok?.messages?.[0]?.id, unoId)
      assert.equal(textOf((await peerMessage).message), expected)
      assert((await context.dataStore.loadKey(unoId))?.fromMe, 'real outgoing mapping was not persisted')
      sent++
      await context.peer.sendConversation(`adapter-synthetic-in-${index}-${round}`)
      // Round-trip one peer at a time while all session pairs run concurrently.
      // The fake peer's mutable ratchet must not race its own next decrypt.
      await until(() => context.incomingIds.size >= round + 1, 20000)
    }
  }))
  await until(() => received === count * rounds, 30000)
  await delay(settleMs)
  phase = 'final-invariants'
  for (const context of contexts.values()) {
    assert.equal(context.adapter.connected, true)
    assert.equal(context.native.getState().connected, true)
    assert.equal(context.constructors, 1)
    assert.equal(context.sdkConstructors, 1)
    assert.equal(context.sdkConnects, 1)
    assert.equal(context.incomingIds.size, rounds)
    for (const id of context.incomingIds) assert(await context.dataStore.loadKey(id), 'real incoming key was not persisted')
  }
  assert.equal(observations['query node timeout'] || 0, 0)
  assert.equal(observations['keepalive ping failed, reconnecting socket'] || 0, 0)
  assert.equal(groupListReplies, count)
  console.log(JSON.stringify({ result: 'passed', sdk: require('zapo-js/package.json').version,
    clients: count, rounds, sent, received, connected: count, premature,
    realClientZapo: true, realSqlite: true, oneInstancePerSession: true, perPeerRoundTrip: true,
    inboundLivenessPatch, pqFlags: pq, pqPolicyObserved: true, peerPqInteroperability: false, observations, queryContexts,
    groupListFixtureReplies: groupListReplies, invalidationNotifications: notifications,
    elapsedMs: Date.now() - started, externalNetwork: false, realAccounts: false,
    controlPlaneFixture: true, fullWorkerBootstrap: false, realRabbitRpc: false }))
}
main().catch(error => {
  console.error(JSON.stringify({ result: 'failed', phase, type: error.name,
    message: String(error.message).slice(0, 240), sent, received, premature, observations, queryContexts,
    adapterEvents: [...contexts.values()].map(context => ({ rawIncoming: context.rawIncoming, unavailable: context.unavailable, listenerEvents: context.listenerEvents })),
    connected: [...contexts.values()].filter(context => context.native?.getState().connected).length }))
  process.exitCode = 1
}).finally(async () => {
  await Promise.all([...contexts.values()].map(async context => {
    try { await context.adapter?.disconnect() } catch { process.exitCode = 1 }
    try { await context.server.stop() } catch { process.exitCode = 1 }
  }))
  await registry.destroy()
  closeAllSessionDatabases()
  clients.clear(); configs.clear()
  clientModule.ClientZapo = OriginalClient; redisModule.getRedis = originalRedis
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
  fs.rmSync(root, { recursive: true, force: true })
})
