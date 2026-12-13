// Synthetic-only CPU/event-loop regression fixture. Never accepts DB paths,
// URLs, auth or snapshots. Run inside Docker --network none --rm --memory 768m
// --memory-swap 768m --cpus 1, with Node --max-old-space-size=64.
// SQLITE_PRUNE_LAB_ROWS: 1..1000000 rows PER large-fixture table (four tables).
// SQLITE_PRUNE_LAB_SESSIONS: 1..10 owner-local databases; their combined
// protected-row count is at most SQLITE_PRUNE_LAB_ROWS. Defaults: 1000000/10.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { performance, monitorEventLoopDelay } = require('node:perf_hooks')
const { setTimeout: delay } = require('node:timers/promises')

assert.equal(process.execArgv.includes('--max-old-space-size=64'), true, 'synthetic_heap64_required')
assert.equal(Object.values(os.networkInterfaces()).flat().filter(address => address && !address.internal).length, 0, 'synthetic_docker_network_none_required')
const rows = Number(process.env.SQLITE_PRUNE_LAB_ROWS || 1000000)
const sessions = Number(process.env.SQLITE_PRUNE_LAB_SESSIONS || 10)
assert(Number.isInteger(rows) && rows >= 1 && rows <= 1000000, 'synthetic_row_bound_invalid')
assert(Number.isInteger(sessions) && sessions >= 1 && sessions <= 10 && rows >= sessions, 'synthetic_session_bound_invalid')
process.env.UNO_LOG_LEVEL = 'silent'
process.env.NODE_ENV = 'test'
process.env.UNOAPI_PROCESS_ROLE = 'worker'
process.env.UNOAPI_SERVER_NAME = 'synthetic_prune'
process.env.UNOAPI_STORAGE_SYNTHETIC_ONLY = 'true'
delete process.env.UNOAPI_STORAGE_WORKER_ID

const load = name => require(path.resolve(__dirname, '../dist/src/services', name))
const { openSessionDatabase, closeAllSessionDatabases } = load('session_storage/database')
const { pruneSqliteNativeMailboxPass } = load('session_storage/native_backend')
const { SESSION_COMPATIBILITY_DATA_FAMILIES } = load('session_storage/source_scope')
const { NATIVE_MESSAGE_EXPIRED_SQL } = load('session_storage/native_expiry_sql')
const { messageRetentionMs } = load('messages/message_retention')
const { ZAPO_REDIS_MESSAGES_TTL_MS } = require(path.resolve(__dirname, '../dist/src/defaults'))
const { SessionStorageMaintenanceCoordinator } = load('session_storage/coordinator_maintenance')
const { maintainSessionSqlite } = load('session_storage/maintenance')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-work-perf-'))
const phone = '999123456789', now = Date.now(), owner = 'synthetic_prune'
const configuration = (fixture = true) => ({ baseStore: root, provider: 'zapo', server: owner,
  sessionStorage: { backend: 'sqlite', storageId: randomUUID(), owner, generation: 1, state: 'offline', fixture } })
let heartbeat, loop

async function measure(label, operation) {
  const histogram = monitorEventLoopDelay({ resolution: 5 })
  histogram.enable()
  try {
    await delay(12)
    const started = performance.now(), result = operation(), elapsedMs = performance.now() - started
    await delay(12)
    console.log(JSON.stringify({ label, elapsedMs: Math.round(elapsedMs * 100) / 100,
      eventLoopMaxMs: Math.round(histogram.max / 1e6 * 100) / 100, result,
      rssMiB: Math.round(process.memoryUsage().rss / 1048576), heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576) }))
    return result
  } finally { histogram.disable() }
}

async function main() {
  const config = configuration(), db = openSessionDatabase(phone, config, { create: true })
  const setup = performance.now()
  db.transaction(() => {
    // These are deliberately protected-shaped keys with one synthetic byte,
    // not usable credentials. CTEs avoid JS arrays of a million records.
    db.exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${rows})
      INSERT INTO uno_kv SELECT 'unoapi:zapo:auth:${phone}:'||printf('%08d',i),X'01','raw',1 FROM n`)
    db.exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${rows})
      INSERT INTO uno_hash SELECT 'unoapi:zapo:auth:${phone}',printf('%08d',i),X'01',1 FROM n`)
    // Fixture creation only. Runtime maintenance never builds this index.
    db.exec('CREATE TABLE mailbox_messages(session_id TEXT NOT NULL,message_id TEXT NOT NULL,thread_jid TEXT NOT NULL,from_me INTEGER NOT NULL,timestamp_ms INTEGER,message_bytes BLOB,PRIMARY KEY(session_id,message_id)); CREATE INDEX uno_history_message_order ON mailbox_messages(session_id,timestamp_ms,message_id)')
    db.exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${rows})
      INSERT INTO mailbox_messages SELECT '${phone}','m'||printf('%08d',i),'123@lid',0,${now},NULL FROM n`)
    db.exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${rows})
      INSERT INTO uno_native_expiry SELECT 'msg','old-missing-'||printf('%08d',i),1 FROM n`)
  })
  console.log(JSON.stringify({ phase: 'large-fixture-ready', rowsPerTable: rows, tables: 4,
    setupMs: Math.round(performance.now() - setup), heapOldSpaceMiB: 64, externalNetwork: false }))

  // Exact pre-fix selection shape: LIMIT applies only after all scope filters.
  // All candidates are protected, so these baselines cannot mutate the fixture.
  const prefixes = SESSION_COMPATIBILITY_DATA_FAMILIES.map(domain => `unoapi-${domain}:${phone}`)
  const privateKeys = ['own-profile', 'own-privacy', 'own-profile-cover'].flatMap(domain => [`unoapi-${domain}:v1:${phone}`,
    ...(domain === 'own-profile-cover' ? [] : [`unoapi-${domain}:v1:${phone}:generation`])])
  const scope = ` AND (${[...prefixes.map(() => '(key=? OR substr(key,1,?)=?)'), ...privateKeys.map(() => 'key=?')].join(' OR ')})`
  const scopeArgs = [...prefixes.flatMap(prefix => [prefix, prefix.length + 1, prefix + ':']), ...privateKeys]
  for (const table of ['uno_kv', 'uno_hash']) {
    const deleted = await measure(`before-${table}`, () => db.transaction(() => db.run(`DELETE FROM ${table} WHERE rowid IN
      (SELECT rowid FROM ${table} WHERE expires_at<=?${scope} ORDER BY expires_at,rowid LIMIT ?)`, [now, ...scopeArgs, 250]).changes))
    assert.equal(deleted, 0)
  }
  for (const label of ['after-compatibility-kv-page', 'after-compatibility-hash-page']) {
    const result = await measure(label, () => db.pruneExpiredPass(now, 250, phone, 1))
    assert(result.examined <= 250); assert.equal(result.deleted, 0)
  }
  const removed = await measure('before-native-mailbox', () => db.transaction(() => db.run(`DELETE FROM mailbox_messages WHERE session_id=? AND message_id IN
    (SELECT m.message_id FROM mailbox_messages m WHERE m.session_id=? AND (m.timestamp_ms<=? OR ${NATIVE_MESSAGE_EXPIRED_SQL}) LIMIT ?)`,
  [phone, phone, now - messageRetentionMs(ZAPO_REDIS_MESSAGES_TTL_MS), now, now, 250]).changes))
  assert.equal(removed, 0)
  const native = await measure('after-native-mailbox-page', () => pruneSqliteNativeMailboxPass(phone, config, now, 250))
  assert(native.examined <= 250); assert.equal(native.deleted, 0)
  for (const table of ['uno_kv', 'uno_hash', 'mailbox_messages', 'uno_native_expiry']) assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, rows)

  const scopes = Array.from({ length: sessions }, (_value, index) => `9991234567${String(index).padStart(2, '0')}`)
  await measure('after-independent-scope-cursors-sync-aggregate', () => {
    let examined = 0
    for (const selected of scopes) examined += db.pruneExpiredPass(now, 250, selected, 1).examined
    assert(examined <= sessions * 250)
    return { scopes: sessions, totalCandidates: examined, eachBudget: 250, oneLargeDatabase: true, asyncYieldMeasuredSeparately: true }
  })

  const byPhone = new Map(), rowsPerSession = Math.floor(rows / sessions)
  for (const selected of scopes) {
    const localConfig = configuration(false), local = openSessionDatabase(selected, localConfig, { create: true })
    local.transaction(() => local.exec(`WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${rowsPerSession})
      INSERT INTO uno_kv SELECT 'unoapi:zapo:auth:${selected}:'||printf('%08d',i),X'01','raw',1 FROM n`))
    byPhone.set(selected, localConfig)
  }
  const locks = new Map()
  const redis = { get: async () => null, eval: async (script, options) => {
    const key = options.keys[0], token = options.arguments[0]
    if (script.includes("'EXISTS'")) { if (locks.has(key)) return 0; locks.set(key, token); return 1 }
    if (script.includes("'PEXPIRE'")) return locks.get(key) === token ? 1 : 0
    if (script.includes("'DEL'")) { locks.delete(key); return 1 }
    return 1 // Safe metadata receipt only; no external Redis connection.
  } }
  const coordinator = new SessionStorageMaintenanceCoordinator({ owner, redis, phones: async () => scopes,
    loadConfig: async selected => byPhone.get(selected), busy: () => false, hasClient: () => false,
    lease: () => { throw new Error('synthetic_reconciliation_forbidden') }, maintain: maintainSessionSqlite,
    reconcile: async () => { throw new Error('synthetic_reconciliation_forbidden') }, now: () => now })
  loop = monitorEventLoopDelay({ resolution: 5 })
  let heartbeatTicks = 0
  heartbeat = setInterval(() => { heartbeatTicks++ }, 1)
  loop.enable(); await delay(12)
  const beforeTicks = heartbeatTicks, tickStarted = performance.now(), summary = await coordinator.tick()
  const tickMs = performance.now() - tickStarted, heartbeatTicksDuringTick = heartbeatTicks - beforeTicks
  await delay(12); clearInterval(heartbeat); heartbeat = undefined; loop.disable()
  assert.equal(summary.maintained, sessions); assert.equal(summary.failed, 0); assert.equal(locks.size, 0)
  console.log(JSON.stringify({ label: 'after-real-owner-local-databases', sessions, rowsPerDb: rowsPerSession,
    totalProtectedRows: rowsPerSession * sessions, tickMs: Math.round(tickMs * 100) / 100,
    eventLoopMaxMs: Math.round(loop.max / 1e6 * 100) / 100, heartbeatTicksDuringTick, summary,
    heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576), rssMiB: Math.round(process.memoryUsage().rss / 1048576),
    limitations: ['new-synthetic-databases', 'not-cold-disk-proof', 'no-worker-bootstrap-or-WA-account', 'row-caps-not-hard-SQLite-fsync-deadlines'] }))
}

main().catch(error => {
  console.error(JSON.stringify({ result: 'failed', message: error.message, type: error.name }))
  process.exitCode = 1
}).finally(() => {
  if (heartbeat) clearInterval(heartbeat)
  loop?.disable()
  closeAllSessionDatabases()
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
  assert.equal(path.basename(root).startsWith('prune-work-perf-'), true)
  fs.rmSync(root, { recursive: true, force: true })
  console.log(JSON.stringify({ cleanup: !fs.existsSync(root), syntheticOnly: true, fixtureDatabases: sessions + 1 }))
})
