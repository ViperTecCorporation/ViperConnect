jest.mock('../../src/amqp', () => ({ amqpConsume: jest.fn(), amqpPublish: jest.fn() }))
jest.mock('../../src/services/queued_webhook', () => ({
  readWebhookBindings: jest.fn().mockResolvedValue({}),
  currentQueuedWebhooks: (_session: string, values: unknown[]) => values,
}))
jest.mock('../../src/defaults', () => ({ ...jest.requireActual('../../src/defaults'), UNOAPI_DELAY_AFTER_FIRST_MESSAGE_WEBHOOK_MS: 0 }))
import { amqpConsume, amqpPublish } from '../../src/amqp'
import { WebhookDeliveryLanes } from '../../src/services/webhook_delivery_lanes'
import { OutgoingJob } from '../../src/jobs/outgoing'
import { queueObservation, QueueDeadlineError, withQueueDeadline } from '../../src/services/queue_delivery_context'

const config = jest.fn()
const http = { sendHttp: jest.fn() }
beforeEach(() => { jest.clearAllMocks(); config.mockResolvedValue({ provider: 'zapo' }) })

test('keeps stable serial lanes within the previous four-slot HTTP budget', async () => {
  const lanes = new WebhookDeliveryLanes(config, http as never, 4)
  await lanes.start()
  expect(amqpConsume).toHaveBeenCalledTimes(16)
  expect(lanes.concurrency).toBe(4)
  for (const call of (amqpConsume as jest.Mock).mock.calls) {
    expect(call[4]).toMatchObject({ prefetch: 1, type: 'topic', notifyFailedMessages: false })
  }
  expect(lanes.queueFor('synthetic-session')).toBe(lanes.queueFor('synthetic-session'))
  expect(() => new WebhookDeliveryLanes(config, http as never, 0)).toThrow('invalid_webhook_delivery_slots')
})

test('routes a load equivalent to the incident without changing payload, identity or retry budget', async () => {
  const lanes = new WebhookDeliveryLanes(config, http as never, 4)
  const data = { webhook: { id: 'test' }, payload: { synthetic: true, id: 'original-event' } }
  const snapshot = JSON.stringify(data)
  const router = new OutgoingJob(config, http as never, undefined, lanes.enqueue.bind(lanes))
  for (let i = 0; i < 626; i++) await router.consume('synthetic-session', data, { countRetries: 3, maxRetries: 7 })
  expect(amqpPublish).toHaveBeenCalledTimes(626)
  expect(amqpPublish).toHaveBeenLastCalledWith('unoapi.broker', lanes.queueFor('synthetic-session'), 'synthetic-session', data,
    { type: 'topic', maxRetries: 7, countRetries: 2 })
  expect(JSON.stringify(data)).toBe(snapshot)
  expect(http.sendHttp).not.toHaveBeenCalled()
})

test('places another session in an independent lane, not behind a saturated session', () => {
  const lanes = new WebhookDeliveryLanes(config, http as never, 4)
  const first = lanes.queueFor('synthetic-A')
  const different = Array.from({ length: 20 }, (_, i) => `synthetic-B-${i}`).find(session => lanes.queueFor(session) !== first)
  expect(different).toBeDefined()
  expect(lanes.queueFor(different!)).not.toBe(first)
  // Hash collisions remain possible and documented; no unbounded per-contact queues.
  expect(new Set(Array.from({ length: 1000 }, (_, i) => lanes.queueFor(`session-${i}`))).size).toBe(16)
  const resized = new WebhookDeliveryLanes(config, http as never, 2)
  expect(resized.queueFor('synthetic-A')).toBe(lanes.queueFor('synthetic-A'))
})

test('a slow destination does not hold an independent session, and successful lane deliveries stay serial', async () => {
  const lanes = new WebhookDeliveryLanes(config, http as never, 4)
  await lanes.start()
  const callbacks = new Map((amqpConsume as jest.Mock).mock.calls.map(call => [call[1], call[3]]))
  const sessionA = 'synthetic-A'
  const sessionB = Array.from({ length: 20 }, (_, i) => `synthetic-B-${i}`).find(value => lanes.queueFor(value) !== lanes.queueFor(sessionA))!
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const delivered: string[] = []
  http.sendHttp.mockImplementation(async (session: string, _hook: unknown, payload: { id: string }) => {
    if (session === sessionA) await slow
    delivered.push(payload.id)
  })
  const make = (id: string) => ({ webhook: { id: 'synthetic' }, payload: { id } })
  const blocked = callbacks.get(lanes.queueFor(sessionA))!(sessionA, make('A1'))
  await callbacks.get(lanes.queueFor(sessionB))!(sessionB, make('B1'))
  await callbacks.get(lanes.queueFor(sessionB))!(sessionB, make('B2'))
  expect(delivered).toEqual(['B1', 'B2'])
  release()
  await blocked
  expect(delivered).toEqual(['B1', 'B2', 'A1'])
})

test('bounds actual concurrent HTTP work even when every lane is ready', async () => {
  const lanes = new WebhookDeliveryLanes(config, http as never, 4)
  await lanes.start()
  let active = 0, peak = 0
  http.sendHttp.mockImplementation(async () => {
    active++; peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 2))
    active--
  })
  const callbacks = (amqpConsume as jest.Mock).mock.calls.map(call => call[3])
  await Promise.all(callbacks.map((callback, index) => callback(`synthetic-${index}`, { webhook: { id: 'test' }, payload: { id: index } })))
  expect(peak).toBe(4)
  expect(http.sendHttp).toHaveBeenCalledTimes(16)
})

test('removes an expired slot waiter without leaking capacity or sending it later', async () => {
  const lanes = new WebhookDeliveryLanes(config, http as never, 1)
  await lanes.start()
  const callback = (amqpConsume as jest.Mock).mock.calls[0][3]
  let release!: () => void
  http.sendHttp.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const data = { webhook: { id: 'synthetic' }, payload: { id: 'synthetic' } }
  const first = callback('synthetic-first', data)
  await new Promise(resolve => setImmediate(resolve))
  await expect(withQueueDeadline(10, queueObservation(), () => callback('synthetic-expired', data)))
    .rejects.toBeInstanceOf(QueueDeadlineError)
  release()
  await first
  await callback('synthetic-next', data)
  expect(http.sendHttp.mock.calls.map(call => call[0])).toEqual(['synthetic-first', 'synthetic-next'])
})
