/* eslint-disable @typescript-eslint/no-explicit-any */
import { dirname, join } from 'node:path'
import { createStore, WaClient } from 'zapo-js'

// Real installed SDK auth/prekey storage, PQ generator, incoming registry,
// orchestrator, binary codec and bounded transport queue. Only the already-
// decoded Noise/socket boundary is synthetic; no external socket is opened.
const sdkRoot = dirname(require.resolve('zapo-js/package.json'))
const { WaComms } = require(join(sdkRoot, 'dist/transport/WaComms.js'))
const { encodeBinaryNodeStanza, decodeBinaryNodeStanza } = require(join(sdkRoot, 'dist/transport/binary/index.js'))
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
const until = async (check: () => boolean, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('synthetic_pq_deadline')
}

async function harness(pq: boolean, index: number, rejectPq: boolean) {
  const store = createStore()
  const logger: any = Object.fromEntries(['trace', 'debug', 'info', 'warn', 'error'].map(name => [name, jest.fn()]))
  logger.child = () => logger
  const sessionId = `synthetic-pq-liveness-${index}`
  const client: any = new WaClient({ store, sessionId }, logger)
  await client.auth.loadOrCreateCredentials()
  const session: any = store.session(sessionId)
  await session.preKey.setPqMigrated(true)
  client.deps.abPropsCoordinator.cache.set('pq_keys_upload', pq)
  client.deps.abPropsCoordinator.cache.set('pq_1on1_message_enabled', pq)
  client.deps.abPropsCoordinator.cache.set('pq_batch_upload_size', 1)
  expect(!!client.deps.passiveTasks.pqPolicy.isKeyUploadEnabled()).toBe(pq)
  const comms: any = new WaComms({ noise: {} }, logger)
  comms.noiseSession = { encryptFrame: async (value: Uint8Array) => value }
  comms.connected = true
  comms.handlingRequests = true
  comms.stanzaHandler = (frame: Uint8Array) => client.handleIncomingFrame(frame)
  client.deps.nodeTransport.bindComms(comms)
  client.deps.connectionManager.comms = comms
  const sent: any[] = []
  let closing = false
  comms.socket.send = async (wire: Uint8Array) => {
    const node = await decodeBinaryNodeStanza(wire)
    sent.push(node)
    if (node.tag === 'iq') {
      const refusal = rejectPq && node.attrs.xmlns === 'encrypt'
      const response = { tag: 'iq', attrs: { id: node.attrs.id, type: refusal ? 'error' : 'result' },
        ...(refusal ? { content: [{ tag: 'error', attrs: { code: '500', text: 'synthetic-refusal' } }] } : {}) }
      queueMicrotask(() => { if (!closing) comms.scheduleDecodedFrame(encodeBinaryNodeStanza(response)) })
    }
  }
  const inject = (node: any) => comms.scheduleDecodedFrame(encodeBinaryNodeStanza(node))
  const close = async () => {
    // Quiesce admission before rejecting queries, so released handlers cannot
    // open another query while the test is tearing down the fixture.
    closing = true
    comms.noiseSession = null
    comms.connectionGeneration++
    comms.viperDiscardPendingFrames()
    client.deps.connectionManager.comms = null
    client.deps.nodeTransport.bindComms(null)
    client.deps.nodeOrchestrator.clearPending(new Error('synthetic_fixture_cleanup'))
    try { await until(() => comms.frameHandlerQueue.inFlight() === 0) }
    finally { await store.destroy() }
  }
  return { client, comms, sent, inject, close }
}

describe('SDK PQ notification liveness', () => {
  const variants = [false, true].flatMap(pq => [8, 16, 32].flatMap(notifications => [false, true].map(rejectPq => ({ pq, notifications, rejectPq }))))
  test.each(variants)('ten clients retain ACK and IQ liveness: PQ=$pq notifications=$notifications IQerror=$rejectPq', async ({ pq, notifications, rejectPq }) => {
    const fixtures: Awaited<ReturnType<typeof harness>>[] = []
    try {
      const created = await Promise.allSettled(Array.from({ length: 10 }, (_value, index) => harness(pq, index, rejectPq)))
      for (const result of created) if (result.status === 'fulfilled') fixtures.push(result.value)
      expect(created.every(result => result.status === 'fulfilled')).toBe(true)
      const outcomes = await Promise.all(fixtures.map(async (fixture, clientIndex) => {
        for (let index = 0; index < notifications; index++) fixture.inject({
          tag: 'notification', attrs: { id: `synthetic-pq-${clientIndex}-${index}`, type: 'encrypt', from: 's.whatsapp.net' },
          content: [{ tag: 'pq_count', attrs: { value: '0' } }],
        })
        await until(() => fixture.sent.filter(node => node.tag === 'ack').length >= 8)
        if (pq) await until(() => fixture.sent.some(node => node.tag === 'iq' && node.attrs.xmlns === 'encrypt'))
        const id = `synthetic-keepalive-${clientIndex}`
        // Collect every result before asserting so one failure cannot leave
        // the other nine clients' timers/rejections unobserved.
        const result = await fixture.client.deps.nodeOrchestrator.query({
          tag: 'iq', attrs: { id, type: 'get', xmlns: 'w:p', to: 's.whatsapp.net' },
        }, 300).then((node: any) => ({ matched: node.tag === 'iq' && node.attrs.id === id && node.attrs.type === 'result' }),
          (error: Error) => ({ matched: false, error: error.message }))
        if (result.matched) await until(() => fixture.comms.frameHandlerQueue.inFlight() === 0 && fixture.comms.frameHandlerQueue.pending() === 0)
        return { ...result, acknowledgements: fixture.sent.filter(node => node.tag === 'ack').length,
          pendingQueries: fixture.client.deps.nodeOrchestrator.hasPending() }
      }))
      expect(outcomes).toEqual(Array.from({ length: 10 }, () => ({ matched: true, acknowledgements: notifications, pendingQueries: false })))
    } finally {
      const results = await Promise.allSettled(fixtures.map(fixture => fixture.close()))
      expect(results.every(result => result.status === 'fulfilled')).toBe(true)
      await flush()
    }
  }, 10_000)
})
