import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { requireSafeSqliteEngine, type SafeSqliteDatabase } from './sqlite_engine'
import { SessionStorageError } from './types'

export interface SqliteBackupJob { operation: 'snapshot' | 'validate'; path: string; source?: string }
export interface SqliteBackupResult {
  digest?: { bytes: number; sha256: string }
  timings: { snapshotMs?: number; integrityMs: number; digestMs?: number }
}
export type SqliteBackupPhase = 'snapshot' | 'integrity' | 'digest'

/** These limits apply to each private connection, not to total process/kernel RAM. */
function configure(database: SafeSqliteDatabase) {
  database.exec('PRAGMA busy_timeout=5000; PRAGMA cache_size=-1024; PRAGMA mmap_size=0; PRAGMA query_only=ON;')
}

async function regularFile(path: string) {
  if (!isAbsolute(path) || !(await lstat(path)).isFile()) throw new SessionStorageError(409, 'session_storage_snapshot_source_invalid')
}

async function execute(job: SqliteBackupJob): Promise<SqliteBackupResult> {
  if (isMainThread || !['snapshot', 'validate'].includes(job?.operation) || typeof job.path !== 'string') {
    throw new SessionStorageError(503, 'session_storage_unavailable')
  }
  await regularFile(job.path)
  const sqlite = requireSafeSqliteEngine(), timings: SqliteBackupResult['timings'] = { integrityMs: 0 }
  const phase = (value: SqliteBackupPhase) => parentPort!.postMessage({ type: 'phase', phase: value })
  if (job.operation === 'snapshot') {
    if (typeof job.source !== 'string' || resolve(job.source) === resolve(job.path)) throw new SessionStorageError(409, 'session_storage_snapshot_source_invalid')
    await regularFile(job.source)
    phase('snapshot')
    const started = Date.now(), source = new sqlite.DatabaseSync(job.source, { readOnly: true, timeout: 5000 })
    try { configure(source); await sqlite.backup(source, job.path, { rate: 100 }) } finally { source.close() }
    timings.snapshotMs = Date.now() - started
  }
  phase('integrity')
  const started = Date.now()
  let check: SafeSqliteDatabase | undefined
  try {
    check = new sqlite.DatabaseSync(job.path, { readOnly: true, timeout: 5000 })
    configure(check)
    if (check.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('invalid_sqlite_image')
  } catch { throw new SessionStorageError(409, 'session_storage_snapshot_invalid') }
  finally { check?.close() }
  timings.integrityMs = Date.now() - started
  if (job.operation === 'validate') return { timings }
  phase('digest')
  const digestStarted = Date.now(), hash = createHash('sha256')
  let bytes = 0
  for await (const data of createReadStream(job.path, { highWaterMark: 256 * 1024 })) { hash.update(data); bytes += data.length }
  timings.digestMs = Date.now() - digestStarted
  return { digest: { bytes, sha256: hash.digest('hex') }, timings }
}

// No Redis, SDK, S3, environment credentials, SQL strings or database bytes cross
// this boundary. Close every SQLite handle before reporting completion/exiting.
if (!isMainThread && parentPort) {
  void execute(workerData).then(result => parentPort!.postMessage({ type: 'complete', result }), error => {
    const known = error instanceof SessionStorageError
    parentPort!.postMessage({ type: 'failed', status: known ? error.status : 503,
      code: known ? error.code : 'session_storage_unavailable' })
  })
}
