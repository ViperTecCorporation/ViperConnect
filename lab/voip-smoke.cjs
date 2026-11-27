// Read-only service checks plus an ephemeral TURN allocation. Never places a call.
const assert = require('node:assert/strict')

async function main() {
  const base = 'http://127.0.0.1:3097'
  assert.equal((await fetch(`${base}/health`)).status, 200)
  assert.equal((await fetch(`${base}/v1/zapo/bridges`)).status, 401)
  const headers = { Authorization: `Bearer ${process.env.VOIP_SERVICE_TOKEN}` }
  const bridgesResponse = await fetch(`${base}/v1/zapo/bridges`, { headers })
  assert.equal(bridgesResponse.status, 200)
  const { bridges } = await bridgesResponse.json()
  if (process.env.UNOAPI_STORAGE_SYNTHETIC_ONLY === 'true') {
    assert.equal(bridges.filter(b => b.connected).length, 0, 'Synthetic lab must not have real WhatsApp bridges')
  } else {
    assert.ok(bridges.some(b => b.connected && b.serverId === 'mobile_lab'), 'Nenhuma bridge do worker mobile_lab conectada')
  }
  // Authenticate the bridge transport without a hello/session or call command.
  const WebSocket = require('ws')
  await new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:3097/v1/bridge/zapo', { headers: { Authorization: 'Bearer ' + process.env.VOIP_BRIDGE_TOKEN }, handshakeTimeout: 5000 })
    const timeout = setTimeout(() => { ws.terminate(); reject(new Error('Bridge handshake timeout')) }, 6000)
    ws.on('open', () => ws.close(1000, 'synthetic_transport_only'))
    ws.on('close', code => { clearTimeout(timeout); code === 1000 ? resolve() : reject(new Error('Bridge transport closed: ' + code)) })
    ws.on('error', error => { clearTimeout(timeout); reject(error) })
  })
  console.log(JSON.stringify({ health: 'ok', anonymous: 'denied', bridges }, null, 2))
  const bootstrapResponse = await fetch(`${base}/v1/console/bootstrap`, { headers })
  assert.equal(bootstrapResponse.status, 200)
  const bootstrap = await bootstrapResponse.json()
  assert.ok(bootstrap.zapoLines?.some(l => l.automatic), 'Nenhuma linha automática provisionada')
  console.log(JSON.stringify({ automaticLines: bootstrap.zapoLines?.map(l => ({ session: l.session, online: l.online, automatic: !!l.automatic })), extensions: bootstrap.config?.extensions?.length }, null, 2))
  const { RTCPeerConnection } = require(require.resolve('@roamhq/wrtc', {
    paths: [process.cwd(), '/home/u/app', '/home/u/app/voip'],
  }))
  // The browser's host loopback address points at this container when used here.
  const turnUrl = process.env.VOIP_TURN_URL.replace(/^(turns?:)(127\.0\.0\.1|localhost)(?=[:?]|$)/, '$1coturn')
  const pc = new RTCPeerConnection({ iceTransportPolicy: 'relay', iceServers: [{ urls: turnUrl, username: process.env.VOIP_TURN_USERNAME, credential: process.env.VOIP_TURN_CREDENTIAL }] })
  let timeout
  try {
    const allocation = new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('TURN: nenhum candidato relay em 15 segundos')), 15000)
      pc.onicecandidate = ({ candidate }) => {
        if (candidate?.candidate.includes(' typ relay')) resolve('ok')
      }
    })
    pc.createDataChannel('lab-smoke')
    await pc.setLocalDescription(await pc.createOffer())
    await allocation
    console.log('TURN autenticado: candidato relay recebido; nenhuma chamada realizada.')
  } finally {
    clearTimeout(timeout)
    pc.close()
  }
}
main().then(() => process.exit(0)).catch(error => { console.error(error.message); process.exit(1) })
