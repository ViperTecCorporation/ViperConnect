/** In-flight results only. A mutation fences old reads; nothing is cached after completion. */
export class StorageReadCoalescer {
  private readonly pending = new Map<string, { scope: string; promise: Promise<any> }>()
  private shared = 0
  constructor(private readonly limit = 128) {}
  run<T>(scope: string, key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key)
    if (existing && existing.scope === scope) { this.shared++; return existing.promise }
    if (this.pending.size >= this.limit) return load()
    const entry = { scope, promise: Promise.resolve().then(load) }
    this.pending.set(key, entry)
    void entry.promise.finally(() => { if (this.pending.get(key) === entry) this.pending.delete(key) }).catch(() => undefined)
    return entry.promise
  }
  invalidate(scope: string) {
    for (const [key, entry] of this.pending) if (entry.scope === scope) this.pending.delete(key)
  }
  snapshot() { return { pending: this.pending.size, shared: this.shared } }
}
export const storageReads = new StorageReadCoalescer()
