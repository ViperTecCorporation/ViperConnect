import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const revision = 'a'.repeat(40)
let root: string
const put = async (name: string, value: unknown) => {
  const target = path.join(root, name)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, typeof value === 'string' ? value : JSON.stringify(value))
}
const check = () => spawnSync(process.execPath, ['scripts/check-integrated-runtime.mjs', root, revision], { encoding: 'utf8' })
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'viper-integrated-check-'))
  await put('package.json', { version: '4.0.50', dependencies: { 'zapo-js': '1.13.0' } })
  await put('node_modules/zapo-js/package.json', { version: '1.13.0' })
  await put('voip/package.json', { version: '0.1.76' })
  await put('voip/SOURCE_REVISION', revision)
  for (const file of [
    'voip/dist/services/sip_internal_call_service.js', 'voip/dist/services/internal_call_recording.js',
    'voip/dist/services/voip_webhook_outbox.js', 'dist/src/services/zapo/zapo_audio_sticker.js',
    'dist/src/services/session_storage/contact_changes_query.js', 'dist/src/services/session_storage/contact_changes_journal.js',
    'dist/src/services/session_storage/backup_sqlite_executor.js', 'dist/src/services/session_storage/backup_sqlite_worker.js',
    'node_modules/@vipertec/zapo-voip/dist/call/WaCallMediaSession.js',
    'node_modules/@vipertec/zapo-voip/dist/esm/call/WaCallMediaSession.js',
  ]) await put(file, '// synthetic component')
  await put('dist/src/services/zapo/zapo_connection_policy.js', 'version: WA_VERSION, recoverFromClientTooOld: true')
  await put('dist/src/services/zapo/zapo_sdk_recovery.js', 'zapo_sdk_recovery_unsupported_runtime')
  for (const format of ['', 'esm/']) for (const component of ['WaComms.js', 'node/WaNodeTransport.js']) {
    await put(`node_modules/zapo-js/dist/${format}transport/${component}`, '// VIPER_ZAPO_TRANSPORT_GENERATION_V1\n// VIPER_ZAPO_INBOUND_LIVENESS_V2')
  }
  for (const format of ['', 'esm/']) await put(`node_modules/zapo-js/dist/${format}client/WaClientFactory.js`, '// VIPER_ZAPO_INBOUND_LIVENESS_V2')
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

test('final image check verifies SDK pin, immutable VoIP revision and integrated components without starting any service', () => {
  const result = check()
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ zapo: '1.13.0', voip: '0.1.76', integratedRuntime: 'verified' })
})
test.each(['sdk', 'revision', 'component', 'policy', 'recovery', 'transport-cjs', 'transport-esm', 'node-cjs', 'node-esm', 'iq-cjs', 'iq-esm'])('rejects incomplete or mismatched final image: %s', async failure => {
  if (failure === 'sdk') await put('node_modules/zapo-js/package.json', { version: '1.12.0' })
  if (failure === 'revision') await put('voip/SOURCE_REVISION', 'b'.repeat(40))
  if (failure === 'component') await fs.rm(path.join(root, 'voip/dist/services/internal_call_recording.js'))
  if (failure === 'policy') await put('dist/src/services/zapo/zapo_connection_policy.js', 'version: "old", recoverFromClientTooOld: false')
  if (failure === 'recovery') await put('dist/src/services/zapo/zapo_sdk_recovery.js', '// missing recovery fence')
  if (failure.startsWith('iq-')) await put(`node_modules/zapo-js/dist/${failure.endsWith('esm') ? 'esm/' : ''}client/WaClientFactory.js`, '// missing response priority')
  if (failure.startsWith('transport-') || failure.startsWith('node-')) {
    await put(`node_modules/zapo-js/dist/${failure.endsWith('esm') ? 'esm/' : ''}transport/${failure.startsWith('node-') ? 'node/WaNodeTransport.js' : 'WaComms.js'}`, '// unpatched source')
  }
  expect(check().status).not.toBe(0)
})
