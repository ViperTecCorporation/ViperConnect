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
// Advance deliberately alongside the immutable telephony source pin in CI.
if (voip.version !== '0.1.76') throw new Error('integrated_voip_version_mismatch')
if (application.dependencies['zapo-js'] !== sdk.version) throw new Error('integrated_zapo_version_mismatch')
const stores = {}
for (const name of ['@zapo-js/store-redis', '@zapo-js/store-sqlite']) {
  const installed = json(`node_modules/${name}/package.json`).version
  if (application.dependencies[name] !== installed) throw new Error('integrated_zapo_store_version_mismatch')
  stores[name] = installed
}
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
// Packaging fences for the session-liveness hostpatch. Do not import runtime
// modules here: even loading a helper may initialize stores or service clients.
// These checks prevent absent/stale components, not replace behavioral suites.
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
for (const [file, markers] of Object.entries(livenessComponents)) {
  if (!fs.existsSync(path.join(root, file)) || !fs.statSync(path.join(root, file)).isFile()) {
    throw new Error(`integrated_session_liveness_component_missing:${file}`)
  }
  const content = read(file)
  if (markers.some(marker => !content.includes(marker))) throw new Error(`integrated_session_liveness_contract_missing:${file}`)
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
console.log(JSON.stringify({ application: application.version, zapo: sdk.version, stores, voip: voip.version, voipRevision: expectedRevision, sessionLivenessComponents: Object.keys(livenessComponents).length, integratedRuntime: 'verified' }))
