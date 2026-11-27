import { EventEmitter } from 'node:events'
import * as threads from 'node:worker_threads'
import type { Worker } from 'node:worker_threads'
import { SqliteBackupExecutor } from '../../src/services/session_storage/backup_sqlite_executor'
import type { SqliteBackupJob } from '../../src/services/session_storage/backup_sqlite_worker'
import logger from '../../src/services/logger'

jest.mock('../../src/services/logger', () => ({ __esModule: true, default: { info: jest.fn() } }))
const job: SqliteBackupJob = { operation: 'validate', path: '/synthetic/private/session.sqlite' }
const complete = { type: 'complete', result: { timings: { integrityMs: 1 } } }
const flush = () => new Promise<void>(resolve => setImmediate(resolve))
function fake() {
  const emitter = new EventEmitter() as EventEmitter & { terminate: jest.Mock }
  emitter.terminate = jest.fn(async () => 0)
  return { events: emitter, worker: emitter as unknown as Worker }
}

afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); jest.useRealTimers() })

test('keeps heartbeats responsive while a real isolated worker executes blocking CPU work', async () => {
  const executor = new SqliteBackupExecutor(() => new threads.Worker(`
    const {parentPort} = require('node:worker_threads');
    const started = Date.now(); while (Date.now() - started < 350) Math.sqrt(Math.random());
    parentPort.postMessage({type:'complete',result:{timings:{integrityMs:Date.now()-started}}});
  `, { eval: true, env: {}, execArgv: [] }))
  let ticks = 0
  const timer = setInterval(() => { ticks++ }, 5)
  try {
    expect((await executor.run(job)).timings.integrityMs).toBeGreaterThanOrEqual(350)
    expect(ticks).toBeGreaterThanOrEqual(10)
  } finally { clearInterval(timer) }
})

test('source-mode worker has bounded heap, no inherited credentials/preloads and a fixed local entrypoint', async () => {
  const nativeThreads: typeof import('node:worker_threads') = module.require('node:worker_threads')
  const f = fake(), constructor = jest.spyOn(nativeThreads, 'Worker').mockImplementation(() => f.worker)
  const task = new SqliteBackupExecutor().run(job)
  await flush()
  const [entry, options] = constructor.mock.calls[0]
  expect(String(entry)).toMatch(/backup_sqlite_worker\.ts$/)
  expect(options).toMatchObject({ stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } })
  expect(options?.env).toEqual({ DISABLE_V8_COMPILE_CACHE: '1' })
  expect(options?.execArgv).toEqual(['--require', require.resolve('ts-node/register/transpile-only')])
  expect(options?.workerData).toEqual(job)
  f.events.emit('message', complete); f.events.emit('exit', 0)
  await task
})

test('serializes jobs and waits for confirmed thread exit before resolving or admitting the next job', async () => {
  const workers: ReturnType<typeof fake>[] = [], factory = jest.fn(() => { const f = fake(); workers.push(f); return f.worker })
  const executor = new SqliteBackupExecutor(factory)
  let finished = false
  const first = executor.run(job).then(() => { finished = true }), second = executor.run(job)
  await flush(); expect(factory).toHaveBeenCalledTimes(1)
  workers[0].events.emit('message', complete)
  await flush(); expect(finished).toBe(false); expect(factory).toHaveBeenCalledTimes(1)
  workers[0].events.emit('exit', 0)
  await flush(); expect(finished).toBe(true); expect(factory).toHaveBeenCalledTimes(2)
  workers[1].events.emit('message', complete); workers[1].events.emit('exit', 0)
  await Promise.all([first, second])
})

test('a worker crash never leaks private error text or prevents the next queued job', async () => {
  const workers: ReturnType<typeof fake>[] = []
  const executor = new SqliteBackupExecutor(() => { const f = fake(); workers.push(f); return f.worker })
  const first = executor.run(job), second = executor.run(job), results = Promise.allSettled([first, second])
  await flush()
  workers[0].events.emit('error', new Error('private password and path must not escape'))
  await flush(); expect(workers).toHaveLength(1)
  workers[0].events.emit('exit', 1)
  await flush(); workers[1].events.emit('message', complete); workers[1].events.emit('exit', 0)
  const [a, b] = await results
  expect(a.status).toBe('rejected'); expect(b.status).toBe('fulfilled')
  if (a.status === 'rejected') expect(a.reason.message).toBe('session_storage_unavailable')
})

test('preserves known integrity/version failures but resolves only after handles have been closed', async () => {
  const f = fake(), task = new SqliteBackupExecutor(() => f.worker).run(job)
  const rejection = expect(task).rejects.toMatchObject({ status: 409, code: 'session_storage_snapshot_invalid' })
  await flush(); f.events.emit('message', { type: 'failed', status: 409, code: 'session_storage_snapshot_invalid' })
  f.events.emit('exit', 0); await rejection
})

test('startup failures and missing completion fail closed without raw loader paths', async () => {
  const executor = new SqliteBackupExecutor(() => { throw new Error('/private/missing/entrypoint.js') })
  await expect(executor.run(job)).rejects.toThrow('session_storage_unavailable')
  const f = fake(), task = new SqliteBackupExecutor(() => f.worker).run(job)
  const rejection = expect(task).rejects.toThrow('session_storage_unavailable')
  await flush(); f.events.emit('exit', 0); await rejection
})

test.each([{ type: 'unknown' }, { type: 'failed', status: 500, code: 'private database path' },
  { type: 'complete', result: { timings: { integrityMs: 'wrong' } } }])('invalid worker message fails closed: %j', async message => {
  const f = fake(), task = new SqliteBackupExecutor(() => f.worker).run(job)
  const rejection = expect(task).rejects.toThrow('session_storage_unavailable')
  await flush(); f.events.emit('message', message)
  expect(f.events.terminate).toHaveBeenCalledTimes(1)
  f.events.emit('exit', 1); await rejection
})

test('timeout requests termination but never releases a still-running native operation', async () => {
  jest.useFakeTimers()
  const workers: ReturnType<typeof fake>[] = []
  const executor = new SqliteBackupExecutor(() => { const f = fake(); workers.push(f); return f.worker }, 100)
  const results = Promise.allSettled([executor.run(job), executor.run(job)])
  await jest.advanceTimersByTimeAsync(0)
  await jest.advanceTimersByTimeAsync(101)
  expect(workers[0].events.terminate).toHaveBeenCalledTimes(1); expect(workers).toHaveLength(1)
  workers[0].events.emit('exit', 1)
  await jest.advanceTimersByTimeAsync(0); expect(workers).toHaveLength(2)
  workers[1].events.emit('message', complete); workers[1].events.emit('exit', 0)
  const [first, second] = await results
  expect(first.status).toBe('rejected'); expect(second.status).toBe('fulfilled')
})

test('bounds waiting jobs instead of growing an unbounded worker/thread queue', async () => {
  const executor = new SqliteBackupExecutor(() => {
    const f = fake(); setImmediate(() => { f.events.emit('message', complete); f.events.emit('exit', 0) }); return f.worker
  })
  const tasks = Array.from({ length: 32 }, () => executor.run(job))
  await expect(executor.run(job)).rejects.toThrow('session_storage_unavailable')
  await Promise.all(tasks)
})

test('logs bounded phase/timing metadata only, never paths, credentials or SQLite payloads', async () => {
  const f = fake(), task = new SqliteBackupExecutor(() => f.worker).run(job)
  await flush(); f.events.emit('message', { type: 'phase', phase: 'integrity', path: '/private/ignored', password: 'ignored' })
  f.events.emit('message', { type: 'complete', result: { timings: { integrityMs: 1, snapshotMs: 2, digestMs: 3, password: 'ignored' }, path: '/private/ignored' } })
  f.events.emit('exit', 0); await task
  const logs = (logger.info as jest.Mock).mock.calls
  expect(logs.some(([, name]) => name === 'SESSION_SQLITE_BACKUP_PHASE')).toBe(true)
  expect(logs.some(([, name]) => name === 'SESSION_SQLITE_BACKUP_FINISHED')).toBe(true)
  expect(JSON.stringify(logs)).not.toMatch(/private|password|ignored/)
})

test('deserialization failure terminates the worker and fails closed', async () => {
  const f = fake(), task = new SqliteBackupExecutor(() => f.worker).run(job)
  const rejection = expect(task).rejects.toThrow('session_storage_unavailable')
  await flush(); f.events.emit('messageerror', new Error('private error'))
  expect(f.events.terminate).toHaveBeenCalledTimes(1)
  f.events.emit('exit', 1); await rejection
})
