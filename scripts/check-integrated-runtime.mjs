import fs from 'node:fs'
import path from 'node:path'

// Run against the final image, without starting services, sockets or session stores.
const root = path.resolve(process.argv[2] || '.')
const expectedRevision = process.argv[3] || ''
const read = name => fs.readFileSync(path.join(root, name), 'utf8')
const json = name => JSON.parse(read(name))
const application = json('package.json')
const sdk = json('node_modules/zapo-js/package.json')
const voip = json('voip/package.json')
if (application.dependencies['zapo-js'] !== sdk.version) throw new Error('integrated_zapo_version_mismatch')
if (!/^[a-f0-9]{40}$/.test(expectedRevision) || read('voip/SOURCE_REVISION').trim() !== expectedRevision) {
  throw new Error('integrated_voip_revision_mismatch')
}
for (const file of [
  'voip/dist/services/sip_internal_call_service.js', 'voip/dist/services/internal_call_recording.js',
  'voip/dist/services/voip_webhook_outbox.js', 'dist/src/services/zapo/zapo_audio_sticker.js',
  'dist/src/services/session_storage/contact_changes_query.js', 'dist/src/services/session_storage/contact_changes_journal.js',
  'dist/src/services/session_storage/backup_sqlite_executor.js', 'dist/src/services/session_storage/backup_sqlite_worker.js',
  'node_modules/@vipertec/zapo-voip/dist/call/WaCallMediaSession.js',
  'node_modules/@vipertec/zapo-voip/dist/esm/call/WaCallMediaSession.js',
]) {
  if (!fs.statSync(path.join(root, file)).isFile()) throw new Error('integrated_runtime_component_missing')
}
const policy = read('dist/src/services/zapo/zapo_connection_policy.js')
if (!policy.includes('WA_VERSION') || !policy.includes('recoverFromClientTooOld: true')) throw new Error('integrated_zapo_policy_missing')
if (!read('dist/src/services/zapo/zapo_sdk_recovery.js').includes('zapo_sdk_recovery_unsupported_runtime')) {
  throw new Error('integrated_zapo_sdk_recovery_fence_missing')
}
for (const format of ['', 'esm/']) {
  for (const component of ['WaComms.js', 'node/WaNodeTransport.js']) {
    if (!read(`node_modules/zapo-js/dist/${format}transport/${component}`).includes('VIPER_ZAPO_TRANSPORT_GENERATION_V1')) {
      throw new Error('integrated_zapo_transport_generation_missing')
    }
  }
  for (const component of ['transport/WaComms.js', 'transport/node/WaNodeTransport.js', 'client/WaClientFactory.js']) {
    if (!read(`node_modules/zapo-js/dist/${format}${component}`).includes('VIPER_ZAPO_INBOUND_LIVENESS_V2')) {
      throw new Error('integrated_zapo_inbound_liveness_missing')
    }
  }
}
console.log(JSON.stringify({ application: application.version, zapo: sdk.version, voip: voip.version, voipRevision: expectedRevision, integratedRuntime: 'verified' }))
