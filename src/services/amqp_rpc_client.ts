import { randomUUID } from 'node:crypto'
import type { ChannelModel, ConfirmChannel, ConsumeMessage, Options } from 'amqplib'

export class RpcTransportError extends Error {
  constructor(readonly reason: string, readonly published = false) {
    super(`amqp_rpc_${reason}`)
    this.name = 'RpcTransportError'
  }
}

export interface RpcRequest {
  exchange: string; routingKey: string; content: Buffer; properties: Options.Publish
  timeoutMs: number; scope?: string
  critical?: boolean
}
export type RpcLimits = { pending: number; perScope: number; bytes: number; reserved?: number }

/** One parser for transport admission and the narrower storage-read scheduler. */
export function amqpRpcLimits(env: NodeJS.ProcessEnv = process.env): RpcLimits {
  const limit = (name: string, fallback: number, maximum: number) => {
    const value = Number(env[name])
    return Number.isSafeInteger(value) && value > 0 && value <= maximum ? value : fallback
  }
  return { pending: limit('AMQP_RPC_MAX_PENDING', 64, 4096), perScope: limit('AMQP_RPC_MAX_PER_SCOPE', 8, 512),
    bytes: limit('AMQP_RPC_MAX_PENDING_BYTES', 16777216, 268435456), reserved: 8 }
}
interface Pending {
  id: string; request: RpcRequest; at: number; bytes: number; published: boolean; confirmed: boolean
  reply?: { ok: boolean; result?: unknown; error?: unknown }; timer: ReturnType<typeof setTimeout>
  resolve(value: any): void; reject(error: Error): void
}
interface Generation {
  connection: ChannelModel; channel?: ConfirmChannel; queue?: string; ready: boolean
  blocked: boolean; draining: boolean; removeListeners(): void
  confirmTimer?: ReturnType<typeof setTimeout>
  closing?: Promise<void>
}

/** One exclusive reply queue per live connection, not per operation. Never retries. */
export class AmqpRpcClient {
  private generation?: Generation
  private initializing?: Promise<Generation>
  private retiring?: Promise<void>
  private readonly pending = new Map<string, Pending>()
  private readonly scopes = new Map<string, number>()
  private readonly unconfirmed = new Map<string, { bytes: number; at: number; scope?: string }>()
  private bytes = 0
  private epoch = 0
  private retryAt = 0
  private counters = { published: 0, completed: 0, failed: 0, timedOut: 0, rejected: 0, lateReplies: 0, replyQueuesCreated: 0, peakPending: 0 }

  constructor(private readonly connect: () => Promise<ChannelModel>, private readonly limits: RpcLimits = { pending: 64, perScope: 8, bytes: 16 * 1024 * 1024, reserved: 8 }) {}

  request<T>(request: RpcRequest): Promise<T> {
    const scope = request.scope
    const retained = this.retained()
    const heldScope = scope ? [...this.unconfirmed].filter(([id, value]) => !this.pending.has(id) && value.scope === scope).length : 0
    const ceiling = request.critical ? this.limits.pending : Math.max(1, this.limits.pending - (this.limits.reserved || 0))
    if (retained.count >= ceiling || scope && (this.scopes.get(scope) || 0) + heldScope >= this.limits.perScope
      || request.content.length + retained.bytes > this.limits.bytes) {
      this.counters.rejected++
      return Promise.reject(new RpcTransportError('busy'))
    }
    return new Promise<T>((resolve, reject) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.counters.timedOut++
        const entry = this.pending.get(id), discardChannel = entry?.published && !entry.confirmed
        this.finish(id, new RpcTransportError('timeout', entry?.published))
        if (discardChannel && this.generation) this.invalidate(this.generation)
      }, request.timeoutMs)
      const entry: Pending = { id, request, at: Date.now(), bytes: request.content.length, published: false, confirmed: false, timer, resolve, reject }
      this.pending.set(id, entry); this.bytes += entry.bytes
      if (scope) this.scopes.set(scope, (this.scopes.get(scope) || 0) + 1)
      this.counters.peakPending = Math.max(this.counters.peakPending, this.pending.size)
      void this.ensureChannel().then(generation => this.publish(entry, generation), () => {
        this.finish(id, new RpcTransportError('unavailable', entry.published))
      })
    })
  }

  snapshot() {
    return { ...this.counters, pending: this.pending.size, pendingBytes: this.retained().bytes, unconfirmed: this.unconfirmed.size,
      oldestPendingMs: this.pending.size ? Math.max(0, Date.now() - this.pending.values().next().value!.at) : 0,
      replyConsumers: this.generation?.ready ? 1 : 0, blocked: this.generation?.blocked || false }
  }

  async close() {
    this.epoch++
    const generation = this.generation
    if (generation) this.invalidate(generation)
    for (const entry of this.pending.values()) this.finish(entry.id, new RpcTransportError('closed', entry.published))
    await this.retiring
  }

  private ensureChannel(): Promise<Generation> {
    if (this.generation?.ready) return Promise.resolve(this.generation)
    if (this.initializing) return this.initializing
    if (Date.now() < this.retryAt) return Promise.reject(new RpcTransportError('setup_backoff'))
    const epoch = this.epoch
    const task = (async () => {
      // A blocked broker can delay teardown. Do not accumulate replacement
      // channels while the old channel still owns unconfirmed buffers.
      if (this.retiring) await this.retiring
      if (this.epoch !== epoch) throw new RpcTransportError('connection_changed')
      const connection = await this.connect()
      if (this.epoch !== epoch) throw new RpcTransportError('connection_changed')
      const generation: Generation = { connection, ready: false, blocked: false, draining: false, removeListeners: () => {} }
      this.generation = generation
      const closed = () => this.invalidate(generation)
      const blocked = () => { generation.blocked = true }
      const unblocked = () => { generation.blocked = false; this.pump(generation) }
      connection.on('close', closed); connection.on('error', closed)
      connection.on('blocked', blocked); connection.on('unblocked', unblocked)
      generation.removeListeners = () => {
        connection.removeListener('close', closed); connection.removeListener('error', closed)
        connection.removeListener('blocked', blocked); connection.removeListener('unblocked', unblocked)
      }
      try {
        const channel = await connection.createConfirmChannel()
        generation.channel = channel
        channel.on('error', closed); channel.on('close', closed)
        channel.on('drain', () => { generation.draining = false; this.pump(generation) })
        channel.on('return', (message: ConsumeMessage) => {
          if (this.generation === generation) this.finish(message.properties.correlationId || '', new RpcTransportError('unroutable', true))
        })
        this.assertCurrent(generation)
        const reply = await channel.assertQueue('', { exclusive: true, autoDelete: true, durable: false,
          arguments: { 'x-expires': 60000 } })
        generation.queue = reply.queue; this.counters.replyQueuesCreated++
        this.assertCurrent(generation)
        await channel.consume(reply.queue, message => this.receive(message, generation), { noAck: true })
        this.assertCurrent(generation)
        generation.ready = true
        this.retryAt = 0
        return generation
      } catch (error) {
        this.invalidate(generation)
        await generation.channel?.close().catch(() => undefined)
        throw error
      }
    })()
    this.initializing = task
    void task.catch(() => { this.retryAt = Date.now() + 1000 })
    void task.finally(() => { if (this.initializing === task) this.initializing = undefined }).catch(() => undefined)
    return task
  }

  private assertCurrent(generation: Generation) {
    if (this.generation !== generation) throw new RpcTransportError('connection_changed')
  }

  private invalidate(generation: Generation) {
    if (this.generation !== generation) return
    this.generation = undefined; this.epoch++; generation.ready = false; generation.removeListeners()
    clearTimeout(generation.confirmTimer)
    for (const entry of this.pending.values()) this.finish(entry.id, new RpcTransportError('connection_lost', entry.published))
    const retiring = generation.closing = (async () => {
      // autoDelete only starts after a consumer existed. Expiry also bounds an
      // orphan if initialization fails between queue declaration and consume.
      try { if (generation.queue) await generation.channel?.deleteQueue(generation.queue) } catch {}
      await generation.channel?.close().catch(() => undefined)
      this.unconfirmed.clear()
    })()
    this.retiring = retiring
    void retiring.finally(() => { if (this.retiring === retiring) this.retiring = undefined }).catch(() => undefined)
  }

  private pump(generation: Generation) {
    if (this.generation !== generation || !generation.ready) return
    for (const entry of this.pending.values()) {
      if (generation.blocked || generation.draining) break
      this.publish(entry, generation)
    }
  }

  private publish(entry: Pending, generation: Generation) {
    if (!this.pending.has(entry.id) || entry.published) return
    if (this.generation !== generation || !generation.ready) {
      this.finish(entry.id, new RpcTransportError('connection_changed')); return
    }
    if (generation.blocked || generation.draining) return
    const request = entry.request
    try {
      entry.published = true; this.counters.published++
      this.unconfirmed.set(entry.id, { bytes: request.content.length, at: Date.now(), scope: request.scope })
      this.watchConfirms(generation)
      const writable = generation.channel!.publish(request.exchange, request.routingKey, request.content,
        { ...request.properties, mandatory: true, replyTo: generation.queue, correlationId: entry.id }, error => {
          this.unconfirmed.delete(entry.id)
          if (!this.unconfirmed.size) { clearTimeout(generation.confirmTimer); generation.confirmTimer = undefined }
          if (error) this.finish(entry.id, new RpcTransportError('nack', true))
          else { entry.confirmed = true; this.completeReply(entry) }
        })
      if (!writable) generation.draining = true
    } catch {
      this.unconfirmed.delete(entry.id)
      this.finish(entry.id, new RpcTransportError('publish_failed', true))
    }
  }

  private receive(message: ConsumeMessage | null, generation: Generation) {
    if (this.generation !== generation) { if (message) this.counters.lateReplies++; return }
    if (!message) { if (this.generation) this.invalidate(this.generation); return }
    const id = message.properties.correlationId || '', entry = this.pending.get(id)
    if (!entry) { this.counters.lateReplies++; return }
    if (entry.reply) { this.counters.lateReplies++; return }
    if (message.content.length + this.retained().bytes > this.limits.bytes) {
      this.finish(id, new RpcTransportError('reply_budget_exceeded', true)); return
    }
    try {
      const reply = JSON.parse(message.content.toString())
      if (!reply || typeof reply.ok !== 'boolean') throw new Error('invalid_reply')
      entry.reply = reply; entry.bytes += message.content.length; this.bytes += message.content.length
      this.completeReply(entry)
    } catch { this.finish(id, new RpcTransportError('invalid_reply', true)) }
  }

  private completeReply(entry: Pending) {
    if (!entry.confirmed || !entry.reply || !this.pending.has(entry.id)) return
    if (!entry.reply.ok) {
      const remote = entry.reply.error as any
      const error = new Error(typeof remote?.message === 'string' ? remote.message : 'AMQP RPC failed')
      ;(error as any).remote = entry.reply.error
      this.finish(entry.id, error)
    } else this.finish(entry.id, undefined, entry.reply.result)
  }

  private retained() {
    let count = this.pending.size, bytes = this.bytes
    for (const [id, value] of this.unconfirmed) if (!this.pending.has(id)) { count++; bytes += value.bytes }
    return { count, bytes }
  }

  private watchConfirms(generation: Generation) {
    if (generation.confirmTimer) return
    const oldest = Math.min(...[...this.unconfirmed.values()].map(value => value.at))
    generation.confirmTimer = setTimeout(() => {
      generation.confirmTimer = undefined
      if (this.generation !== generation || !this.unconfirmed.size) return
      const first = Math.min(...[...this.unconfirmed.values()].map(value => value.at))
      if (Date.now() - first >= 30000) this.invalidate(generation)
      else this.watchConfirms(generation)
    }, Math.max(1, 30000 - (Date.now() - oldest)))
    generation.confirmTimer.unref?.()
  }

  private finish(id: string, error?: Error, result?: unknown) {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id); clearTimeout(entry.timer); this.bytes -= entry.bytes
    const scope = entry.request.scope
    if (scope) {
      const count = (this.scopes.get(scope) || 1) - 1
      if (count) this.scopes.set(scope, count); else this.scopes.delete(scope)
    }
    if (error) { this.counters.failed++; entry.reject(error) }
    else { this.counters.completed++; entry.resolve(result) }
  }
}
