// Synthetic local SQLite only. No application boot, Redis, S3, WhatsApp or credentials.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { setTimeout: delay } = require('node:timers/promises')

async function measure(action) {
  let ticks = 0, maximumGapMs = 0, last = performance.now()
  const timer = setInterval(() => { const now = performance.now(); maximumGapMs = Math.max(maximumGapMs, now - last); last = now; ticks++ }, 10)
  try {
    await delay(40)
    const started = performance.now(), result = await action()
    const durationMs = performance.now() - started
    await delay(40)
    return { result, durationMs: Math.round(durationMs), heartbeatTicks: ticks, maximumGapMs: Math.round(maximumGapMs * 100) / 100 }
  } finally { clearInterval(timer) }
}

async function main() {
  const mib = Number(process.argv[2] || 128)
  if (!Number.isInteger(mib) || mib < 16 || mib > 256) throw Error('fixture_size_must_be_16_to_256_MiB')
  const compiled = path.resolve(process.argv[3] || path.join(__dirname, '..', 'dist'))
  for (const file of ['backup.js', 'backup_sqlite_executor.js', 'backup_sqlite_worker.js']) {
    if (!fs.existsSync(path.join(compiled, 'src/services/session_storage', file))) throw Error('compile_runtime_before_probe')
  }
  process.env.UNO_LOG_LEVEL = 'error'
  const { requireSafeSqliteEngine } = require(path.join(compiled, 'src/services/session_storage/sqlite_engine.js'))
  const sqlite = requireSafeSqliteEngine()
  const { snapshotSqlite } = require(path.join(compiled, 'src/services/session_storage/backup.js'))
  const { sqliteBackupExecutor } = require(path.join(compiled, 'src/services/session_storage/backup_sqlite_executor.js'))
  const parent = path.resolve(os.tmpdir()), directory = await fsp.mkdtemp(path.join(parent, 'viper-backup-responsive-'))
  try {
    const source = path.join(directory, 'synthetic.sqlite'), baselinePath = path.join(directory, 'baseline.sqlite'), candidatePath = path.join(directory, 'candidate.sqlite')
    const db = new sqlite.DatabaseSync(source)
    try {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA cache_size=-1024; PRAGMA mmap_size=0; CREATE TABLE payload(id INTEGER PRIMARY KEY, value BLOB); CREATE TABLE identity(provider TEXT, uno TEXT, binary BLOB, expires INTEGER);')
      db.prepare('INSERT INTO identity VALUES(?,?,?,?)').run('PROVIDER_SYNTHETIC', 'UNO_SYNTHETIC', Buffer.from([0, 255, 8]), 1999999999999)
      const insert = db.prepare('INSERT INTO payload(value) VALUES(?)'), block = Buffer.alloc(64 * 1024, 0x61)
      db.exec('BEGIN')
      try { for (let n = 0; n < mib * 16; n++) insert.run(block); db.exec('COMMIT') }
      catch (error) { db.exec('ROLLBACK'); throw error }
    } finally { db.close() }

    // Same online-backup/check/hash steps as before isolation, without network.
    const before = await measure(async () => {
      const db = new sqlite.DatabaseSync(source, { readOnly: true })
      try { await sqlite.backup(db, baselinePath, { rate: 100 }) } finally { db.close() }
      const check = new sqlite.DatabaseSync(baselinePath, { readOnly: true }), started = performance.now()
      let integrityMs
      try { assert.equal(check.prepare('PRAGMA quick_check').get().quick_check, 'ok'); integrityMs = performance.now() - started }
      finally { check.close() }
      const hash = createHash('sha256'); let bytes = 0
      for await (const chunk of fs.createReadStream(baselinePath, { highWaterMark: 256 * 1024 })) { hash.update(chunk); bytes += chunk.length }
      return { bytes, sha256: hash.digest('hex'), integrityMs: Math.round(integrityMs) }
    })
    const after = await measure(() => snapshotSqlite(source, candidatePath))
    assert.equal(before.result.sha256, after.result.sha256)
    assert.equal(before.result.bytes, after.result.bytes)
    const validation = await measure(() => sqliteBackupExecutor.run({ operation: 'validate', path: candidatePath }))
    const restored = new sqlite.DatabaseSync(candidatePath, { readOnly: true })
    try {
      assert.equal(restored.prepare('SELECT count(*) AS n FROM payload').get().n, mib * 16)
      const row = restored.prepare('SELECT * FROM identity').get()
      assert.equal(row.uno, 'UNO_SYNTHETIC'); assert.equal(row.provider, 'PROVIDER_SYNTHETIC')
      assert.equal(row.expires, 1999999999999); assert.ok(Buffer.from(row.binary).equals(Buffer.from([0, 255, 8])))
    } finally { restored.close() }
    const summary = value => ({ durationMs: value.durationMs, heartbeatTicks: value.heartbeatTicks, maximumGapMs: value.maximumGapMs })
    console.log(JSON.stringify({ fixtureMiB: mib, databaseBytes: after.result.bytes, syntheticOnly: true,
      before: { ...summary(before), integrityMs: before.result.integrityMs }, after: summary(after), restoreValidation: summary(validation),
      bytesAndSha256: 'identical', independentSqliteRead: 'passed', binaryIdsAndExpiry: 'preserved',
      rssAfterMiB: Math.round(process.memoryUsage().rss / 1048576), externalEffects: 'none' }))
  } finally {
    const target = path.resolve(directory)
    if (path.dirname(target) !== parent || !path.basename(target).startsWith('viper-backup-responsive-')) throw Error('unsafe_temporary_cleanup_target')
    await fsp.rm(target, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
