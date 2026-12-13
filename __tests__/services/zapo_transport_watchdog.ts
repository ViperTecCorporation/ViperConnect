import { ZapoTransportWatchdog } from '../../src/services/zapo/zapo_transport_watchdog'

describe('ZapoTransportWatchdog', () => {
  let watchdog: ZapoTransportWatchdog
  beforeEach(() => { jest.useFakeTimers(); watchdog = new ZapoTransportWatchdog() })
  afterEach(() => { watchdog.stop(); jest.useRealTimers() })

  test('success and non-transport errors reset consecutive timeout failures', () => {
    const error = new Error('query timeout (id) after 15000ms')
    expect(watchdog.failed(error)).toBe(false)
    expect(watchdog.failed(error)).toBe(false)
    watchdog.succeeded()
    expect(watchdog.failed(error)).toBe(false)
    expect(watchdog.failed(new Error('11: audio_download_failed: HTTP 403'))).toBe(false)
    expect(watchdog.failed(error)).toBe(false)
    expect(watchdog.failed(error)).toBe(false)
    expect(watchdog.failed(error)).toBe(true)
  })

  test('stop and inactive sockets prevent recovery', async () => {
    const availability = jest.fn().mockResolvedValue(undefined)
    const recover = jest.fn().mockResolvedValue(undefined)
    watchdog.start(() => false, () => false, availability, recover)
    await jest.advanceTimersByTimeAsync(90_000)
    expect(availability).not.toHaveBeenCalled()
    watchdog.start(() => false, () => true, availability, recover)
    await jest.advanceTimersByTimeAsync(15_000)
    watchdog.stop()
    await jest.advanceTimersByTimeAsync(90_000)
    expect(availability).toHaveBeenCalledTimes(1)
    expect(recover).not.toHaveBeenCalled()
  })

  test('brief online intervals cannot postpone recovery forever', async () => {
    let online = false
    const availability = jest.fn(async () => undefined), recover = jest.fn(async () => undefined)
    watchdog.start(() => online, () => true, availability, recover)
    for (const next of [false, true, false, true, false]) {
      online = next
      await jest.advanceTimersByTimeAsync(15_000)
    }
    expect(availability.mock.calls.map(call => call[0])).toEqual([false, true, false, true, false])
    expect(recover).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(45_000)
    expect(recover).toHaveBeenCalledTimes(1)
  })

  test('30 seconds of continuously observed uptime starts a new offline episode', async () => {
    let online = false
    const recover = jest.fn(async () => undefined)
    watchdog.start(() => online, () => true, async () => undefined, recover)
    await jest.advanceTimersByTimeAsync(15_000)
    online = true
    await jest.advanceTimersByTimeAsync(45_000)
    online = false
    await jest.advanceTimersByTimeAsync(60_000)
    expect(recover).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(15_000)
    expect(recover).toHaveBeenCalledTimes(1)
  })

  test('recovery failures are spaced, and a stopped generation never retries', async () => {
    const recover = jest.fn(async () => { throw new Error('synthetic recovery unavailable') })
    watchdog.start(() => false, () => true, async () => undefined, recover)
    await jest.advanceTimersByTimeAsync(120_000)
    expect(recover).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(15_000)
    expect(recover).toHaveBeenCalledTimes(2)
    watchdog.stop()
    await jest.advanceTimersByTimeAsync(120_000)
    expect(recover).toHaveBeenCalledTimes(2)
  })
})
