import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const revision = 'a'.repeat(40)
const livenessComponents = {
  'dist/src/amqp.js': ['amqpRpcLimits'],
  'dist/src/controllers/groups_controller.js': ['mapWithConcurrency', 'GROUP_READ_CONCURRENCY'],
  'dist/src/services/amqp_rpc_client.js': ['function amqpRpcLimits(env = process.env)', "perScope: limit('AMQP_RPC_MAX_PER_SCOPE', 8, 512)"],
  'dist/src/services/redis.js': ['./redis_health', 'startRedisHealthProbe'],
  'dist/src/services/redis_health.js': ['RedisHealthProbe', 'if (this.stopped || this.inFlight)', 'eventLoopWindowMaxMs', 'eventLoopUtilization', 'processCpuPercent', 'intervalDelayMs'],
  'dist/src/services/client_zapo.js': ['isRetryableZapoStartupFailure', 'zapo_startup_recovery_pending', 'zapo_startup_recovery_auth_missing', './zapo/zapo_group_cache'],
  'dist/src/services/providers/client_factory.js': ['retainStartupRecovery', 'assertStartupRecoveryReady'],
  'dist/src/services/session_storage/coordinator_maintenance.js': ['await this.yieldControl()', 'const defaultStartup = dependencies === undefined', 'if (!defaultStartup)'],
  'dist/src/services/session_storage/capability.js': ["environment.UNOAPI_SERVER_NAME || 'server_1'", 'worker !== server', 'session_storage_worker_identity_ambiguous'],
  'dist/src/services/session_storage/database.js': ['pruneExpiredPass', 'const allowance = limit - examined', 'examined += rows.length', 'rowid>? ORDER BY rowid LIMIT ?'],
  'dist/src/services/session_storage/maintenance.js': ['candidateBudget: budget', 'candidateBudgetReached: totalExamined === budget', 'authCryptoPreserved: true'],
  'dist/src/services/session_storage/native_backend.js': ['nativePruneStreams', 'allowance = Math.min(limit - examined, limit - deleted)', 'examined += rows.length'],
  'dist/src/services/session_storage/read_limiter.js': ['while (this.active < this.limits.active)', 'deadlineAt <= Date.now()', 'session_storage_busy', 'session_storage_request_expired'],
  'dist/src/services/session_storage/rpc_deadline.js': ["'compat.get', 'compat.keys'", 'request.deadlineAt - request.requestedAt !== 15000'],
  'dist/src/services/session_storage/rpc.js': ['storageReadLimiter.run', 'requestedAt + timeoutMs - Date.now()'],
  'dist/src/services/zapo/zapo_startup_recovery.js': ['isRetryableZapoStartupFailure', 'TRANSIENT_NETWORK_CODES.has', 'depth < 4'],
  'dist/src/services/zapo/zapo_group_cache.js': ['syncZapoGroupCache', 'ZAPO_GROUP_CACHE_CONCURRENCY = 4', 'Promise.allSettled', 'setImmediate'],
  'dist/src/services/zapo/zapo_transport_diagnostics.js': ['NOISE_READY', 'socketElapsedMs', 'noiseElapsedMs'],
  'dist/src/services/incoming_amqp.js': ['groupPictureReads', "action !== 'groupProfilePicture' || args[1] !== false", 'storageReadLimiter.run', 'return send(remaining)'],
}
let root: string
const put = async (name: string, value: unknown) => {
  const target = path.join(root, name)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, typeof value === 'string' ? value : JSON.stringify(value))
}
const check = () => spawnSync(process.execPath, ['scripts/check-integrated-runtime.mjs', root, revision], { encoding: 'utf8' })
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'viper-integrated-check-'))
  await put('package.json', { version: '4.0.50', dependencies: { 'zapo-js': '1.13.0', '@zapo-js/store-redis': '1.4.0', '@zapo-js/store-sqlite': '1.4.0' } })
  await put('node_modules/zapo-js/package.json', { version: '1.13.0' })
  for (const name of ['@zapo-js/store-redis', '@zapo-js/store-sqlite']) await put(`node_modules/${name}/package.json`, { version: '1.4.0' })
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
  for (const [file, markers] of Object.entries(livenessComponents)) await put(file, markers.join('\n'))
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
  expect(JSON.parse(result.stdout)).toMatchObject({ zapo: '1.13.0', stores: { '@zapo-js/store-redis': '1.4.0', '@zapo-js/store-sqlite': '1.4.0' }, voip: '0.1.76', sessionLivenessComponents: 19, integratedRuntime: 'verified' })
})
test.each(['sdk', 'voip-version', 'revision', 'component', 'policy', 'recovery', 'transport-cjs', 'transport-esm', 'node-cjs', 'node-esm', 'iq-cjs', 'iq-esm'])('rejects incomplete or mismatched final image: %s', async failure => {
  if (failure === 'sdk') await put('node_modules/zapo-js/package.json', { version: '1.12.0' })
  if (failure === 'voip-version') await put('voip/package.json', { version: '0.1.56' })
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

test.each(['@zapo-js/store-redis', '@zapo-js/store-sqlite'])('rejects a mismatched installed store: %s', async name => {
  await put(`node_modules/${name}/package.json`, { version: '1.3.0' })
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_zapo_store_version_mismatch')
})

test.each(Object.keys(livenessComponents))('rejects a missing compiled session-liveness component: %s', async file => {
  await fs.rm(path.join(root, file))
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_session_liveness_component_missing')
})

test.each(Object.entries(livenessComponents).flatMap(([file, markers]) => markers.map(marker => [file, marker])))('rejects a stale compiled contract: %s / %s', async (file, marker) => {
  await put(file, livenessComponents[file as keyof typeof livenessComponents].filter(value => value !== marker).join('\n'))
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_session_liveness_contract_missing')
})
