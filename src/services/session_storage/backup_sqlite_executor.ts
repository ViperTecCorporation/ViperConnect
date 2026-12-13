import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import logger from '../logger'
import { SessionStorageError } from './types'
import type { SqliteBackupJob, SqliteBackupResult } from './backup_sqlite_worker'

const unavailable = () => new SessionStorageError(503, 'session_storage_unavailable')
const phases = new Set(['snapshot', 'integrity', 'digest'])
const errors = new Set(['session_storage_snapshot_source_invalid', 'session_storage_snapshot_invalid',
  'session_storage_sqlite_native_unavailable', 'session_storage_sqlite_version_unsupported', 'session_storage_unavailable'])

function createWorker(job: SqliteBackupJob) {
  // Source-mode development/tests use the already installed TS loader. Images
  // load only the compiled sibling, without ts-node or an inline SQL fallback.
  const source = __filename.endsWith('.ts')
  return new Worker(join(__dirname, `backup_sqlite_worker.${source ? 'ts' : 'js'}`), {
    // Do not inherit credentials. The source loader's optional disk cache is
    // unnecessary for this short-lived worker (and needs OS temp env on Windows).
    workerData: job, env: source ? { DISABLE_V8_COMPILE_CACHE: '1' } : {}, stdout: true, stderr: true,
    execArgv: source ? ['--require', require.resolve('ts-node/register/transpile-only')] : [],
    resourceLimits: { maxOldGenerationSizeMb: source ? 128 : 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
  })
}

/** One heavy SQLite job per owning process, including restore validation.
 * Waiting for exit (not just a message) fences cleanup and the next job against
 * an unfinished native backup or an open SQLite handle after a failure. */
export class SqliteBackupExecutor {
  private tail: Promise<unknown> = Promise.resolve()
  private pending = 0

  constructor(private readonly factory: (job: SqliteBackupJob) => Worker = createWorker,
    private readonly timeoutMs = 15 * 60 * 1000) {}

  run(job: SqliteBackupJob): Promise<SqliteBackupResult> {
    if (this.pending >= 32) return Promise.reject(unavailable())
    this.pending++
    const next = this.tail.then(() => this.execute(job)).finally(() => { this.pending-- })
    this.tail = next.catch(() => undefined)
    return next
  }

  private execute(job: SqliteBackupJob): Promise<SqliteBackupResult> {
    return new Promise((resolve, reject) => {
      let worker: Worker
      try { worker = this.factory(job) } catch { reject(unavailable()); return }
      worker.stdout?.resume(); worker.stderr?.resume()
      const jobId = randomUUID(), started = Date.now()
      let result: SqliteBackupResult | undefined, failure: SessionStorageError | undefined
      const stop = () => { void worker.terminate().catch(() => undefined) }
      const timer = setTimeout(() => { failure = unavailable(); stop() }, this.timeoutMs)
      timer.unref?.()
      worker.on('message', message => {
        if (failure) return
        if (message?.type === 'phase' && phases.has(message.phase)) {
          logger.info({ jobId, operation: job.operation, phase: message.phase, elapsedMs: Date.now() - started }, 'SESSION_SQLITE_BACKUP_PHASE')
        } else if (message?.type === 'complete' && message.result?.timings
          && Number.isFinite(message.result.timings.integrityMs) && message.result.timings.integrityMs >= 0
          && (job.operation === 'validate' || Number.isSafeInteger(message.result.digest?.bytes) && message.result.digest.bytes > 0
            && /^[a-f0-9]{64}$/.test(message.result.digest.sha256))) {
          result = { timings: { integrityMs: message.result.timings.integrityMs }, ...(job.operation === 'snapshot'
            ? { digest: { bytes: message.result.digest.bytes, sha256: message.result.digest.sha256 } } : {}) }
          for (const field of ['snapshotMs', 'digestMs'] as const) {
            const value = message.result.timings[field]
            if (Number.isFinite(value) && value >= 0) result.timings[field] = value
          }
        }
        else if (message?.type === 'failed' && errors.has(message.code) && [409, 503].includes(message.status)) {
          failure = new SessionStorageError(message.status, message.code)
        } else { failure = unavailable(); stop() }
      })
      worker.once('error', () => { failure = unavailable() })
      worker.once('messageerror', () => { failure = unavailable(); stop() })
      worker.once('exit', code => {
        clearTimeout(timer)
        const success = code === 0 && !failure && !!result
        logger.info({ jobId, operation: job.operation, success, elapsedMs: Date.now() - started,
          ...(success ? result!.timings : {}) }, 'SESSION_SQLITE_BACKUP_FINISHED')
        if (success) resolve(result!)
        else reject(failure || unavailable())
      })
    })
  }
}

export const sqliteBackupExecutor = new SqliteBackupExecutor()
