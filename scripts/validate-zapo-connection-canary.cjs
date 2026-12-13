// Explicit DEV-only, one-account canary. No app bootstrap, HTTP listener or QR.
// Sending is off unless separately authorized for one explicit recipient.
const assert = require('node:assert/strict')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { canaryOutboundPlan } = require('./lib/zapo-canary-outbound.cjs')
const redisUrl = new URL(process.env.REDIS_URL || '')
assert.equal(redisUrl.hostname, 'redis')
assert.equal(process.env.UNOAPI_SERVER_NAME, 'mobile_lab')
assert.equal(process.env.UNOAPI_PROCESS_ROLE, 'worker')
assert.equal(process.env.ZAPO_CANARY_APPROVED_SUFFIX, '3915')
assert.equal(process.env.UNOAPI_STORAGE_SYNTHETIC_ONLY, 'false')
const seconds = Number(process.env.ZAPO_CANARY_SECONDS || 120)
assert(Number.isInteger(seconds) && seconds >= 30 && seconds <= 1800)
const sendTo = process.env.ZAPO_CANARY_SEND_TO || ''
if (sendTo) {
  assert.equal(process.env.ZAPO_CANARY_ALLOW_SEND, 'I_AUTHORIZE_ONE_DEV_TEXT')
  assert(/^\d{8,15}$/.test(sendTo), 'one numeric recipient required')
}
// Prevent existing application loggers from printing data/URLs from the account.
process.env.UNO_LOG_LEVEL = 'silent'
process.env.LOG_LEVEL = 'error'
const { getRedis } = require('../dist/src/services/redis')
const { getConfigRedis } = require('../dist/src/services/config_redis')
const { ClientZapo } = require('../dist/src/services/client_zapo')
const { clients } = require('../dist/src/services/client')
const { ZapoStoreRegistry } = require('../dist/src/services/zapo/zapo_store_registry')
const { guardZapoSdkConnect } = require('../dist/src/services/zapo/zapo_sdk_recovery')
const moduleName = process.env.ZAPO_CANARY_SDK_MODULE || 'zapo-js'
assert(['zapo-js', '/app/lab-dependencies/zapo112'].includes(moduleName))
const sdk = require(moduleName)
const sdkRoot = moduleName === 'zapo-js' ? path.dirname(require.resolve('zapo-js/package.json')) : moduleName
const sdkVersion = require(path.join(sdkRoot, 'package.json')).version
const outboundPlan = canaryOutboundPlan(process.env, sdkVersion)
const expectedLiveness = process.env.ZAPO_CANARY_EXPECT_LIVENESS || ''
if (expectedLiveness) {
  assert.equal(expectedLiveness, 'VIPER_ZAPO_INBOUND_LIVENESS_V2')
  for (const format of ['', 'esm/']) for (const file of ['transport/WaComms.js', 'transport/node/WaNodeTransport.js', 'client/WaClientFactory.js']) {
    assert(require('node:fs').readFileSync(path.join(sdkRoot, `dist/${format}${file}`), 'utf8').includes(expectedLiveness), 'expected SDK liveness patch missing')
  }
}
const disableSignalPq = process.env.ZAPO_CANARY_DISABLE_SIGNAL_PQ === 'true'
const observations = {}, states = [], listeners = {}, receipts = new Map(), started = Date.now()
let sentProviderId, sendAccepted = false
const acceptedMessages = []
const safeEvents = new Set(['socket open start', 'socket open success (race winner)', 'socket open failed',
  'socket closed, scheduling reconnect', 'noise handshake failed', 'failed to decode noise frame',
  'noise session established', 'comms connected and noise session established',
  'received success node', 'query node timeout', 'keepalive ping failed, reconnecting socket',
  'keepalive ping success', 'uploaded pq prekeys to server', 'pq prekey upload errored',
  'pq prekey add outcome unknown, keeping the stored keys', 'frame handler queue is full, resuming socket to preserve bounds'])
const sdkLog = bindings => {
  const write = message => {
    if (!safeEvents.has(message)) return
    const context = typeof bindings?.context === 'string' && /^[a-zA-Z.-]{1,60}$/.test(bindings.context) ? bindings.context : undefined
    const label = context ? `${message}:${context}` : message
    observations[label] = (observations[label] || 0) + 1
  }
  return { level: 'error', trace: write, debug: write, info: write, warn: write, error: write,
    child: child => sdkLog({ ...bindings, ...child }) }
}
let service, registry, nativeClient, redis, phase = 'redis'
async function main() {
  redis = await getRedis()
  let cursor = 0; const matching = []
  do {
    const page = await redis.scan(cursor, { MATCH: 'unoapi-config:*3915', COUNT: 200 })
    cursor = page.cursor
    for (const key of page.keys) if (/^unoapi-config:\d{8,15}$/.test(key)) matching.push(key.slice('unoapi-config:'.length))
  } while (cursor !== 0)
  assert.equal(matching.length, 1, 'one explicitly approved DEV session is required')
  phase = 'configuration'
  const phone = matching[0], config = await getConfigRedis(phone)
  assert.equal(config.provider, 'zapo')
  assert.equal(config.server, 'mobile_lab')
  assert.equal(config.autoConnect, true)
  assert.equal(config.sessionStorage?.state, 'offline')
  assert.equal(config.sessionStorage?.owner, 'mobile_lab')
  phase = 'stored-auth'
  registry = new ZapoStoreRegistry()
  const store = registry.get(config, phone), credentials = await store.session(phone).auth.load()
  assert(credentials?.meJid, 'stored-auth required; do not create a pairing in this test')
  if (sdkVersion === '1.12.2') {
    const preKey = store.session(phone).preKey
    assert.equal(typeof preKey.getPqMigrated === 'function' && await preKey.getPqMigrated(), false, 'legacy canary refuses already-PQ credentials')
  }
  const listener = { process: async (_phone, _messages, type) => {
    if (type === 'qrcode') throw new Error('canary_pairing_forbidden')
    listeners[type] = (listeners[type] || 0) + 1
  } }
  const factory = (options, run, fence) => {
    nativeClient = guardZapoSdkConnect(new sdk.WaClient(options, sdkLog({})), run, fence)
    if (disableSignalPq) {
      // Diagnostic A/B only: this exact object is shared by the installed
      // 1.13 factory's resolver, retry coordinator and passive tasks. Incoming
      // decryption and the stored keys are deliberately not touched.
      assert.equal(sdkVersion, '1.13.0')
      const policy = nativeClient.deps.passiveTasks.pqPolicy
      assert.equal(typeof policy.isKeyUploadEnabled, 'function')
      assert.equal(typeof policy.isOneToOneEnabled, 'function')
      policy.isKeyUploadEnabled = () => false
      policy.isOneToOneEnabled = () => false
    }
    nativeClient.on('auth_qr', () => { throw new Error('canary_pairing_forbidden') })
    if (sendTo) nativeClient.on('receipt', event => {
      if (event.fromSelfDevice || !['delivered', 'read', 'played'].includes(event.status)) return
      for (const id of event.messageIds || []) {
        // Bound observations to avoid retaining unrelated receipt history.
        if (receipts.size < 100 || receipts.has(id)) receipts.set(id, event.status)
      }
    })
    return nativeClient
  }
  phase = 'client-construction'
  service = new ClientZapo(phone, listener, getConfigRedis, async () => { throw new Error('canary_new_login_forbidden') }, registry, factory)
  clients.set(phone, service)
  console.log(JSON.stringify({ event: 'canary-start', sdkVersion, disableSignalPq, sessionHash: createHash('sha256').update(phone).digest('hex').slice(0, 12), seconds, outboundSend: !!sendTo, appBootstrap: false }))
  phase = 'connect'
  await service.connect(1)
  if (sendTo) {
    assert.notEqual(sendTo, phone, 'do not send to the source session')
    for (const payload of outboundPlan) {
      phase = `one-authorized-${payload.type}`
      const unoMessageId = randomUUID(), sendStarted = Date.now()
      // At most one text and one fixed synthetic document. Never retry an
      // uncertain result, including a missing receipt or correlation key.
      const result = await service.send(payload, { unoMessageId })
      assert(result?.ok?.messages?.some(message => message.id === unoMessageId), 'send did not confirm the requested ID')
      sendAccepted = true
      const key = await service.unoStore.dataStore.loadKey(unoMessageId)
      assert(key?.id, 'provider correlation missing after accepted send; do not resend')
      sentProviderId ||= key.id
      acceptedMessages.push({ type: payload.type, providerId: key.id })
      console.log(JSON.stringify({ event: 'canary-send-accepted', sdkVersion, type: payload.type, elapsedMs: Date.now() - sendStarted,
        messageHash: createHash('sha256').update(key.id).digest('hex').slice(0, 12), delivered: receipts.has(key.id) }))
    }
  }
  phase = 'observe'
  const until = Date.now() + seconds * 1000
  let previous
  while (Date.now() < until) {
    const connected = !!nativeClient?.getState().connected
    if (connected !== previous) {
      states.push({ atMs: Date.now() - started, connected })
      console.log(JSON.stringify({ event: 'canary-state', ...states[states.length - 1] }))
      previous = connected
    }
    await delay(1000)
  }
  const policy = nativeClient?.deps?.passiveTasks?.pqPolicy
  console.log(JSON.stringify({ event: 'canary-result', sdkVersion, elapsedMs: Date.now() - started, states, observations, listeners,
    flags: policy ? { pqUpload: !!policy.isKeyUploadEnabled(), pqOneToOne: !!policy.isOneToOneEnabled() } : undefined,
    connected: !!nativeClient?.getState().connected, outboundSend: !!sendTo, livenessPatch: expectedLiveness || null,
    ...(sendTo ? { sendAccepted, deliveryReceipt: receipts.get(sentProviderId) || null,
      outboundResults: acceptedMessages.map(row => ({ type: row.type, deliveryReceipt: receipts.get(row.providerId) || null })) } : {}) }))
  assert(states.length > 0 && states.every(row => row.connected), 'connection did not remain stable in the observation window')
  if (sendTo) assert(acceptedMessages.length === outboundPlan.length && acceptedMessages.every(row => receipts.has(row.providerId)),
    'accepted send has no delivery proof in this observation window; do not resend')
}
main().catch(error => {
  const frames = String(error.stack || '').split('\n').slice(1, 5).map(line => line.match(/([A-Za-z0-9_.-]+\.(?:c?js|mjs|ts):\d+:\d+)/)?.[1]).filter(Boolean)
  console.log(JSON.stringify({ event: 'canary-failed', sdkVersion, phase, frames, type: error.name, code: /^[A-Z0-9_]{1,60}$/.test(error.code || '') ? error.code : undefined,
    reason: ['canary_pairing_forbidden', 'canary_new_login_forbidden'].includes(error.message) ? error.message : 'inspect-sanitized-observations', observations, states }))
  process.exitCode = 1
}).finally(async () => {
  try { await service?.disconnect() } catch { process.exitCode = 1 }
  try { await registry?.destroy() } catch { process.exitCode = 1 }
  try { if (redis?.status === 'ready') await redis.quit(); else redis?.disconnect() } catch { /* bounded process shutdown below */ }
  setTimeout(() => process.exit(process.exitCode || 0), 500).unref()
})
