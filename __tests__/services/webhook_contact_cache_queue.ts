import { WebhookContactCacheQueue } from '../../src/services/webhook_contact_cache_queue'

test('a blocked cache task cannot block callers and retained optional work stays bounded', async () => {
  const queue = new WebhookContactCacheQueue(2)
  let release!: () => void
  const first = jest.fn(() => new Promise<void>(resolve => { release = resolve }))
  const second = jest.fn(async () => {})
  expect(queue.enqueue(first)).toBe(true)
  expect(queue.enqueue(second)).toBe(true)
  expect(queue.enqueue(async () => {})).toBe(false)
  await new Promise(resolve => setImmediate(resolve))
  expect(first).toHaveBeenCalledTimes(1); expect(second).not.toHaveBeenCalled()
  release()
  await new Promise(resolve => setImmediate(resolve))
  expect(second).toHaveBeenCalledTimes(1)
  expect(queue.enqueue(async () => {})).toBe(true)
})

test('cache rejection releases capacity, preserves FIFO and never escapes to delivery', async () => {
  const queue = new WebhookContactCacheQueue()
  const seen: number[] = []
  queue.enqueue(async () => { seen.push(1); throw new Error('synthetic-cache-unavailable') })
  queue.enqueue(async () => { seen.push(2) })
  await new Promise(resolve => setImmediate(resolve))
  expect(seen).toEqual([1, 2])
  expect(() => new WebhookContactCacheQueue(0)).toThrow('invalid_contact_cache_capacity')
})
