import { AsyncLocalStorage } from 'async_hooks'
import { randomUUID } from 'crypto'

export interface QueueObservation {
  firstQueuedAt: number
  traceId: string
  lane: 'live' | 'history'
}
interface DeliveryContext { observation: QueueObservation; signal: AbortSignal; active: boolean }
const context = new AsyncLocalStorage<DeliveryContext>()

export class QueueDeadlineError extends Error {
  constructor() { super('queue_operation_deadline_exceeded'); this.name = 'QueueDeadlineError' }
}

export const queueObservation = (headers: Record<string, unknown> = {}, historical = false, now = Date.now(), inherit = true): QueueObservation => {
  const parent = context.getStore()
  const inherited = inherit && parent?.active ? parent.observation : undefined
  const first = Number(headers['x-viper-first-queued-at'])
  const trace = headers['x-viper-trace-id']
  return inherited || {
    firstQueuedAt: Number.isFinite(first) && first > 0 && first <= now ? first : now,
    traceId: typeof trace === 'string' && /^[0-9a-f-]{36}$/i.test(trace) ? trace : randomUUID(),
    lane: headers['x-viper-queue-lane'] === 'history' || historical ? 'history' : 'live',
  }
}

export const observationHeaders = (value: QueueObservation): Record<string, string | number> => ({
  'x-viper-first-queued-at': value.firstQueuedAt,
  'x-viper-trace-id': value.traceId,
  'x-viper-queue-lane': value.lane,
})

export const assertQueueOperationActive = (): void => {
  if (context.getStore()?.signal.aborted) throw new QueueDeadlineError()
}

export const queueCancellationSignal = (): AbortSignal | undefined => {
  const parent = context.getStore()
  return parent?.active ? parent.signal : undefined
}

export const queueRequestSignal = (timeoutMs: number): AbortSignal => {
  assertQueueOperationActive()
  const timeout = AbortSignal.timeout(timeoutMs)
  const parent = queueCancellationSignal()
  return parent ? AbortSignal.any([parent, timeout]) : timeout
}

export const webhookObservationHeaders = (): Record<string, string> => {
  const parent = context.getStore()
  const value = parent?.active ? parent.observation : undefined
  return value ? {
    'X-ViperConnect-First-Queued-At': String(value.firstQueuedAt),
    'X-ViperConnect-Queue-Lane': value.lane,
    'X-ViperConnect-Trace-Id': value.traceId,
  } : {}
}

export const withQueueDeadline = async <T>(
  timeoutMs: number, observation: QueueObservation, operation: () => Promise<T>, cancellable = true,
): Promise<T> => {
  const controller = new AbortController()
  const frame = { observation, signal: controller.signal, active: true }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { if (cancellable) controller.abort(); reject(new QueueDeadlineError()) }, timeoutMs)
  })
  try {
    return await Promise.race([context.run(frame, operation), deadline])
  } finally {
    frame.active = false
    if (timer) clearTimeout(timer)
  }
}
