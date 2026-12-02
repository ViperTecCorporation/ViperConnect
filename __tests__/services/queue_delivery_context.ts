import {
  assertQueueOperationActive, observationHeaders, queueObservation, queueRequestSignal,
  QueueDeadlineError, webhookObservationHeaders, withQueueDeadline,
} from '../../src/services/queue_delivery_context'

test('preserves the first enqueue time and trace through fanout and retries, not provider time', async () => {
  const original = queueObservation({}, true, 1000)
  expect(original.lane).toBe('history')
  const headers = observationHeaders(original)
  expect(queueObservation(headers, false, 9000)).toEqual(original)
  await withQueueDeadline(500, original, async () => {
    expect(queueObservation({}, false, 9999)).toEqual(original)
    expect(webhookObservationHeaders()['X-ViperConnect-First-Queued-At']).toBe('1000')
  })
  expect(webhookObservationHeaders()).toEqual({})
})

test('does not accept invalid or future queue timestamps', () => {
  expect(queueObservation({ 'x-viper-first-queued-at': 9000 }, false, 1000).firstQueuedAt).toBe(1000)
  expect(queueObservation({ 'x-viper-first-queued-at': 'not-a-date' }, false, 1000).firstQueuedAt).toBe(1000)
})

test('aborts the actual HTTP signal and fences late side effects after a consumer deadline', async () => {
  let signal: AbortSignal | undefined
  let continueWork!: () => void
  const blocked = new Promise<void>(resolve => { continueWork = resolve })
  let lateError: unknown
  const operation = withQueueDeadline(15, queueObservation(), async () => {
    signal = queueRequestSignal(5000)
    await blocked
    try { assertQueueOperationActive() } catch (error) { lateError = error }
  })
  await expect(operation).rejects.toBeInstanceOf(QueueDeadlineError)
  expect(signal?.aborted).toBe(true)
  continueWork()
  await new Promise(resolve => setImmediate(resolve))
  expect(lateError).toBeInstanceOf(QueueDeadlineError)
})

test('keeps simultaneous sessions context-isolated and rejects invalid HTTP timeouts', async () => {
  const a = queueObservation({}, false, 1000), b = queueObservation({}, true, 2000)
  const seen = await Promise.all([a, b].map(value => withQueueDeadline(500, value, async () => {
    await new Promise(resolve => setImmediate(resolve))
    return webhookObservationHeaders()['X-ViperConnect-First-Queued-At']
  })))
  expect(seen).toEqual(['1000', '2000'])
  expect(() => queueRequestSignal(-1)).toThrow()
})

test('detached SDK callbacks cannot inherit the age/trace of a finished consumer', async () => {
  const original = queueObservation({}, false, 1000)
  let detached!: Promise<ReturnType<typeof queueObservation>>
  await withQueueDeadline(500, original, async () => {
    detached = new Promise(resolve => setTimeout(() => resolve(queueObservation({}, false, 9000)), 5))
  })
  const fresh = await detached
  expect(fresh.firstQueuedAt).toBe(9000)
  expect(fresh.traceId).not.toBe(original.traceId)
})

test('non-webhook SDK work keeps its existing timeout semantics without a cancellation fence', async () => {
  let release!: () => void
  let lateAllowed = false
  const wait = new Promise<void>(resolve => { release = resolve })
  const operation = withQueueDeadline(5, queueObservation(), async () => {
    await wait
    assertQueueOperationActive()
    lateAllowed = true
  }, false)
  await expect(operation).rejects.toBeInstanceOf(QueueDeadlineError)
  release()
  await new Promise(resolve => setImmediate(resolve))
  expect(lateAllowed).toBe(true)
})
