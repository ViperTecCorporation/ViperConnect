import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { createStore } from 'zapo-js'

const patch = require('../../scripts/patch-zapo-inbound-liveness.cjs')
const sdkRoot = dirname(require.resolve('zapo-js/package.json'))
const commsFile = join(sdkRoot, 'dist/transport/WaComms.js')
const transportFile = join(sdkRoot, 'dist/transport/node/WaNodeTransport.js')
const factoryFile = join(sdkRoot, 'dist/client/WaClientFactory.js')
const clientFile = join(sdkRoot, 'dist/client/WaClient.js')
const binaryFile = join(sdkRoot, 'dist/transport/binary/index.js')
const binary = require(binaryFile)
const flush = async () => { for (let turn = 0; turn < 100; turn++) await Promise.resolve() }
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const iq = (id: string, type = 'result') => binary.encodeBinaryNodeStanza({ tag: 'iq', attrs: { id, type } })
const status = (index: number) => binary.encodeBinaryNodeStanza({
  tag: 'status', attrs: { id: `synthetic-status-${index}`, from: 'status@broadcast', type: 'media', participant: `9991000000${index}@lid` },
  content: [{ tag: 'enc', attrs: { type: 'msg', v: '2' }, content: Uint8Array.of(0) }],
})

/** Execute transformations in memory, never patch the installed SDK in a test. */
function harness(options: { decodeGate?: ReturnType<typeof deferred> } = {}) {
  const sources = new Map([
    [commsFile, patch.patchWaComms(readFileSync(commsFile, 'utf8'))],
    [transportFile, patch.patchWaNodeTransport(readFileSync(transportFile, 'utf8'))],
    [factoryFile, patch.patchWaClientFactory(readFileSync(factoryFile, 'utf8'))],
  ])
  const cache = new Map<string, any>()
  const decode = jest.fn(async (frame: Uint8Array) => {
    await options.decodeGate?.promise
    return binary.decodeBinaryNodeStanza(frame)
  })
  const load = (file: string): any => {
    const cached = cache.get(file)
    if (cached) return cached.exports
    const module = { exports: {} as any }
    cache.set(file, module)
    const ordinary = createRequire(file)
    const requirePatched = (name: string) => {
      if (name === './WaWebSocket' && file === commsFile) return { WaWebSocket: class { setHandlers() {} } }
      const resolved = ordinary.resolve(name)
      if (resolved === binaryFile) return { ...binary, decodeBinaryNodeStanza: decode }
      if (sources.has(resolved)) return load(resolved)
      return ordinary(name)
    }
    new Function('require', 'module', 'exports', sources.get(file) || readFileSync(file, 'utf8'))(requirePatched, module, module.exports)
    return module.exports
  }
  const log: any = Object.fromEntries(['trace', 'debug', 'info', 'warn', 'error'].map(name => [name, jest.fn()]))
  log.level = 'error'; log.child = () => log
  const comms: any = new (load(commsFile).WaComms)({ noise: {} }, log)
  comms.noiseSession = { encryptFrame: async (frame: Uint8Array) => frame, onSocketClosed() {} }
  comms.handlingRequests = true
  comms.socket.send = jest.fn(async () => undefined)
  comms.closeSocketAndResume = jest.fn(async () => { comms.resumeInFlight = true })
  const store = createStore(), sessionId = 'synthetic-priority-iq'
  const session = store.session(sessionId).session, gate = deferred()
  const read = session.getSession.bind(session)
  const blocked = jest.spyOn(session, 'getSession').mockImplementation(async address => { await gate.promise; return read(address) })
  const client: any = new (load(clientFile).WaClient)({ store, sessionId, recoverFromClientTooOld: false }, log)
  const transport = client.deps.nodeTransport, orchestrator = client.deps.nodeOrchestrator
  transport.bindComms(comms)
  comms.stanzaHandler = (frame: Uint8Array) => client.handleIncomingFrame(frame)
  const frameIn = jest.fn(), nodeIn = jest.fn()
  transport.on('frame_in', frameIn); transport.on('node_in', nodeIn)
  const query = (id = 'synthetic-ping') => {
    const pending = orchestrator.query({ tag: 'iq', attrs: { id, type: 'get', xmlns: 'w:p' } }, 5000)
    void pending.catch(() => undefined)
    return pending
  }
  const cleanup = async () => {
    gate.resolve(); options.decodeGate?.resolve()
    await flush()
    orchestrator.clearPending(new Error('synthetic_test_finished'))
    await flush()
    await store.destroy()
  }
  return { client, comms, store, gate, blocked, log, decode, transport, orchestrator, query, cleanup, frameIn, nodeIn }
}

describe('reviewed Zapo inbound liveness patch', () => {
  test.each(['', 'esm'])('preflights and is idempotent in the %s distribution without writing SDK files', format => {
    for (const [name, transform] of [
      ['transport/WaComms.js', patch.patchWaComms],
      ['transport/node/WaNodeTransport.js', patch.patchWaNodeTransport],
      ['client/WaClientFactory.js', patch.patchWaClientFactory],
    ] as const) {
      const original = readFileSync(join(sdkRoot, 'dist', format, name), 'utf8')
      const transformed = transform(original)
      expect(transformed).toContain(patch.marker)
      expect(transform(transformed)).toBe(transformed)
      if (format) {
        const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: transformed, encoding: 'utf8' })
        expect(syntax.status).toBe(0)
      } else {
        expect(() => new Function('require', 'module', 'exports', transformed)).not.toThrow()
      }
      expect(readFileSync(join(sdkRoot, 'dist', format, name), 'utf8')).toBe(original)
    }
  })

  test('requires the reviewed generation patch and rejects missing anchors/partial markers', () => {
    const comms = readFileSync(commsFile, 'utf8')
    expect(() => patch.patchWaComms(comms.replace(patch.marker, '').replace('// VIPER_ZAPO_TRANSPORT_GENERATION_V1', '')))
      .toThrow('zapo_inbound_liveness_requires_generation_patch')
    expect(() => patch.patchWaNodeTransport('not the audited SDK')).toThrow()
    expect(() => patch.patchWaClientFactory('not the audited SDK')).toThrow('zapo_inbound_liveness_patch_source_mismatch')
    expect(() => patch.patchWaComms(patch.marker)).toThrow('zapo_inbound_liveness_patch_incomplete')
  })

  test.each(['', 'esm'])('upgrades only the audited intermediate V1 in the %s distribution', format => {
    for (const [name, transform] of [
      ['transport/WaComms.js', patch.patchWaComms],
      ['transport/node/WaNodeTransport.js', patch.patchWaNodeTransport],
      ['client/WaClientFactory.js', patch.patchWaClientFactory],
    ] as const) {
      const current = transform(readFileSync(join(sdkRoot, 'dist', format, name), 'utf8'))
      // The exact two intermediate forms, not an arbitrary marker-only file.
      const legacy = current.replace(patch.marker, patch.legacyMarker)
        .replace(/void Promise\.resolve\(\)\.then\(\(\) => failed\(new ((?:\w+\.)?BoundedTaskQueueFullError)\(\)\)\);/, 'failed(new $1());')
        .replace("if (comms && typeof this.viperResolvePendingIq === 'function')", 'if (comms)')
        .replace(/    nodeTransport\.viperResolvePendingIq = \(node\) => \{[\s\S]*?\n    \};/,
          "    nodeTransport.viperResolvePendingIq = (node) => node.tag === 'iq'\n        && (node.attrs.type === 'result' || node.attrs.type === 'error')\n        && nodeOrchestrator.tryResolvePending(node);")
      const upgraded = transform(legacy)
      expect(upgraded).toBe(current)
      expect(transform(upgraded)).toBe(upgraded)
    }
  })

  test.each(['result', 'error'])('a correlated IQ %s bypasses eight real status decrypts and emits observers once', async type => {
    const h = harness()
    const pending = h.query()
    let answer: any
    void pending.then((node: any) => { answer = node })
    try {
      await flush()
      for (let index = 0; index < 8; index++) h.comms.scheduleDecodedFrame(status(index))
      await flush()
      expect(h.blocked).toHaveBeenCalledTimes(8)
      const frame = iq('synthetic-ping', type)
      h.comms.scheduleDecodedFrame(frame)
      await flush()
      expect(answer?.attrs.type).toBe(type)
      expect(h.comms.frameHandlerQueue.inFlight()).toBe(8)
      expect(h.frameIn.mock.calls.filter(([value]) => value === frame)).toHaveLength(1)
      expect(h.nodeIn.mock.calls.filter(([node]) => node.attrs.id === 'synthetic-ping')).toHaveLength(1)
      expect(h.decode).toHaveBeenCalledTimes(9)
    } finally { await h.cleanup() }
    await pending
  })

  test('compressed IQs use bounded inflation and still bypass the busy business pool', async () => {
    const h = harness(), pending = h.query()
    try {
      for (let index = 0; index < 8; index++) h.comms.scheduleDecodedFrame(status(index))
      await flush()
      expect(h.blocked).toHaveBeenCalledTimes(8)
      const plain = iq('synthetic-ping'), compressed = deflateSync(plain.subarray(1))
      const frame = Uint8Array.from([0x02, ...compressed])
      h.comms.scheduleDecodedFrame(frame)
      // Inflation runs in libuv's shared worker pool. Ten event-loop turns are
      // not an I/O completion barrier, especially while that pool is busy.
      // Keep the query's original 5s deadline and require its real resolution
      // while all eight business decrypts are still held by the test gate.
      await expect(pending).resolves.toMatchObject({ tag: 'iq', attrs: { type: 'result' } })
      expect(h.orchestrator.hasPending()).toBe(false)
      expect(h.comms.frameHandlerQueue.inFlight()).toBe(8)
    } finally { await h.cleanup() }
  })

  test('without priority resolution a compressed IQ stays behind the blocked business pool', async () => {
    const h = harness(), pending = h.query(), classified = deferred()
    const priority = h.comms.viperPriorityFrameHandler
    // Leave the actual bounded inflater/decoder intact. Only disable the
    // correlated-response capability to prove the saturated pool is a real
    // control: this response cannot resolve until business work is released.
    h.transport.viperResolvePendingIq = () => false
    let answered = false
    void pending.then(() => { answered = true }, () => undefined)
    try {
      for (let index = 0; index < 8; index++) h.comms.scheduleDecodedFrame(status(index))
      await flush()
      expect(h.blocked).toHaveBeenCalledTimes(8)
      const plain = iq('synthetic-ping'), compressed = deflateSync(plain.subarray(1))
      const frame = Uint8Array.from([0x02, ...compressed])
      h.comms.viperPriorityFrameHandler = async (...args: any[]) => {
        try { return await priority(...args) } finally { if (args[0] === frame) classified.resolve() }
      }
      h.comms.scheduleDecodedFrame(frame)
      await classified.promise
      await flush()
      expect(answered).toBe(false)
      expect(h.orchestrator.hasPending()).toBe(true)
      expect(h.comms.frameHandlerQueue.inFlight()).toBe(8)
      expect(h.comms.frameHandlerQueue.pending()).toBe(1)
      h.gate.resolve()
      await expect(pending).resolves.toMatchObject({ tag: 'iq', attrs: { type: 'result' } })
    } finally { await h.cleanup() }
  })

  test('unmatched IQs and inbound IQ get/set remain queued business work', async () => {
    const h = harness(), pending = h.query()
    try {
      for (let index = 0; index < 8; index++) h.comms.scheduleDecodedFrame(status(index))
      await flush()
      const handle = jest.spyOn(h.client.deps.incomingNode, 'handleIncomingNode')
      h.comms.scheduleDecodedFrame(iq('unknown-query', 'result'))
      h.comms.scheduleDecodedFrame(iq('synthetic-ping', 'get'))
      h.comms.scheduleDecodedFrame(iq('synthetic-ping', 'set'))
      await flush()
      expect(handle).not.toHaveBeenCalled()
      expect(h.orchestrator.hasPending()).toBe(true)
      expect(h.comms.frameHandlerQueue.pending()).toBe(3)
      h.comms.scheduleDecodedFrame(iq('synthetic-ping'))
      await flush()
      await pending
    } finally { await h.cleanup() }
  })

  test('cache-full fallback never stops probing correlated IQs', async () => {
    const h = harness(), pending = h.query()
    try {
      for (let index = 0; index < 8; index++) h.comms.scheduleDecodedFrame(status(index))
      await flush()
      h.transport.viperDecodedBytes = 8 * 1024 * 1024
      h.comms.scheduleDecodedFrame(status(20))
      h.comms.scheduleDecodedFrame(iq('synthetic-ping'))
      await flush()
      await pending
      expect(h.orchestrator.hasPending()).toBe(false)
      expect(h.comms.closeSocketAndResume).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })

  test('an old decode cannot resolve a reused IQ id in a replacement generation', async () => {
    const decodeGate = deferred(), h = harness({ decodeGate }), old = h.query('same-id')
    try {
      await flush()
      h.comms.scheduleDecodedFrame(iq('same-id'))
      await flush()
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(1)
      h.orchestrator.clearPending(new Error('old_generation_ended'))
      h.comms.resetConnectionState({ started: true, connected: false, handlingRequests: true, preventRetry: false, resumeInFlight: false })
      h.comms.noiseSession = { encryptFrame: async (frame: Uint8Array) => frame, onSocketClosed() {} }
      const replacement = h.query('same-id')
      await flush()
      decodeGate.resolve()
      await flush()
      expect(h.orchestrator.hasPending()).toBe(true)
      expect(h.nodeIn).not.toHaveBeenCalled()
      h.comms.scheduleDecodedFrame(iq('same-id'))
      await flush()
      await replacement
      await expect(old).rejects.toThrow('old_generation_ended')
    } finally { await h.cleanup() }
  })

  test('close settles pending classifiers and clears cache without resetting active counters', async () => {
    const decodeGate = deferred(), h = harness({ decodeGate })
    try {
      for (let index = 0; index < 30; index++) h.comms.scheduleDecodedFrame(status(index))
      await flush()
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(1)
      expect(h.comms.viperDecodeQueue.pending()).toBe(29)
      h.comms.resetConnectionState({ started: false, connected: false, handlingRequests: false, preventRetry: true, resumeInFlight: false })
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(1)
      expect(h.comms.viperDecodeQueue.pending()).toBe(0)
      expect(h.transport.viperDecodedBytes).toBe(0)
      decodeGate.resolve()
      await flush()
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(0)
      expect(h.blocked).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })

  test('classification plus business share 4096 waiting credits and one extra active decoder', async () => {
    const decodeGate = deferred(), h = harness({ decodeGate })
    try {
      for (let index = 0; index < 4200; index++) h.comms.scheduleDecodedFrame(status(index))
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(1)
      expect(h.comms.frameHandlerQueue.pending() + h.comms.viperDecodeQueue.pending()).toBeLessThanOrEqual(4096)
      await flush()
      expect(h.comms.closeSocketAndResume).toHaveBeenCalledTimes(1)
      h.comms.resetConnectionState({ started: false, connected: false, handlingRequests: false, preventRetry: true, resumeInFlight: false })
      decodeGate.resolve()
      await flush()
      expect(h.comms.viperDecodeQueue.pending()).toBe(0)
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(0)
    } finally { await h.cleanup() }
  })

  test('a malformed frame is decoded once and reports the original decode error on the normal pipeline', async () => {
    const h = harness(), decodeError = jest.fn()
    h.transport.on('decode_error', decodeError)
    try {
      h.comms.scheduleDecodedFrame(Uint8Array.of(0, 255))
      await flush()
      expect(h.decode).toHaveBeenCalledTimes(1)
      expect(decodeError).toHaveBeenCalledTimes(1)
      expect(h.frameIn).toHaveBeenCalledTimes(1)
    } finally { await h.cleanup() }
  })

  test('custom frame inflation retains the original extension path', async () => {
    const h = harness(), inflater = jest.fn(async (frame: Uint8Array) => frame)
    try {
      h.comms.inflateFrame = inflater
      h.comms.scheduleDecodedFrame(iq('unmatched'))
      await flush()
      expect(inflater).toHaveBeenCalledTimes(1)
      expect(h.decode).toHaveBeenCalledTimes(1)
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(0)
    } finally { await h.cleanup() }
  })

  test('large input frames bypass optional classification without being rejected or decoded twice', async () => {
    const h = harness()
    try {
      const frame = binary.encodeBinaryNodeStanza({ tag: 'iq', attrs: { id: 'large-input', type: 'result' }, content: new Uint8Array(256 * 1024 + 1) })
      h.comms.scheduleDecodedFrame(frame)
      await flush()
      expect(h.decode).toHaveBeenCalledTimes(1)
      expect(h.nodeIn).toHaveBeenCalledTimes(1)
      expect(h.nodeIn.mock.calls[0][0].attrs.id).toBe('large-input')
      expect(h.comms.closeSocketAndResume).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })

  test('inflation exceeding the fast-path output budget falls back to the original SDK decoder', async () => {
    const h = harness()
    try {
      const plain = binary.encodeBinaryNodeStanza({ tag: 'iq', attrs: { id: 'large-output', type: 'result' }, content: new Uint8Array(2 * 1024 * 1024 + 1) })
      const compressed = deflateSync(plain.subarray(1))
      const frame = Uint8Array.from([0x02, ...compressed])
      expect(frame.byteLength).toBeLessThan(256 * 1024)
      h.comms.scheduleDecodedFrame(frame)
      for (let pass = 0; pass < 400 && h.nodeIn.mock.calls.length === 0; pass++) await new Promise(done => setTimeout(done, 5))
      expect(h.decode).toHaveBeenCalledTimes(1)
      expect(h.nodeIn).toHaveBeenCalledTimes(1)
      expect(h.nodeIn.mock.calls[0][0].attrs.id).toBe('large-output')
      expect(h.transport.viperDecodedBytes).toBe(0)
      expect(h.comms.closeSocketAndResume).not.toHaveBeenCalled()
    } finally { await h.cleanup() }
  })

  test('an observer exception cannot replay or lose a priority response already consumed', async () => {
    const h = harness(), pending = h.query()
    h.transport.on('node_in', () => { throw new Error('synthetic_observer_failure') })
    try {
      await flush()
      h.comms.scheduleDecodedFrame(iq('synthetic-ping'))
      await flush()
      await expect(pending).resolves.toMatchObject({ tag: 'iq', attrs: { id: 'synthetic-ping' } })
      expect(h.frameIn).toHaveBeenCalledTimes(1)
      expect(h.nodeIn).toHaveBeenCalledTimes(1)
      expect(h.decode).toHaveBeenCalledTimes(1)
      expect(h.log.warn).toHaveBeenCalledWith('pending IQ observer failed', { message: 'synthetic_observer_failure' })
      expect(h.comms.frameHandlerQueue.inFlight()).toBe(0)
    } finally { await h.cleanup() }
  })

  test('a standalone transport without a pending-query resolver keeps immediate handler entry', async () => {
    const h = harness(), gate = deferred()
    try {
      h.transport.bindComms(null)
      h.transport.viperResolvePendingIq = null
      h.transport.bindComms(h.comms)
      expect(h.comms.viperPriorityFrameHandler).toBeNull()
      let entered = 0
      h.comms.stanzaHandler = async () => { entered++; await gate.promise }
      h.comms.scheduleDecodedFrame(Uint8Array.of(1))
      expect(entered).toBe(1)
      expect(h.comms.viperDecodeQueue.inFlight()).toBe(0)
    } finally { gate.resolve(); await h.cleanup() }
  })

  test('one 10,000-frame burst cannot request a resume for every newly captured generation', async () => {
    const h = harness(), gate = deferred()
    try {
      h.transport.bindComms(null)
      h.transport.viperResolvePendingIq = null
      h.transport.bindComms(h.comms)
      h.comms.stanzaHandler = async () => { await gate.promise }
      h.comms.closeSocketAndResume.mockImplementation(async () => {
        h.comms.connectionGeneration++
        h.comms.noiseSession = { encryptFrame: async (frame: Uint8Array) => frame, onSocketClosed() {} }
      })
      for (let index = 0; index < 10_000; index++) h.comms.scheduleDecodedFrame(Uint8Array.of(1))
      await flush()
      expect(h.comms.closeSocketAndResume).toHaveBeenCalledTimes(1)
    } finally { gate.resolve(); await h.cleanup() }
  })

  test('an installed stanza filter keeps its chance to drop IQ before pending-query resolution', async () => {
    const h = harness(), pending = h.query()
    const filter = jest.fn((node: any) => node.tag === 'iq')
    h.client.deps.incomingNode.registerIncomingStanzaFilter(filter)
    let resolved = false
    void pending.then(() => { resolved = true }, () => undefined)
    try {
      await flush()
      h.comms.scheduleDecodedFrame(iq('synthetic-ping'))
      await flush()
      expect(filter).toHaveBeenCalledTimes(1)
      expect(resolved).toBe(false)
      expect(h.orchestrator.hasPending()).toBe(true)
      expect(h.decode).toHaveBeenCalledTimes(1)
      expect(h.nodeIn).toHaveBeenCalledTimes(1)
    } finally { await h.cleanup() }
  })

  test('an unknown filter registry shape fails closed for the optional fast-path capability', async () => {
    const h = harness(), pending = h.query()
    try {
      await flush()
      h.client.deps.incomingNode.stanzaFilters = undefined
      expect(h.transport.viperResolvePendingIq({ tag: 'iq', attrs: { id: 'synthetic-ping', type: 'result' } })).toBe(false)
      expect(h.orchestrator.hasPending()).toBe(true)
    } finally { await h.cleanup() }
    await expect(pending).rejects.toThrow('synthetic_test_finished')
  })
})
