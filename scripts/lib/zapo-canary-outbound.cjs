const assert = require('node:assert/strict')
const path = require('node:path')

// Explicit DEV-only, bounded outbound plan. No caller-supplied file or content.
function canaryOutboundPlan(environment, sdkVersion) {
  const recipient = environment.ZAPO_CANARY_SEND_TO || ''
  const document = environment.ZAPO_CANARY_SEND_DOCUMENT || ''
  assert(!document || document === 'I_AUTHORIZE_ONE_DEV_DOCUMENT', 'explicit document authorization required')
  assert(!document || recipient, 'document requires one explicit recipient')
  if (!recipient) return []
  assert.equal(environment.ZAPO_CANARY_ALLOW_SEND, 'I_AUTHORIZE_ONE_DEV_TEXT')
  assert(/^\d{8,15}$/.test(recipient), 'one numeric recipient required')
  assert(/^\d+\.\d+\.\d+$/.test(sdkVersion), 'known SDK version required')
  const messages = [{ type: 'text', to: recipient, text: {
    body: `Teste técnico ViperConnect DEV — Zapo ${sdkVersion}. Validação de conexão e entrega. Não precisa responder.`,
  } }]
  if (document) messages.push({ type: 'document', to: recipient, document: {
    link: path.resolve(__dirname, '../fixtures/connection-canary.txt'),
    mime_type: 'text/plain', filename: 'viperconnect-dev-test.txt',
  } })
  return messages
}

module.exports = { canaryOutboundPlan }
