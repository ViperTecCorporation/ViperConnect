import { SendError } from '../send_error'
import { amqpRpcLimits, type RpcLimits } from '../amqp_rpc_client'

type Limits = { active: number; perScope: number; pending: number; perScopePending: number; bytes: number; entryBytes: number }
type Entry = { scope: string; start(): void; timer?: ReturnType<typeof setTimeout> }

export function storageReadLimits(rpc: RpcLimits = amqpRpcLimits()): Limits {
  const ordinary = Math.max(1, rpc.pending - (rpc.reserved || 0))
  return { active: Math.min(32, Math.max(1, ordinary - 1)), perScope: Math.min(4, Math.max(1, rpc.perScope - 1)),
    pending: 128, perScopePending: 64, bytes: Math.min(4 * 1024 * 1024, rpc.bytes), entryBytes: Math.min(32768, rpc.bytes) }
}

/** Admission for reads only. Waiting never publishes or retries an operation. */
export class StorageReadLimiter {
  private readonly waiting: Entry[] = []
  private readonly scopes = new Map<string, { active: number; pending: number }>()
  private active = 0
  private pending = 0
  private bytes = 0

  constructor(private readonly limits: Limits = storageReadLimits()) {}

  run<T>(scope: string, bytes: number, deadlineAt: number, load: () => Promise<T>): Promise<T> {
    if (deadlineAt <= Date.now()) return Promise.reject(this.expired())
    const current = this.scopes.get(scope)
    if (this.pending >= this.limits.pending || (current?.pending || 0) >= this.limits.perScopePending
      || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.limits.entryBytes || this.bytes + bytes > this.limits.bytes) {
      return Promise.reject(new SendError(503, 'session_storage_busy'))
    }
    const state = current || { active: 0, pending: 0 }
    this.scopes.set(scope, state); state.pending++; this.pending++; this.bytes += bytes
    return new Promise<T>((resolve, reject) => {
      const release = () => {
        state.pending--; this.pending--; this.bytes -= bytes
        if (!state.pending) this.scopes.delete(scope)
      }
      const entry: Entry = { scope, start: () => {
        clearTimeout(entry.timer)
        // The clock can advance between admission/pump and the actual callback.
        if (deadlineAt <= Date.now()) { release(); reject(this.expired()); return }
        this.active++; state.active++
        void Promise.resolve().then(() => {
          if (deadlineAt <= Date.now()) throw this.expired()
          return load()
        }).then(resolve, reject).finally(() => {
          this.active--; state.active--; release(); this.pump()
        })
      } }
      entry.timer = setTimeout(() => {
        const index = this.waiting.indexOf(entry)
        if (index < 0) return
        this.waiting.splice(index, 1); release(); reject(this.expired()); this.pump()
      }, Math.max(1, deadlineAt - Date.now()))
      this.waiting.push(entry); this.pump()
    })
  }

  private expired() { return new SendError(503, 'session_storage_request_expired') }

  private pump() {
    while (this.active < this.limits.active) {
      const index = this.waiting.findIndex(entry => (this.scopes.get(entry.scope)?.active || 0) < this.limits.perScope)
      if (index < 0) break
      const [entry] = this.waiting.splice(index, 1)
      entry.start()
    }
  }

  snapshot() { return { active: this.active, pending: this.pending, waiting: this.waiting.length, bytes: this.bytes, scopes: this.scopes.size } }
}

export const storageReadLimiter = new StorageReadLimiter()
