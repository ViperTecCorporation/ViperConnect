// Isolated Linux/SQLite smoke. Run only against an empty disposable container.
const assert = require('node:assert/strict')
const base = 'http://127.0.0.1:3097/v1/console'
const headers = { Authorization: `Bearer ${process.env.VOIP_SERVICE_TOKEN}`, 'Content-Type': 'application/json' }
async function request(path, method = 'GET', body) {
  const response = await fetch(`${base}/${path}`, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000) })
  const value = await response.json()
  assert.equal(response.status, 200, `${path}: ${response.status} ${value.error || ''}`)
  return value
}
async function main() {
  assert.equal(process.env.VOIP_GROUP_SYNTHETIC_ONLY, '1')
  const clean = await request('bootstrap')
  assert.equal(clean.config.extensions.length, 0)
  assert.equal(clean.config.sessions.length, 0)
  assert.deepEqual(clean.config.companies.map(item => item.id), ['empresa-padrao'])
  await request('companies/synthetic-a', 'PUT', { label: 'Synthetic A' })
  await request('companies/synthetic-b', 'PUT', { label: 'Synthetic B' })
  for (const [id, number, companyId] of [['synthetic-1001', '1001', 'synthetic-a'], ['synthetic-1002', '1002', 'synthetic-a'], ['synthetic-b-1001', '1001', 'synthetic-b']]) {
    await request(`extensions/${id}`, 'PUT', { companyId, displayName: id, dialNumber: number, password: 'synthetic-only', enabled: true })
  }
  const group = { label: 'Synthetic sales', companyId: 'synthetic-a', extensionIds: ['synthetic-1001', 'synthetic-1002'],
    extensionPermissions: { 'synthetic-1001': { inbound: false, outbound: true } } }
  await request('extensionGroups/synthetic-sales', 'PUT', group)
  await request('accounts/synthetic-line', 'PUT', { companyId: 'synthetic-a', label: 'Synthetic line', phoneNumber: '1415555000001', maxConcurrentCalls: 2 })
  await request('lineGroups/synthetic-lines', 'PUT', { label: 'Synthetic lines', companyId: 'synthetic-a', inboundSessionIds: ['synthetic-line'], outboundPrioritySessionIds: ['synthetic-line'], targetExtensionGroupIds: ['synthetic-sales'] })
  const incoming = await request('router/resolve-inbound', 'POST', { sessionId: 'synthetic-line', callId: 'synthetic-inbound' })
  assert.equal(incoming.ok, true)
  assert.deepEqual(incoming.extensions.map(item => item.id), ['synthetic-1002'])
  const outgoing = await request('router/resolve-outbound', 'POST', { extensionId: 'synthetic-1001', target: '+14155552671' })
  assert.equal(outgoing.reason, 'zapo_line_unavailable', 'the allowed route exists but this isolated smoke has no WhatsApp bridge')
  assert.deepEqual(outgoing.extensionGroups.map(item => item.id), ['synthetic-sales'])
  await request('extensions/synthetic-1001', 'PUT', { extensionGroupPermissions: { 'synthetic-sales': { outbound: false } } })
  const denied = await request('router/resolve-outbound', 'POST', { extensionId: 'synthetic-1001', target: '+14155552671' })
  assert.equal(denied.reason, 'no_outbound_session_allowed')
  await request('extensionGroups/synthetic-support', 'PUT', { label: 'Support', companyId: 'synthetic-a', extensionIds: ['synthetic-1002'] })
  for (const [source, target] of [['synthetic-1001', '1002'], ['synthetic-1002', '1001']]) {
    const internal = await request('router/resolve-outbound', 'POST', { extensionId: source, target })
    assert.equal(internal.kind, 'internal_extension')
    assert.equal(internal.target.companyId, 'synthetic-a')
  }
  const foreignIdentity = await request('extensions/synthetic-b-1001/credentials')
  const foreign = await request('router/resolve-outbound', 'POST', { extensionId: 'synthetic-1001', target: foreignIdentity.username })
  assert.equal(foreign.ok, false)
  const persisted = await request('extensions')
  assert.deepEqual(persisted.items.find(item => item.id === 'synthetic-1001').extensionGroupPermissions['synthetic-sales'], { inbound: false, outbound: false })
  console.log(JSON.stringify({ cleanBootstrap: true, sqlite: true, outboundOnlyNoAutomaticRinging: true, disabledEgressDenied: true, internalBothWays: true, companyIsolation: true, permissionsPersisted: true, liveWhatsAppCalls: false }))
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
