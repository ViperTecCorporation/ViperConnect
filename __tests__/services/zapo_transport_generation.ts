import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Execute the installed SDK's actual WaComms and bounded queue. No socket,
// account, credential, message content or WhatsApp connection is used.
const sdkRoot = dirname(require.resolve('zapo-js/package.json'))
const commsFile = join(sdkRoot, 'dist/transport/WaComms.js')
const sdkRequire = createRequire(commsFile)
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
function harness() {
  const module = { exports: {} as any }
  const source = readFileSync(commsFile, 'utf8')
  const load = (id: string) => id === './WaWebSocket'
    ? { WaWebSocket: class { setHandlers() {} } } : sdkRequire(id)
  new Function('require', 'module', 'exports', source)(load, module, module.exports)
  const log: any = Object.fromEntries(['trace', 'debug', 'info', 'warn', 'error'].map(name => [name, jest.fn()]))
  const comms: any = new module.exports.WaComms({ noise: {} }, log)
  const session: any = { encryptFrame: jest.fn(async (frame: Uint8Array) => frame), onSocketClosed: jest.fn() }
  comms.noiseSession = session
  comms.handlingRequests = true
  comms.socket.send = jest.fn(async () => undefined)
  return { comms, log, session }
}

describe('installed Zapo transport connection isolation', () => {
  test('does not start queued frames from the previous Noise session', async () => {
    const { comms } = harness(), gate = deferred(), handled: number[] = []
    comms.stanzaHandler = async (frame: Uint8Array) => { handled.push(frame[0]); await gate.promise }
    for (let i = 0; i < 24; i++) comms.scheduleDecodedFrame(Uint8Array.of(i))
    expect(handled).toHaveLength(8)
    comms.noiseSession = { encryptFrame: jest.fn() }
    comms.connectionGeneration++
    gate.resolve()
    await flush()
    expect(handled).toHaveLength(8)
    expect(comms.frameHandlerQueue.pending()).toBe(0)
  })

  test('an in-flight old receipt cannot write on the replacement connection', async () => {
    const { comms } = harness(), gate = deferred(), sent: string[] = []
    const replacement = { encryptFrame: jest.fn(async () => { sent.push('new-session'); return Uint8Array.of(1) }) }
    comms.stanzaHandler = async () => { await gate.promise; await comms.sendFrame(Uint8Array.of(1), true) }
    comms.scheduleDecodedFrame(Uint8Array.of(1))
    comms.noiseSession = replacement
    comms.connectionGeneration++
    gate.resolve()
    await flush()
    expect(sent).toEqual([])
    expect(comms.socket.send).not.toHaveBeenCalled()
    // Current caller / new message still works: no global suppression of writes.
    await comms.sendFrame(Uint8Array.of(2))
    expect(replacement.encryptFrame).toHaveBeenCalledTimes(1)
    expect(comms.socket.send).toHaveBeenCalledTimes(1)
  })

  test('does not route frames decoded by a replaced Noise session', async () => {
    const { comms, session } = harness(), gate = deferred()
    session.pushWireChunk = jest.fn(async () => { await gate.promise; return [Uint8Array.of(1)] })
    comms.routeDecodedFrames = jest.fn()
    const pending = comms.processSocketPayload(session, Uint8Array.of(1))
    comms.noiseSession = {}
    comms.connectionGeneration++
    gate.resolve()
    await pending
    expect(comms.routeDecodedFrames).not.toHaveBeenCalled()
  })

  test('checks the connection again after asynchronous inflation', async () => {
    const { comms } = harness(), gate = deferred()
    comms.inflateFrame = async (frame: Uint8Array) => { await gate.promise; return frame }
    comms.stanzaHandler = jest.fn(async () => undefined)
    comms.scheduleDecodedFrame(Uint8Array.of(1))
    comms.noiseSession = {}
    gate.resolve()
    await flush()
    expect(comms.stanzaHandler).not.toHaveBeenCalled()
  })

  test('does not poison detached keepalive/background work after the handler completes', async () => {
    const { comms } = harness(), gate = deferred()
    let background!: Promise<void>
    comms.stanzaHandler = async () => { background = gate.promise.then(() => comms.sendFrame(Uint8Array.of(2))) }
    comms.scheduleDecodedFrame(Uint8Array.of(1))
    await flush()
    comms.noiseSession = { encryptFrame: jest.fn(async (value: Uint8Array) => value) }
    comms.connectionGeneration++
    gate.resolve()
    await background
    expect(comms.socket.send).toHaveBeenCalledTimes(1)
  })

  test('a 10,000-frame overflow requests one resume, not one per rejected old frame', async () => {
    const { comms } = harness(), gate = deferred()
    let handled = 0
    comms.stanzaHandler = async () => { handled++; await gate.promise }
    comms.closeSocketAndResume = jest.fn(async () => {
      comms.connectionGeneration++
      comms.noiseSession = { encryptFrame: jest.fn() }
    })
    for (let i = 0; i < 10_000; i++) comms.scheduleDecodedFrame(Uint8Array.of(1))
    await flush()
    expect(comms.closeSocketAndResume).toHaveBeenCalledTimes(1)
    expect(comms.frameHandlerQueue.pending()).toBeLessThanOrEqual(4096)
    gate.resolve()
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handled).toBe(8)
    expect(comms.frameHandlerQueue.pending()).toBe(0)
    expect(comms.closeSocketAndResume).toHaveBeenCalledTimes(1)
  })

  test('natural socket close without an epoch change also fences old replies', async () => {
    const { comms, log } = harness(), gate = deferred()
    comms.stanzaHandler = async () => { await gate.promise; await comms.sendFrame(Uint8Array.of(1), true) }
    comms.scheduleDecodedFrame(Uint8Array.of(1))
    comms.noiseSession = null
    gate.resolve()
    await flush()
    expect(comms.socket.send).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  test('preserves current-frame errors and never retries a failed send', async () => {
    const { comms, log, session } = harness()
    session.encryptFrame.mockRejectedValue(new Error('synthetic_cipher_error'))
    comms.stanzaHandler = () => comms.sendFrame(Uint8Array.of(1))
    comms.scheduleDecodedFrame(Uint8Array.of(1))
    await flush()
    expect(log.error).toHaveBeenCalledWith('failed to handle incoming frame', { message: 'synthetic_cipher_error' })
    expect(session.encryptFrame).toHaveBeenCalledTimes(1)
    expect(comms.socket.send).not.toHaveBeenCalled()
  })

  test('1,000 current frames keep working and each receipt is sent once', async () => {
    const { comms } = harness()
    comms.closeSocketAndResume = jest.fn()
    comms.stanzaHandler = (frame: Uint8Array) => comms.sendFrame(frame, true)
    for (let i = 0; i < 1000; i++) comms.scheduleDecodedFrame(Uint8Array.of(i % 256))
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve))
    expect(comms.socket.send).toHaveBeenCalledTimes(1000)
    expect(comms.frameHandlerQueue.pending()).toBe(0)
    expect(comms.frameHandlerQueue.inFlight()).toBe(0)
    expect(comms.closeSocketAndResume).not.toHaveBeenCalled()
  })

  test('reset settles pending old work immediately without creating another queue or exceeding eight active handlers', async () => {
    const { comms } = harness(), gate = deferred(), queue = comms.frameHandlerQueue
    let handled = 0
    comms.stanzaHandler = async () => { handled++; await gate.promise }
    for (let i = 0; i < 100; i++) comms.scheduleDecodedFrame(Uint8Array.of(1))
    expect(queue.pending()).toBe(92)
    for (let generation = 0; generation < 5; generation++) {
      comms.resetConnectionState({ started: true, connected: false, handlingRequests: true, preventRetry: false, resumeInFlight: false })
      expect(queue.pending()).toBe(0)
      expect(queue.inFlight()).toBe(8)
      expect(comms.frameHandlerQueue).toBe(queue)
      comms.noiseSession = { encryptFrame: jest.fn(), onSocketClosed: jest.fn() }
      for (let i = 0; i < 100; i++) comms.scheduleDecodedFrame(Uint8Array.of(1))
    }
    gate.resolve()
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handled).toBe(108) // eight old in flight + the last generation's 100
    expect(queue.pending()).toBe(0)
    expect(queue.inFlight()).toBe(0)
  })

  test('only old inbound replies are fenced; keepalive, queries and new messages remain usable even while the old handler is active', async () => {
    const { comms, log } = harness(), gate = deferred()
    const { WaNodeTransport } = sdkRequire('./node/WaNodeTransport')
    const transport = new WaNodeTransport(log)
    transport.bindComms(comms)
    const results: string[] = []
    comms.stanzaHandler = async () => {
      await gate.promise
      for (const [tag, type] of [['ack', 'message'], ['receipt', 'delivery'], ['iq', 'result'], ['iq', 'error'], ['iq', 'get'], ['iq', 'set'], ['message', 'text']]) {
        try { await transport.sendNode({ tag, attrs: { type, id: 'synthetic' } }); results.push('sent') }
        catch (error) { results.push((error as any).code) }
      }
    }
    comms.scheduleDecodedFrame(Uint8Array.of(1))
    comms.noiseSession = { encryptFrame: jest.fn(async (frame: Uint8Array) => frame) }
    comms.connectionGeneration++
    gate.resolve()
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve))
    expect(results).toEqual([...Array(4).fill('VIPER_STALE_TRANSPORT_FRAME'), 'sent', 'sent', 'sent'])
    expect(comms.socket.send).toHaveBeenCalledTimes(3)
  })

  test('patch is idempotent, validates both formats, and rejects changed/partial sources', () => {
    const { patchWaComms, patchWaNodeTransport, marker } = require('../../scripts/patch-zapo-transport.cjs')
    for (const format of ['', 'esm']) {
      const source = readFileSync(join(sdkRoot, 'dist', format, 'transport/WaComms.js'), 'utf8')
      expect(source).toContain(marker)
      expect(patchWaComms(source)).toBe(source)
      expect(() => patchWaComms(source.replace('origin.active = false', 'unreviewed = false'))).toThrow('incomplete')
      const node = readFileSync(join(sdkRoot, 'dist', format, 'transport/node/WaNodeTransport.js'), 'utf8')
      expect(patchWaNodeTransport(node)).toBe(node)
      expect(() => patchWaNodeTransport(node.replace('comms.sendFrame(frame, viperInboundReply)', 'other()'))).toThrow('incomplete')
    }
    expect(() => patchWaComms('different source')).toThrow('source_mismatch')
    expect(() => patchWaNodeTransport('different source')).toThrow('source_mismatch')
    const install = spawnSync(process.execPath, ['scripts/patch-zapo-transport.cjs'], { encoding: 'utf8' })
    expect(install.status).toBe(0)
  })

  test.each(['cjs', 'esm'])('actual Node %s runtime fences old replies without opening sockets', format => {
    const file = join(sdkRoot, 'dist', format === 'esm' ? 'esm' : '', 'transport/WaComms.js')
    const load = format === 'esm'
      ? `const { WaComms } = await import(${JSON.stringify(pathToFileURL(file).href)});
         const { WaNodeTransport } = await import(${JSON.stringify(pathToFileURL(join(dirname(file), 'node/WaNodeTransport.js')).href)});`
      : `const { WaComms } = require(${JSON.stringify(file)});
         const { WaNodeTransport } = require(${JSON.stringify(join(dirname(file), 'node/WaNodeTransport.js'))});`
    const result = spawnSync(process.execPath, [...(format === 'esm' ? ['--input-type=module'] : []), '-e', `
      ${load}
      const log = Object.fromEntries(['trace','debug','info','warn','error'].map(k=>[k,()=>{}]));
      const comms = new WaComms({noise:{},rawWebSocketConstructor:class {}},log);
      const transport = new WaNodeTransport(log); transport.bindComms(comms);
      comms.noiseSession = {encryptFrame:async f=>f}; comms.handlingRequests=true;
      let release, writes=0; const gate=new Promise(r=>release=r);
      comms.socket.send=async()=>{writes++};
      comms.stanzaHandler=async()=>{await gate;await transport.sendNode({tag:'ack',attrs:{id:'synthetic'}})};
      comms.scheduleDecodedFrame(Uint8Array.of(1));
      comms.noiseSession = {encryptFrame:async f=>f}; comms.connectionGeneration++;
      release();
      setImmediate(async()=>{await transport.sendNode({tag:'iq',attrs:{type:'get',id:'synthetic'}});
        if(writes!==1) throw new Error('old reply crossed connection');
        console.log(JSON.stringify({writes,noNetwork:true}));});
    `], { encoding: 'utf8', timeout: 15000 })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ writes: 1, noNetwork: true })
  })
})
