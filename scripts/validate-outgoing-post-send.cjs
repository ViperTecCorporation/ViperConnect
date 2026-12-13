/* Synthetic DEV smoke: real loopback HTTP, production IncomingJob/media helper,
 * file streaming and the real SQLite data store/status projection. WhatsApp,
 * AMQP, webhook receivers and the Redis invalidation bus are synthetic.
 * Run ONLY in a disposable --network none container; see the diagnostic report.
 */
'use strict'
const assert = require('node:assert/strict')
const http = require('node:http')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { mkdtempSync, mkdirSync, createWriteStream, statSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')

if (process.env.VIPERCONNECT_SYNTHETIC_POST_SEND !== 'true') throw new Error('Explicit synthetic DEV opt-in required')
process.env.UNOAPI_PROCESS_ROLE = 'worker'
process.env.UNOAPI_SERVER_NAME = 'synthetic_worker'
process.env.UNOAPI_STORAGE_WORKER_ID = 'synthetic_worker'
process.env.UNO_LOG_LEVEL = 'silent'
const dist = resolve(process.env.VIPERCONNECT_SMOKE_DIST || join(__dirname, '../dist/src'))
const publications = []
const stub = (name, exports) => { const id = require.resolve(join(dist, name)); require.cache[id] = { id, filename: id, loaded: true, exports } }
stub('amqp.js', { amqpPublish: async (...args) => { publications.push(args) } })
const { applySqliteStatuses } = require(join(dist, 'services/session_storage/status_projection.js'))
stub('services/messages/session_message_status.js', { recordSessionWebhookStatuses: async (phone, event, config) => {
  const statuses = event.entry.flatMap(entry => entry.changes.flatMap(change => change.value.statuses || []))
  await applySqliteStatuses(phone, config, statuses.map(({ id, status }) => ({ id, status })), async () => {})
} })
const { IncomingJob } = require(join(dist, 'jobs/incoming.js'))
const { defaultConfig } = require(join(dist, 'services/config.js'))
const { getDataStoreSqlite } = require(join(dist, 'services/session_storage/data_store_sqlite.js'))
const { openSessionDatabase, closeAllSessionDatabases } = require(join(dist, 'services/session_storage/database.js'))
const fetch = require('node-fetch')
const phone = '14155550101', size = 17_935_382, requests = new Map()
const root = mkdtempSync(join(tmpdir(), 'viperconnect-post-send-smoke-'))
const config = { ...defaultConfig, provider: 'zapo', server: 'synthetic_worker', useRedis: false, outgoingIdempotency: true,
  baseStore: root, sessionStorage: { backend: 'sqlite', storageId: randomUUID(), generation: 1, owner: 'synthetic_worker', state: 'active', fixture: true },
  webhooks: [{ ...defaultConfig.webhooks[0], sendNewMessages: true, sendUpdateMessages: true }] }
const results = [], sockets = new Set()
let dataStore, origin, peakRss = process.memoryUsage().rss, peakExternal = process.memoryUsage().external
const sample = setInterval(() => { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakExternal = Math.max(peakExternal, m.external) }, 25)
const server = http.createServer(async (req, res) => {
  const path = req.url, count = (requests.get(path) || 0) + 1
  requests.set(path, count)
  if (path === '/pre-ack-reset' && count === 1) { req.socket.destroy(); return }
  if (path === '/denied.apk') { res.writeHead(403); res.end('Synthetic denial'); return }
  if (path.startsWith('/slow')) {
    await new Promise(resolveDelay => {
      const timer = setTimeout(resolveDelay, 7000)
      res.once('close', () => { clearTimeout(timer); resolveDelay() })
    })
  }
  if (res.destroyed) return
  if (path === '/reset.apk' && count === 1) {
    res.writeHead(200, { 'content-length': size }); res.write(Buffer.alloc(65536))
    const timer = setTimeout(() => res.destroy(), 20)
    res.once('close', () => clearTimeout(timer))
    return
  }
  const responseSize = path.endsWith('.mp3') ? 171264 : size
  res.writeHead(200, { 'content-length': path === '/pre-ack-reset' ? 2 : responseSize })
  if (path === '/pre-ack-reset') { res.end('ok'); return }
  try {
    for (let offset = 0; offset < responseSize && !res.destroyed; offset += 65536) {
      if (!res.write(Buffer.alloc(Math.min(65536, responseSize - offset)))) await once(res, 'drain')
    }
    if (!res.destroyed) res.end()
  } catch { /* intentional synthetic client interruption */ }
})
server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })

async function runCase(name, path, options = {}) {
  const id = `synthetic_${name}`, providerId = `provider_${name}`, started = Date.now()
  const target = 'synthetic-group@g.us'
  const type = options.preAck ? 'audio' : 'document', expectedBytes = options.preAck ? 171264 : size
  let attempts = 0, accepted = 0, receiptAt, failReceipt = !!options.failReceipt, failEcho = !!options.failEcho
  let streamBytes = 0, maxBufferedBytes = 0, uploads = 0, echoes = 0
  const mediaStore = { saveMediaBuffer: async () => { throw new Error('Whole-buffer cache forbidden') }, saveMediaStream: async (_file, body) => {
    uploads++
    const destination = join(root, `${id}.apk`)
    const meter = new Transform({ transform(chunk, _encoding, callback) {
      streamBytes += chunk.length; maxBufferedBytes = Math.max(maxBufferedBytes, body.readableLength || 0, chunk.length)
      callback(null, chunk)
    } })
    await pipeline(body, meter, createWriteStream(destination))
    assert.equal(statSync(destination).size, expectedBytes)
    return true
  } }
  config.getStore = async () => ({ dataStore, mediaStore })
  const incoming = { send: async () => {
    attempts++
    if (options.preAck) await fetch(`${origin}/pre-ack-reset`)
    accepted++
    const key = { id: providerId, remoteJid: target, fromMe: true }
    await dataStore.setUnoId(providerId, id)
    await dataStore.setKey(providerId, key); await dataStore.setKey(id, key)
    return { ok: { messages: [{ id }] } }
  } }
  const outgoing = { sendHttp: async (_phone, _webhook, event) => {
    const value = event.entry[0].changes[0].value
    if (value.statuses?.length) {
      if (failReceipt) { failReceipt = false; throw new Error('synthetic_receipt_unavailable') }
      assert.equal(value.statuses[0].id, id)
      assert.equal(value.statuses[0].provider_message_id, providerId)
      assert.equal(value.statuses[0].status, 'sent')
      receiptAt ??= Date.now()
    } else {
      if (failEcho) { failEcho = false; throw new Error('synthetic_echo_unavailable') }
      const message = value.messages[0]
      assert.equal(message.id, id); assert.equal(message.group_id, target)
      assert.equal(message[type].id, `${phone}/${id}`); echoes++
    }
  } }
  const envelope = { id, payload: { to: target, type, [type]: { link: `${origin}${path}`, filename: `${name}.${options.preAck ? 'mp3' : 'apk'}` } } }
  let job = new IncomingJob(incoming, outgoing, async () => config)
  const beforeRequests = requests.get(path) || 0
  let failure
  try { await job.consume(phone, envelope, { countRetries: 1, maxRetries: 5 }) } catch (error) { failure = error }
  if (options.retry) {
    assert.ok(failure, `${name}: failure was not simulated`)
    if (options.preAck) { assert.equal(accepted, 0); assert.equal(receiptAt, undefined) }
    else assert.equal(accepted, 1)
    if (options.failReceipt) assert.equal(requests.get(path) || 0, beforeRequests)
    // Recreate both job and real SQLite connections: ACK evidence is not a JS-local flag.
    closeAllSessionDatabases(); dataStore = await getDataStoreSqlite(phone, config)
    job = new IncomingJob(incoming, outgoing, async () => config)
    await job.consume(phone, envelope, { countRetries: 2, maxRetries: 5 })
  } else if (options.permanentCacheFailure) {
    assert.ok(failure); assert.equal(accepted, 1)
    await assert.rejects(job.consume(phone, envelope, { countRetries: 5, maxRetries: 5 }))
    assert.equal(await dataStore.loadMediaPayload(id), undefined)
    assert.equal(echoes, 0)
  } else if (failure) throw failure
  assert.equal(accepted, 1, `${name}: duplicate provider acceptance`)
  assert.equal(attempts, options.preAck ? 2 : 1, `${name}: duplicate send attempt after ACK`)
  assert.ok(receiptAt, `${name}: accepted send was not confirmed`)
  assert.ok(receiptAt - started < 2000, `${name}: ACK waited for cache`)
  const projected = JSON.parse(openSessionDatabase(phone, config).getValue(`unoapi:zapo:panel:${phone}:outgoing:${id}`).toString())
  assert.equal(projected.status, 'sent')
  if (!options.permanentCacheFailure) {
    assert.equal((await dataStore.loadMediaPayload(id)).id, `${phone}/${id}`)
    assert.equal(echoes, 1)
  }
  if (options.failEcho) { assert.equal(uploads, 1); assert.equal((requests.get(path) || 0) - beforeRequests, 1) }
  results.push({ case: name, passed: true, provider_attempts: attempts, accepted_sends: accepted, receipt_ms: receiptAt - started,
    total_ms: Date.now() - started, cached_bytes_processed: streamBytes, largest_observed_buffer: maxBufferedBytes, uploads, echoes,
    failure: failure?.code || failure?.name })
}

async function main() {
  try {
    mkdirSync(root, { recursive: true })
    openSessionDatabase(phone, config, { create: true })
    dataStore = await getDataStoreSqlite(phone, config)
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    origin = `http://127.0.0.1:${server.address().port}`
    await runCase('slow_apk_first', '/slow-1.apk')
    await runCase('slow_apk_repeat', '/slow-2.apk')
    await runCase('post_ack_reset', '/reset.apk', { retry: true })
    await runCase('pre_ack_reset', '/audio.mp3', { retry: true, preAck: true })
    await runCase('receipt_retry', '/receipt.apk', { retry: true, failReceipt: true })
    await runCase('echo_retry', '/echo.apk', { retry: true, failEcho: true })
    await runCase('persistent_cache_403', '/denied.apk', { permanentCacheFailure: true })
    assert.ok(publications.length >= results.length)
    process.stdout.write(JSON.stringify({ synthetic: true, whatsapp_and_delivery_transport: 'simulated', sqlite_and_http: 'real',
      apk_bytes: size, results, peak_rss_bytes: peakRss, peak_external_bytes: peakExternal, temp_removed_on_exit: root }, null, 2) + '\n')
  } finally {
    clearInterval(sample)
    for (const socket of sockets) socket.destroy()
    await new Promise(resolveClose => server.close(resolveClose))
    closeAllSessionDatabases()
    assert.ok(root.startsWith(join(tmpdir(), 'viperconnect-post-send-smoke-')))
    rmSync(root, { recursive: true, force: true })
  }
}
main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1 })
