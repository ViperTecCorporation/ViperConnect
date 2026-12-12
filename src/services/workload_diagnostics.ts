import { performance } from 'node:perf_hooks'

const bounds = [1, 5, 25, 100, 500, 1000, 5000, Infinity]
interface Row {
  operation: string; count: number; errors: number; active: number
  totalMs: number; maxMs: number; totalWaitMs: number; maxWaitMs: number; waitCount: number; buckets: number[]
}
/** Bounded aggregates only: never arguments, payloads, SQL text or session IDs. */
export class WorkloadDiagnostics {
  private readonly rows = new Map<string, Row>()
  constructor(private readonly limit = 64) {}
  begin(label: string, queuedAt?: number): (ok: boolean) => void {
    let operation = typeof label === 'string' && /^[a-zA-Z][a-zA-Z.-]{0,63}$|^[a-f0-9]{12}$/.test(label) ? label : 'other'
    if (!this.rows.has(operation) && this.rows.size >= this.limit - 1) operation = 'other'
    let row = this.rows.get(operation)
    if (!row) {
      row = { operation, count: 0, errors: 0, active: 0, totalMs: 0, maxMs: 0, totalWaitMs: 0, maxWaitMs: 0, waitCount: 0, buckets: bounds.map(() => 0) }
      this.rows.set(operation, row)
    }
    const started = performance.now(), wait = Number.isSafeInteger(queuedAt) && queuedAt! > 0 && queuedAt! <= Date.now() ? Date.now() - queuedAt! : undefined
    row.active++; let ended = false
    return ok => {
      if (ended) return
      ended = true
      const elapsed = performance.now() - started
      row!.active--; row!.count++; if (!ok) row!.errors++
      row!.totalMs += elapsed; row!.maxMs = Math.max(row!.maxMs, elapsed)
      if (wait !== undefined) { row!.waitCount++; row!.totalWaitMs += wait; row!.maxWaitMs = Math.max(row!.maxWaitMs, wait) }
      row!.buckets[bounds.findIndex(bound => elapsed <= bound)]++
    }
  }
  snapshot() {
    const all = [...this.rows.values()]
    return { count: all.reduce((n, row) => n + row.count, 0), errors: all.reduce((n, row) => n + row.errors, 0),
      active: all.reduce((n, row) => n + row.active, 0),
      operations: all.sort((a, b) => b.totalMs - a.totalMs).slice(0, 8).map(row => {
        let cumulative = 0, p95Ms = 0
        if (row.count) for (let index = 0; index < bounds.length; index++) {
          cumulative += row.buckets[index]
          if (cumulative >= row.count * .95) { p95Ms = Math.min(bounds[index], row.maxMs); break }
        }
        const round = (n: number) => Math.round(n * 100) / 100
        return { operation: row.operation, count: row.count, errors: row.errors, active: row.active,
          totalMs: round(row.totalMs), maxMs: round(row.maxMs), p95Ms: round(p95Ms),
          waitCount: row.waitCount, averageWaitMs: row.waitCount ? round(row.totalWaitMs / row.waitCount) : undefined,
          maxWaitMs: row.waitCount ? round(row.maxWaitMs) : undefined }
      }) }
  }
}
export const storageDiagnostics = new WorkloadDiagnostics()
export const sqlDiagnostics = new WorkloadDiagnostics()
