// Synthetic-only, run inside an isolated disposable VoIP container. Never run
// against the shared DEV/production database: this intentionally creates tenants.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const dgram = require('node:dgram')
const WebSocket = require('ws')
const base = 'http://127.0.0.1:3097'
const headers = { Authorization: `Bearer ${process.env.VOIP_SERVICE_TOKEN}`, 'Content-Type': 'application/json' }
const hash = value => crypto.createHash('md5').update(value).digest('hex')
const header = (packet, name) => packet.match(new RegExp(`^${name}: (.*)$`, 'im'))?.[1].trim() || ''

async function request(path, method = 'GET', body) {
  const response = await fetch(`${base}/v1/console/${path}`, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000) })
  return { status: response.status, body: await response.json() }
}

async function register(identity, type, wrong = false) {
  const udp = type === 'udp' ? dgram.createSocket('udp4') : undefined
  const ws = type === 'ws' ? new WebSocket('ws://127.0.0.1:3097/sip/ws') : undefined
  try {
    if (ws) await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
    else await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve))
    const exchange = packet => new Promise((resolve, reject) => {
      const transport = ws || udp
      const timeout = setTimeout(() => { transport.removeListener('message', receive); reject(new Error('synthetic_register_timeout')) }, 3000)
      const receive = value => { clearTimeout(timeout); resolve(value.toString()) }
      transport.once('message', receive)
      if (ws) ws.send(packet)
      else udp.send(packet, 5060, '127.0.0.1')
    })
    const uri = 'sip:tenant-smoke.test'
    const port = udp?.address().port || 5090
    const packet = (cseq, authorization) => [
      `REGISTER ${uri} SIP/2.0`, `Via: SIP/2.0/${type === 'ws' ? 'WS' : 'UDP'} 127.0.0.1:${port};branch=z9hG4bK-${identity.extensionId}-${cseq};rport`,
      `From: <sip:${identity.username}@tenant-smoke.test>;tag=synthetic`, `To: <sip:${identity.username}@tenant-smoke.test>`,
      `Call-ID: synthetic-${type}-${identity.extensionId}-${wrong}`, `CSeq: ${cseq} REGISTER`,
      `Contact: <sip:${identity.username}@127.0.0.1:${port};transport=${type}>`, 'Expires: 60',
      ...(authorization ? [`Authorization: ${authorization}`] : []), 'Content-Length: 0', '', '',
    ].join('\r\n')
    const challenge = await exchange(packet(1))
    assert.match(challenge, /^SIP\/2.0 401/)
    const auth = Object.fromEntries([...header(challenge, 'WWW-Authenticate').matchAll(/(\w+)="([^"]*)"/g)].map(match => [match[1], match[2]]))
    const password = wrong ? 'wrong-company-password' : identity.password
    const response = hash(`${hash(`${identity.username}:${auth.realm}:${password}`)}:${auth.nonce}:00000001:synthetic:auth:${hash(`REGISTER:${uri}`)}`)
    const result = await exchange(packet(2, `Digest username="${identity.username}", realm="${auth.realm}", nonce="${auth.nonce}", uri="${uri}", qop=auth, nc=00000001, cnonce="synthetic", response="${response}"`))
    assert.match(result, wrong ? /^SIP\/2.0 401/ : /^SIP\/2.0 200/)
  } finally {
    if (udp) udp.close()
    if (ws) { const closed = new Promise(resolve => ws.once('close', resolve)); ws.close(); await closed }
  }
}

async function main() {
  assert.equal(process.env.VOIP_TENANT_SYNTHETIC_ONLY, '1', 'requires explicit isolated synthetic opt-in')
  const bootstrap = await request('bootstrap')
  assert.equal(bootstrap.status, 200)
  assert.equal(bootstrap.body.config.extensions.length, 0)
  assert.equal(bootstrap.body.config.sessions.length, 0)
  assert.deepEqual(bootstrap.body.config.companies.map(company => company.id), ['empresa-padrao'])
  const credentials = []
  for (const company of ['synthetic-a', 'synthetic-b']) {
    assert.equal((await request(`companies/${company}`, 'PUT', { label: company })).status, 200)
    for (const number of ['1001', '1002']) {
      const id = `${company}-${number}`
      assert.equal((await request(`extensions/${id}`, 'PUT', { companyId: company, displayName: id, dialNumber: number, password: `${company}-password`, enabled: true })).status, 200)
      credentials.push((await request(`extensions/${id}/credentials`)).body)
    }
    const duplicate = await request(`extensions/${company}-duplicate`, 'PUT', { companyId: company, displayName: 'Duplicate', dialNumber: '1001', password: 'synthetic' })
    assert.equal(duplicate.status, 400)
    assert.equal(duplicate.body.error, 'extension_dial_number_already_exists')
  }
  assert.equal(new Set(credentials.map(item => item.username)).size, 4)
  for (const identity of credentials) {
    for (const type of ['udp', 'ws']) { await register(identity, type, true); await register(identity, type) }
    const target = credentials.find(item => item.companyId === identity.companyId && item.dialNumber === '1002')
    if (target.extensionId === identity.extensionId) continue
    const route = await request('router/resolve-outbound', 'POST', { extensionId: identity.extensionId, target: '1002' })
    assert.equal(route.status, 200)
    assert.equal(route.body.target.id, target.extensionId)
  }
  console.log(JSON.stringify({ cleanBootstrap: true, companies: 2, repeatedNumbers: ['1001', '1002'], uniqueSipIdentities: 4, digestRegistrations: { udp: 4, websocket: 4, wrongPasswordsRejected: 8 }, routing: 'company-scoped', duplicateInSameCompany: 'rejected' }))
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
