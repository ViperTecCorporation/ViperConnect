// Entirely synthetic: real SDK/Noise/Signal/SQLite and provider factory against
// the official fake server in loopback. Run with Docker --network none.
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
process.env.NODE_ENV = 'test'
process.env.UNO_LOG_LEVEL = 'silent'
process.env.UNOAPI_SERVER_NAME = 'sdk_concurrency_fixture'
process.env.UNOAPI_PROCESS_ROLE = 'worker'
process.env.UNOAPI_STORAGE_SYNTHETIC_ONLY = 'false'
const count = Number(process.env.SDK_LAB_CLIENTS || 10)
const rounds = Number(process.env.SDK_LAB_MESSAGES || 20)
assert(Number.isInteger(count) && count > 0 && count <= 10)
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 100)
const sdk = require('zapo-js')
const { FakeWaServer, seedFakeMobilePrimary } = require('@zapo-js/fake-server')
const { createZapoStore } = require('../dist/src/services/zapo/zapo_store')
const { defaultConfig } = require('../dist/src/services/config')
const { clients } = require('../dist/src/services/client')
const clientModule = require('../dist/src/services/client_zapo')
const { resolveZapoConnectionPolicy } = require('../dist/src/services/zapo/zapo_connection_policy')
const { withZapoWebClientProfile, zapoWebClientDeviceOptions } = require('../dist/src/services/zapo/zapo_web_client_profile')
const OriginalClient = clientModule.ClientZapo
const web = process.env.SDK_LAB_TRANSPORT === 'web'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-concurrency-'))
const contexts = new Map(), observations = {}
const interesting = new Set(['query node timeout', 'noise handshake failed', 'failed to decode noise frame',
  'keepalive ping failed, reconnecting socket', 'keepalive ping success', 'socket open failed',
  'socket closed, scheduling reconnect', 'frame handler queue is full, resuming socket to preserve bounds'])
const log = (() => {
  const write = name => { if (interesting.has(name)) observations[name] = (observations[name] || 0) + 1 }
  const value = { level: 'error', trace: write, debug: write, info: write, warn: write, error: write, child: () => value }
  return value
})()
const textOf = message => message?.conversation || message?.extendedTextMessage?.text
const until = async (predicate, timeout = 10000) => {
  const end = Date.now() + timeout
  while (!predicate()) { assert(Date.now() < end, 'synthetic event deadline exceeded'); await delay(10) }
}
let received = 0, sent = 0, premature = 0
let phase = 'fixtures'
const started = Date.now()
async function main() {
  for (let index = 0; index < count; index++) {
    const phone = `9990000000${String(index).padStart(2, '0')}`
    const server = await FakeWaServer.start({ tcp: true })
    if (process.env.SDK_LAB_PQ === 'true') server.setAbProps({ props: [
      { configCode: 21198, configValue: 'true' }, { configCode: 24160, configValue: 'true' },
    ] })
    const store = createZapoStore({ useRedis: false, baseStore: root, sqlitePath: path.join(root, `${index}.sqlite`) })
    const profile = ['default', 'wa_personal', 'wa_business'][index % 3]
    const policy = resolveZapoConnectionPolicy(!web, index % 3 === 0 ? `2.3000.${1000000000 + index}` : '', index % 3 === 1 ? '2.3000.2000000000' : '')
    const primary = web ? undefined : await seedFakeMobilePrimary(store, phone, { phoneNumber: phone, lidUser: `9991000000${String(index).padStart(2, '0')}` })
    const native = await withZapoWebClientProfile(web ? profile : 'default', async () => new sdk.WaClient({ store, sessionId: phone, chatSocketUrls: [server.url],
      ...(web ? { ...zapoWebClientDeviceOptions(profile), ...policy } : { mobileTransport: { deviceInfo: primary.deviceInfo, tcpUrl: server.tcpUrl } }),
      testHooks: { noiseRootCa: server.noiseRootCa }, keepAliveIntervalMs: 1000, deadSocketTimeoutMs: 20000 }, log))
    native.on('message', event => { if (textOf(event.message)?.startsWith('synthetic-in-')) received++ })
    const context = { phone, native, server, store, profile: web ? profile : 'default', policy, config: {
      ...defaultConfig, provider: 'zapo', server: process.env.UNOAPI_SERVER_NAME, autoConnect: true, useRedis: false,
    } }
    contexts.set(phone, context)
    server.onAuthenticatedPipeline(pipeline => { if (pipeline.clientPayload?.kind === 'login') context.pipeline = pipeline })
    if (web) {
      phase = `pairing-${index}`
      let qrReady
      const qr = new Promise(resolve => { qrReady = resolve })
      native.once('auth_qr', () => qrReady())
      const connecting = withZapoWebClientProfile(profile, () => native.connect())
      const registration = await server.waitForAuthenticatedPipeline(10000)
      await server.runPairing(registration, { deviceJid: `${phone}:1@s.whatsapp.net`, deviceLid: `9991000000${String(index).padStart(2, '0')}:1@lid` }, async () => {
        await qr
        const auth = await store.session(phone).auth.load()
        return { advSecretKey: auth.advSecretKey, identityPublicKey: auth.registrationInfo.identityKeyPair.pubKey }
      })
      await until(() => context.pipeline?.clientPayload?.kind === 'login' && native.getState().registered && native.getState().connected, 20000)
      await connecting
      await native.disconnect()
    }
  }
  // Only the network-adapter boundary is injected. getClientProvider and
  // autoConnect below are the real application implementations, not replicas.
  clientModule.ClientZapo = class {
    constructor(phone) { this.context = contexts.get(phone); this.ready = false; this.context.adapter = this; this.context.constructors = (this.context.constructors || 0) + 1 }
    async connect() { this.context.connects = (this.context.connects || 0) + 1; await withZapoWebClientProfile(this.context.profile, () => this.context.native.connect()); this.ready = true }
    async disconnect() { await this.context.native.disconnect(); this.ready = false }
  }
  const { getClientProvider } = require('../dist/src/services/providers/client_factory')
  const { autoConnect } = require('../dist/src/services/auto_connect')
  const listener = { process: async () => undefined }, onNewLogin = async () => undefined
  const getConfig = async phone => { assert(contexts.has(phone)); return contexts.get(phone).config }
  const sessionStore = { getPhones: async () => [...contexts.keys()], setStatus: async () => undefined,
    syncConnection: async () => undefined, isStatusStandBy: async () => false }
  phase = 'orchestrated-startup'
  const startup = autoConnect(sessionStore, listener, getConfig, getClientProvider, onNewLogin, 'zapo')
  const duplicates = []
  for (let pass = 0; pass < 30; pass++) {
    for (const context of contexts.values()) {
      if (context.adapter && !context.duplicate) {
        context.duplicate = true
        duplicates.push(getClientProvider({ phone: context.phone, listener, getConfig, onNewLogin }).then(value => {
          if (!value.ready) premature++
        }))
      }
    }
    await delay(5)
  }
  await startup
  await Promise.all(duplicates)
  assert.equal(clients.size, count)
  assert.equal(premature, 0, 'factory exposed unready clients')
  phase = 'passive-and-payload-checks'
  for (const context of contexts.values()) {
    assert.equal(context.constructors, 1, 'duplicate adapter instance')
    assert.equal(context.connects, 1, 'duplicate initial connect')
    assert.equal(context.native.getState().connected, true)
    context.pipeline ||= await context.server.waitForAuthenticatedPipeline(10000)
    if (web) {
      const version = context.pipeline.clientPayload.raw.userAgent.appVersion
      const versionString = ['primary', 'secondary', 'tertiary', 'quaternary', 'quinary'].filter(key => Object.prototype.hasOwnProperty.call(version, key)).map(key => version[key]).join('.')
      assert.equal(versionString, context.policy.version, 'Web version leaked between concurrent sessions')
      const expectedPlatform = context.profile === 'wa_personal' ? 'ANDROID' : context.profile === 'wa_business' ? 'SMB_IOS' : 'WEB'
      assert.equal(context.pipeline.clientPayload.raw.userAgent.platform, sdk.proto.ClientPayload.UserAgent.Platform[expectedPlatform], 'Web profile leaked between concurrent sessions')
    }
    await context.server.expectIq({ xmlns: 'passive', type: 'set' }, { timeoutMs: 10000 })
    context.peer = await context.server.createFakePeer({ jid: `99980000${context.phone.slice(-4)}@s.whatsapp.net` }, context.pipeline)
  }
  phase = 'bidirectional-messages'
  await Promise.all([...contexts.values()].map(async (context, index) => {
    for (let round = 0; round < rounds; round++) {
      const expected = `synthetic-out-${index}-${round}`
      const peerMessage = context.peer.expectMessage({ timeoutMs: 15000 })
      await context.native.message.send(context.peer.jid, expected)
      assert.equal(textOf((await peerMessage).message), expected)
      sent++
      await context.peer.sendConversation(`synthetic-in-${index}-${round}`)
    }
  }))
  await until(() => received === count * rounds, 20000)
  await delay(3000)
  const connected = [...contexts.values()].filter(context => context.native.getState().connected).length
  assert.equal(connected, count)
  assert.equal(observations['keepalive ping failed, reconnecting socket'] || 0, 0)
  assert.equal(observations['query node timeout'] || 0, 0)
  console.log(JSON.stringify({ result: 'passed', sdk: sdk.WA_VERSION && require('zapo-js/package.json').version,
    clients: count, rounds, sent, received, connected, premature, oneInstancePerSession: true, transport: web ? 'web' : 'mobile', webVersionIsolation: web, elapsedMs: Date.now() - started,
    pqFlags: process.env.SDK_LAB_PQ === 'true', observations, realAccounts: false, externalNetwork: false,
    adapterBoundaryInjected: true, fullWorkerBootstrap: false }))
}
main().catch(error => {
  console.error(JSON.stringify({ result: 'failed', phase, type: error.name, message: error.message, sent, received, premature, observations,
    states: [...contexts.values()].map(context => context.native.getState()) }))
  process.exitCode = 1
}).finally(async () => {
  clientModule.ClientZapo = OriginalClient
  await Promise.all([...contexts.values()].map(async context => {
    try { await context.native.disconnect() } catch { /* continue fixture cleanup */ }
    try { await context.server.stop() } catch { /* continue fixture cleanup */ }
    try { await context.store.destroy() } catch { /* close owned DB below */ }
  }))
  clients.clear()
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
  fs.rmSync(root, { recursive: true, force: true })
})
