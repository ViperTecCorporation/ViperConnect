import { StorageReadCoalescer } from '../../src/services/session_storage/read_coalescer'
import { WorkloadDiagnostics } from '../../src/services/workload_diagnostics'

test('shares only identical in-flight reads and keeps neither completed results nor failures', async () => {
  const c = new StorageReadCoalescer(); let release!: () => void
  const load = jest.fn(() => new Promise<void>(resolve => { release = resolve }))
  const a = c.run('one', 'key', load), b = c.run('one', 'key', load)
  await Promise.resolve(); expect(load).toHaveBeenCalledTimes(1); release(); await Promise.all([a,b])
  expect(c.snapshot()).toEqual({ pending: 0, shared: 1 })
  await expect(c.run('one', 'key', () => Promise.reject(new Error('failed')))).rejects.toThrow('failed')
  expect(c.snapshot().pending).toBe(0)
})

test('mutation invalidates old reads without cancelling them or deleting a replacement in finally', async () => {
  const c = new StorageReadCoalescer(); let old!: () => void, fresh!: () => void
  const a = c.run('one', 'key', () => new Promise<void>(resolve => { old = resolve }))
  await Promise.resolve(); c.invalidate('one')
  const b = c.run('one', 'key', () => new Promise<void>(resolve => { fresh = resolve }))
  await Promise.resolve(); old(); await a; expect(c.snapshot().pending).toBe(1)
  fresh(); await b; expect(c.snapshot().pending).toBe(0)
})

test('the coalescer is bounded and does not share different scope/argument keys', async () => {
  const c = new StorageReadCoalescer(1)
  let release!: () => void
  const a = c.run('one', 'key-one', () => new Promise<void>(resolve => { release = resolve }))
  expect(await c.run('two', 'key-two', async () => 'other')).toBe('other')
  await Promise.resolve(); release(); await a
})

test('diagnostics are bounded aggregates, close once, and contain no parameters or SQL text', () => {
  const d = new WorkloadDiagnostics(4)
  const finish = d.begin('query.contact', Date.now() - 30); finish(true); finish(false)
  for (let i = 0; i < 100; i++) d.begin('private' + i)(false)
  const result = d.snapshot()
  expect(result.count).toBe(101); expect(result.active).toBe(0)
  expect(result.operations.length).toBeLessThanOrEqual(4)
  expect(JSON.stringify(result)).not.toContain('private')
  expect(result.operations.find(row => row.operation === 'query.contact')!.maxWaitMs).toBeGreaterThanOrEqual(30)
})

test('legacy operations without queue timestamps never become a fabricated zero-wait measurement', () => {
  const d = new WorkloadDiagnostics()
  d.begin('query.contact')(true)
  expect(d.snapshot().operations[0]).toMatchObject({ count: 1, waitCount: 0 })
  expect(d.snapshot().operations[0].averageWaitMs).toBeUndefined()
  d.begin('query.contact',Date.now()-100)(true)
  expect(d.snapshot().operations[0]).toMatchObject({ count: 2, waitCount: 1 })
  expect(d.snapshot().operations[0].averageWaitMs).toBeGreaterThanOrEqual(100)
})
