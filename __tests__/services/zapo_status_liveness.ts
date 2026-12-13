import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createStore, WaClient } from 'zapo-js'

// Actual SDK frame queue, decoder, dispatcher and Signal decrypt path. Only
// the socket and a deliberately slow in-memory store are controlled borders.
// No account, DB, external server or real ciphertext is used.
const sdkRoot = dirname(require.resolve('zapo-js/package.json'))
const commsFile = join(sdkRoot, 'dist/transport/WaComms.js')
const sdkRequire = createRequire(commsFile)
const { encodeBinaryNodeStanza } = require(join(sdkRoot, 'dist/transport/binary/index.js'))
const flush = async () => { for (let turn = 0; turn < 100; turn++) await Promise.resolve() }
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function harness() {
  const log: any = Object.fromEntries(['trace', 'debug', 'info', 'warn', 'error'].map(name => [name, jest.fn()]))
  log.child = () => log
  const module = { exports: {} as any }
  const load = (id: string) => id === './WaWebSocket'
    ? { WaWebSocket: class { setHandlers() {} } } : sdkRequire(id)
  new Function('require', 'module', 'exports', readFileSync(commsFile, 'utf8'))(load, module, module.exports)
  const comms: any = new module.exports.WaComms({ noise: {} }, log)
  comms.noiseSession = { encryptFrame: async (frame: Uint8Array) => frame, onSocketClosed() {} }
  comms.handlingRequests = true
  comms.socket.send = jest.fn(async () => undefined)
  const store = createStore(), id = 'synthetic-status-liveness'
  const session = store.session(id).session
  const read = session.getSession.bind(session), gate = deferred()
  const blocked = jest.spyOn(session, 'getSession').mockImplementation(async address => { await gate.promise; return read(address) })
  const client: any = new WaClient({ store, sessionId: id, recoverFromClientTooOld: false }, log)
  client.deps.nodeTransport.bindComms(comms)
  comms.stanzaHandler = (frame: Uint8Array) => client.handleIncomingFrame(frame)
  return { client, comms, store, gate, blocked, log }
}

describe('SDK status processing and IQ liveness', () => {
  test('pending IQ must not wait behind eight status decrypts stalled on store reads', async () => {
    const { client, comms, store, gate, blocked } = harness()
    const query = client.deps.nodeOrchestrator.query({ tag: 'iq', attrs: { id: 'synthetic-ping', type: 'get', xmlns: 'w:p' } }, 5000)
    let resolved = false
    const completion = query.then(() => { resolved = true })
    try {
      await flush()
      for (let index = 0; index < 8; index++) comms.scheduleDecodedFrame(encodeBinaryNodeStanza({
        tag: 'status', attrs: { id: `synthetic-status-${index}`, from: 'status@broadcast', type: 'media', participant: `9991000000${index}@lid` },
        content: [{ tag: 'enc', attrs: { type: 'msg', v: '2' }, content: Uint8Array.of(0) }],
      }))
      await flush()
      expect(blocked).toHaveBeenCalledTimes(8)
      comms.scheduleDecodedFrame(encodeBinaryNodeStanza({ tag: 'iq', attrs: { id: 'synthetic-ping', type: 'result' } }))
      await flush()
      expect(resolved).toBe(true)
    } finally {
      gate.resolve()
      await flush()
      await completion
      await store.destroy()
    }
  })

  test('malformed status decrypts defer retry preparation so completed store reads release frame slots', async () => {
    const { client, comms, store, gate } = harness()
    const retryGate = deferred()
    const registration = jest.spyOn(client.deps.retryCoordinator.deps.signalStore, 'getRegistrationInfo')
      .mockImplementation(async () => { await retryGate.promise; return null })
    const query = client.deps.nodeOrchestrator.query({ tag: 'iq', attrs: { id: 'synthetic-ping', type: 'get', xmlns: 'w:p' } }, 5000)
    let resolved = false
    const completion = query.then(() => { resolved = true })
    try {
      gate.resolve()
      for (let index = 0; index < 16; index++) comms.scheduleDecodedFrame(encodeBinaryNodeStanza({
        tag: 'status', attrs: { id: `synthetic-status-${index}`, from: 'status@broadcast', type: 'media', participant: `9991000000${index}@lid` },
        content: [{ tag: 'enc', attrs: { type: 'msg', v: '2' }, content: Uint8Array.of(0) }],
      }))
      comms.scheduleDecodedFrame(encodeBinaryNodeStanza({ tag: 'iq', attrs: { id: 'synthetic-ping', type: 'result' } }))
      for (let turn = 0; turn < 5; turn++) await flush()
      expect(registration).toHaveBeenCalled()
      expect(resolved).toBe(true)
      expect(comms.frameHandlerQueue.inFlight()).toBe(0)
    } finally {
      retryGate.resolve()
      gate.resolve()
      await flush()
      await completion
      await store.destroy()
    }
  })
})
