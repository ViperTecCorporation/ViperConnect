import { createHash } from 'crypto'
import { amqpConsume, amqpPublish } from '../amqp'
import { UNOAPI_EXCHANGE_BROKER_NAME, UNOAPI_QUEUE_OUTGOING } from '../defaults'
import { OutgoingJob } from '../jobs/outgoing'
import { getConfig } from './config'
import { Outgoing } from './outgoing'
import { assertQueueOperationActive, queueCancellationSignal, QueueDeadlineError } from './queue_delivery_context'

// Fixed durable lanes, never one queue per contact. A session occupies at most
// one live HTTP slot; other lanes can progress even when that destination stalls.
export class WebhookDeliveryLanes {
  readonly count = 16
  readonly concurrency: number
  private active = 0
  private readonly waiting: Array<() => void> = []
  constructor(private readonly getConfig: getConfig, private readonly service: Outgoing, slots = 4,
    private readonly notifyFailedMessages = false) {
    if (!Number.isInteger(slots) || slots < 1) throw new Error('invalid_webhook_delivery_slots')
    this.concurrency = Math.min(this.count, slots)
  }

  queueFor(session: string): string {
    const lane = createHash('sha256').update(session).digest().readUInt32BE(0) % this.count
    return `${UNOAPI_QUEUE_OUTGOING}.live.${lane}`
  }

  async start(): Promise<void> {
    for (let index = 0; index < this.count; index++) {
      const queue = `${UNOAPI_QUEUE_OUTGOING}.live.${index}`
      const job = new OutgoingJob(this.getConfig, this.service, queue)
      const consume = async (session: string, data: object) => {
        await this.acquire()
        try { assertQueueOperationActive(); return await job.consume(session, data) } finally { this.release() }
      }
      await amqpConsume(UNOAPI_EXCHANGE_BROKER_NAME, queue, '*', consume,
        { type: 'topic', prefetch: 1, notifyFailedMessages: this.notifyFailedMessages, consumerId: `live-webhook-${index}` })
    }
  }

  private async acquire(): Promise<void> {
    assertQueueOperationActive()
    if (this.active < this.concurrency) { this.active++; return }
    const signal = queueCancellationSignal()
    await new Promise<void>((resolve, reject) => {
      const grant = () => { signal?.removeEventListener('abort', abort); resolve() }
      const abort = () => {
        const index = this.waiting.indexOf(grant)
        if (index >= 0) this.waiting.splice(index, 1)
        reject(new QueueDeadlineError())
      }
      this.waiting.push(grant)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  }

  private release(): void {
    const next = this.waiting.shift()
    if (next) next()
    else this.active--
  }

  async enqueue(session: string, data: object, options?: { countRetries: number; maxRetries: number }): Promise<void> {
    await amqpPublish(UNOAPI_EXCHANGE_BROKER_NAME, this.queueFor(session), session, data, {
      type: 'topic',
      // Routing is not a provider attempt. Keep the original bounded budget.
      ...(options ? { maxRetries: options.maxRetries, countRetries: Math.max(0, options.countRetries - 1) } : {}),
    })
  }
}
