import { renderResourceWorkload } from '../../frontend/features/resource_workload'

test('diagnostics render bounded escaped tables without parameters or unbounded JSON dumps', () => {
  const operations = Array.from({ length: 100 }, () => ({ operation: '<script>unsafe</script>', count: 10, maxMs: 20, p95Ms: 10, averageWaitMs: 5, maxWaitMs: 20 }))
  const html = renderResourceWorkload({ rpc: { pending: 2, pendingBytes: 1000, oldestPendingMs: 20, replyConsumers: 1, rejected: 0, timedOut: 0, replyQueuesCreated: 1 }, storage: { count: 10, active: 1, errors: 0, operations }, sql: { count: 0, active: 0, errors: 0, operations: [] }, coalescedReads: 8 })
  expect(html).not.toContain('<script>')
  expect(html.match(/&lt;script&gt;/g)).toHaveLength(8)
  expect(html).toContain('table-wrap'); expect(html).toContain('p95')
  expect(html).toContain('não o interior do SDK')
})
