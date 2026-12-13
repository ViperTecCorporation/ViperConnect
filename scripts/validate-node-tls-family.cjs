// Isolated loopback-only runtime comparison. Never opens WhatsApp or loads .env.
// Supply a synthetic localhost CA/cert via NODE_TLS_LAB_CERT_DIR; TLS verification
// stays enabled. Mount this script, the compiled agent, ws and agent-base only.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')
const { Worker, isMainThread, parentPort } = require('node:worker_threads')
const { Agent } = require('agent-base')
const { WebSocket, WebSocketServer } = require('ws')
const { ZapoDualProtocolFamilyAgent } = require(process.env.ZAPO_FAMILY_AGENT_MODULE || '../dist/src/services/zapo/zapo_ip_family.js')

const fixtureDir = process.env.NODE_TLS_LAB_CERT_DIR
assert(fixtureDir, 'NODE_TLS_LAB_CERT_DIR is required; use synthetic fixtures only')
const cert = fs.readFileSync(path.join(fixtureDir, 'cert.pem'))
const key = fs.readFileSync(path.join(fixtureDir, 'key.pem'))
const hostname = 'tls-family.test'
const busyMs = Number(process.env.NODE_TLS_LAB_BUSY_MS || 20)
const iterations = Number(process.env.NODE_TLS_LAB_ITERATIONS || 60)
assert(Number.isInteger(iterations) && iterations >= 1 && iterations <= 1000)
assert(Number.isFinite(busyMs) && busyMs >= 0 && busyMs <= 100)
const spin = () => { const until = performance.now() + busyMs; while (performance.now() < until) { /* deterministic event-loop load */ } }
const lookup = (_name, options, callback) => options.all
  ? callback(null, [{ address: '127.0.0.1', family: 4 }])
  : callback(null, '127.0.0.1', 4)

// Positive control for nodejs/node#68144. Not the ViperConnect direct path.
class ConnectedTunnelControl extends Agent {
  constructor() { super({ keepAlive: true }) }
  async connect(_request, options) {
    const raw = net.connect({ host: '127.0.0.1', port: options.port })
    await new Promise((resolve, reject) => { raw.once('connect', resolve); raw.once('error', reject) })
    const socket = tls.connect({ socket: raw, servername: hostname, ca: cert })
    spin()
    return socket
  }
}

async function request(port, agent) {
  return new Promise(resolve => {
    const req = https.get({ hostname, port, agent, ca: cert, lookup, timeout: 3000 }, res => {
      res.resume()
      res.once('end', () => resolve({ ok: res.statusCode === 200, reused: req.reusedSocket }))
      res.once('error', err => resolve({ ok: false, code: err.code || 'RESPONSE_ERROR' }))
    })
    req.once('error', err => resolve({ ok: false, code: err.code || 'REQUEST_ERROR' }))
    req.once('timeout', () => req.destroy(new Error('LAB_TIMEOUT')))
    spin()
  })
}

async function websocket(port, agent) {
  return new Promise(resolve => {
    const socket = new WebSocket(`wss://${hostname}:${port}`, { agent, ca: cert, lookup, handshakeTimeout: 3000 })
    const timer = setTimeout(() => { socket.terminate(); resolve({ ok: false, code: 'LAB_TIMEOUT' }) }, 3500)
    const finish = result => { clearTimeout(timer); resolve(result) }
    socket.once('open', () => socket.send('synthetic'))
    socket.once('message', data => { socket.close(); finish({ ok: data.toString() === 'synthetic' }) })
    socket.once('error', err => finish({ ok: false, code: err.code || 'WS_ERROR' }))
    spin()
  })
}

async function main() {
  const worker = new Worker(__filename)
  try {
    const port = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
    const results = []
    for (const mode of ['native', 'family', 'tunnel-control']) {
      const agent = mode === 'native' ? new https.Agent({ keepAlive: true })
        : mode === 'family' ? new ZapoDualProtocolFamilyAgent('ipv4first', undefined, lookup)
          : new ConnectedTunnelControl()
      try {
        for (const protocol of ['https', 'wss']) {
          const rows = []
          for (let i = 0; i < iterations; i++) rows.push(await (protocol === 'https' ? request : websocket)(port, agent))
          results.push({ mode, protocol, total: rows.length, passed: rows.filter(r => r.ok).length,
            reused: rows.filter(r => r.reused).length,
            errors: rows.filter(r => !r.ok).reduce((out, r) => { out[r.code || 'BAD_RESPONSE'] = (out[r.code || 'BAD_RESPONSE'] || 0) + 1; return out }, {}) })
        }
      } finally { agent.destroy() }
    }
    console.log(JSON.stringify({ node: process.version, openssl: process.versions.openssl, busyMs, results }))
    // The control is deliberately allowed to fail. Failure on our real path is not.
    assert(results.filter(r => r.mode !== 'tunnel-control').every(r => r.passed === r.total), 'real runtime path failed')
  } finally { await worker.terminate() }
}

if (isMainThread) main().catch(error => { console.error(error.code || error.message); process.exitCode = 1 })
else {
  const server = https.createServer({ key, cert }, (_req, res) => res.end('ok'))
  const sockets = new WebSocketServer({ server })
  sockets.on('connection', socket => socket.on('message', data => socket.send(data)))
  server.on('tlsClientError', () => { /* expected failures in the positive control */ })
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port))
}
