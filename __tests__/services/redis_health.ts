import { createRedisHealthTelemetry, RedisHealthProbe, startRedisHealthProbe, stopRedisHealthProbe } from '../../src/services/redis_health'

const localFields = { eventLoopWindowMaxMs: 350, eventLoopUtilization: .75, processCpuPercent: 150 }
const setup = () => {
  let now = 0, callback = () => {}, current: { ping: jest.Mock } | undefined = { ping: jest.fn(async () => 'PONG') }
  const telemetry = { sample: jest.fn(() => localFields), stop: jest.fn() }
  const timer = { unref: jest.fn() } as unknown as ReturnType<typeof setInterval>
  const logger = { warn: jest.fn() }
  const deps = { now: () => now,
    schedule: jest.fn((fn: () => void, _ms: number) => { callback = fn; return timer }), cancel: jest.fn(),
    telemetry: jest.fn(() => telemetry) }
  return { deps, logger, telemetry, timer, client: current!, getClient: () => current,
    setClient: (value: typeof current) => { current = value }, setNow: (value: number) => { now = value },
    fire: () => callback() }
}
const pending = () => {
  let resolve!: (value: string) => void, reject!: (error: Error) => void
  const promise = new Promise<string>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const probes: RedisHealthProbe[] = []
const create = (s: ReturnType<typeof setup>) => { const probe = new RedisHealthProbe(s.getClient, s.logger, s.deps); probes.push(probe); return probe }
const flush = async () => { for (let index = 0; index < 5; index++) await Promise.resolve() }
afterEach(() => { probes.splice(0).forEach(probe => probe.stop()); stopRedisHealthProbe() })

test('keeps the original 15s interval, unrefs it, and does not ping until the first tick', async () => {
  const s = setup(); create(s)
  expect(s.deps.schedule).toHaveBeenCalledWith(expect.any(Function), 15000)
  expect(s.timer.unref).toHaveBeenCalledTimes(1)
  expect(s.client.ping).not.toHaveBeenCalled()
  s.setNow(15000); s.fire(); await flush()
  expect(s.client.ping).toHaveBeenCalledTimes(1)
  expect(s.logger.warn).not.toHaveBeenCalled()
  expect(s.telemetry.sample).toHaveBeenCalledTimes(1)
})

test.each([199, 200, 201])('the existing slow-ping threshold remains 200ms (roundTrip=%s)', async elapsed => {
  const s = setup(), probe = create(s), wait = pending()
  s.client.ping.mockImplementationOnce(() => wait.promise)
  const task = probe.tick(7)
  s.setNow(elapsed); wait.resolve('PONG'); await task
  if (elapsed <= 200) expect(s.logger.warn).not.toHaveBeenCalled()
  else expect(s.logger.warn).toHaveBeenCalledWith({ ...localFields, roundTripMs: 201, intervalDelayMs: 7 }, 'Redis ping lento: %d ms', 201)
})

test('measures scheduled interval delay separately from a client ping and includes only numeric fields', async () => {
  const s = setup(), wait = pending(); create(s)
  s.client.ping.mockImplementationOnce(() => wait.promise)
  s.setNow(25000); s.fire()
  s.setNow(25500); wait.resolve('PONG'); await flush()
  expect(s.logger.warn).toHaveBeenCalledWith({ ...localFields, intervalDelayMs: 10000, roundTripMs: 500 }, 'Redis ping lento: %d ms', 500)
  expect(Object.values(s.logger.warn.mock.calls[0][0]).every(value => typeof value === 'number')).toBe(true)
})

test('a pending ping never overlaps, retries, or accumulates commands across more interval ticks', async () => {
  const s = setup(), wait = pending(), probe = create(s)
  s.client.ping.mockImplementationOnce(() => wait.promise)
  const task = probe.tick()
  for (let index = 1; index <= 100; index++) { s.setNow(index * 15000); s.fire() }
  expect(s.client.ping).toHaveBeenCalledTimes(1)
  expect(s.logger.warn).not.toHaveBeenCalled()
  expect(s.telemetry.sample).not.toHaveBeenCalled()
  wait.resolve('PONG'); await task
  s.setNow(1500010); await probe.tick()
  expect(s.client.ping).toHaveBeenCalledTimes(2)
})

test('failed pings preserve the legacy message and numeric context without logging an exception URL', async () => {
  const s = setup(), wait = pending(), probe = create(s)
  s.client.ping.mockImplementationOnce(() => wait.promise)
  const task = probe.tick(9)
  s.setNow(400); wait.reject(new Error('redis://secret:password@private.invalid')); await task
  expect(s.logger.warn).toHaveBeenCalledWith({ ...localFields, roundTripMs: 400, intervalDelayMs: 9 }, 'Redis ping falhou')
  expect(JSON.stringify(s.logger.warn.mock.calls)).not.toContain('secret')
  await probe.tick(); expect(s.client.ping).toHaveBeenCalledTimes(2)
})

test('reconnection is observed through the current client getter, without creating a dedicated connection', async () => {
  const s = setup(), probe = create(s), replacement = { ping: jest.fn(async () => 'PONG') }
  s.setClient(undefined); await probe.tick()
  expect(s.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ roundTripMs: 0 }), 'Redis ping falhou')
  s.setClient(replacement); await probe.tick()
  expect(s.client.ping).not.toHaveBeenCalled(); expect(replacement.ping).toHaveBeenCalledTimes(1)
})

test('stop clears diagnostics without cancelling a published ping or emitting its late result', async () => {
  const s = setup(), wait = pending(), probe = create(s)
  s.client.ping.mockImplementationOnce(() => wait.promise)
  const task = probe.tick()
  probe.stop(); probe.stop(); s.setNow(500); wait.resolve('PONG'); await task
  s.fire(); await probe.tick()
  expect(s.deps.cancel).toHaveBeenCalledTimes(1); expect(s.deps.cancel).toHaveBeenCalledWith(s.timer)
  expect(s.telemetry.stop).toHaveBeenCalledTimes(1)
  expect(s.telemetry.sample).not.toHaveBeenCalled(); expect(s.logger.warn).not.toHaveBeenCalled()
  expect(s.client.ping).toHaveBeenCalledTimes(1); expect(probe.running).toBe(false)
})

test('the module singleton starts one interval, and can be stopped/restarted without leaking a second probe', () => {
  const s = setup()
  const one = startRedisHealthProbe(s.getClient, s.logger, s.deps)
  expect(startRedisHealthProbe(s.getClient, s.logger, s.deps)).toBe(one)
  expect(s.deps.schedule).toHaveBeenCalledTimes(1)
  stopRedisHealthProbe()
  expect(one.running).toBe(false); expect(s.deps.cancel).toHaveBeenCalledTimes(1)
  expect(startRedisHealthProbe(s.getClient, s.logger, s.deps)).not.toBe(one)
  expect(s.deps.schedule).toHaveBeenCalledTimes(2)
})

test('failed/unavailable telemetry cannot change ping execution or fabricate zero measurements', async () => {
  const s = setup(), probe = create(s), wait = pending()
  s.telemetry.sample.mockImplementation(() => { throw Error('telemetry unavailable') })
  s.client.ping.mockImplementationOnce(() => wait.promise)
  const task = probe.tick()
  s.setNow(500); wait.resolve('PONG'); await task
  expect(s.logger.warn).toHaveBeenCalledWith({ roundTripMs: 500, intervalDelayMs: 0 }, 'Redis ping lento: %d ms', 500)
  s.logger.warn.mockClear()
  s.telemetry.sample.mockReturnValue({ eventLoopWindowMaxMs: NaN, eventLoopUtilization: Infinity, processCpuPercent: -1 })
  s.client.ping.mockRejectedValueOnce(new Error('failure')); await probe.tick()
  expect(s.logger.warn).toHaveBeenCalledWith({ roundTripMs: 0, intervalDelayMs: 0 }, 'Redis ping falhou')
})

test('failed telemetry creation/logging does not suppress the normal ping', async () => {
  const s = setup()
  s.deps.telemetry.mockImplementation(() => { throw Error('monitor unavailable') })
  s.logger.warn.mockImplementation(() => { throw Error('logger unavailable') })
  const probe = create(s)
  s.client.ping.mockRejectedValueOnce(new Error('failure'))
  await expect(probe.tick()).resolves.toBeUndefined()
  await probe.tick(); expect(s.client.ping).toHaveBeenCalledTimes(2)
})

test('an interval setup failure releases the already enabled local monitor', () => {
  const s = setup()
  s.deps.schedule.mockImplementation(() => { throw Error('scheduler unavailable') })
  expect(() => create(s)).toThrow('scheduler unavailable')
  expect(s.telemetry.stop).toHaveBeenCalledTimes(1)
})

test('native telemetry uses a continuous 20ms histogram and bounded delta windows, not Redis commands', () => {
  let now = 0, cpu = { user: 1000, system: 2000 }, loop = { active: 5, idle: 15 }
  const monitor = { max: 345678900, enable: jest.fn(), disable: jest.fn(), reset: jest.fn() }
  const runtime = { now: () => now, cpu: () => cpu, loop: () => loop, delay: jest.fn(() => monitor) }
  const telemetry = createRedisHealthTelemetry(runtime)
  expect(runtime.delay).toHaveBeenCalledWith(20); expect(monitor.enable).toHaveBeenCalledTimes(1)
  now = 1000; cpu = { user: 501000, system: 2000 }; loop = { active: 30, idle: 90 }
  expect(telemetry.sample()).toEqual({ eventLoopWindowMaxMs: 345.68, eventLoopUtilization: .25, processCpuPercent: 50 })
  now = 2000; cpu = { user: 2501000, system: 2000 }; loop = { active: 130, idle: 90 }; monitor.max = 20000000
  expect(telemetry.sample()).toEqual({ eventLoopWindowMaxMs: 20, eventLoopUtilization: 1, processCpuPercent: 200 })
  expect(monitor.reset).toHaveBeenCalledTimes(2)
  telemetry.stop(); telemetry.stop(); expect(monitor.disable).toHaveBeenCalledTimes(1)
})

test('zero-length/nonmonotonic telemetry windows remain finite and never infer remote latency', () => {
  let now = 1
  const monitor = { max: NaN, enable: jest.fn(), disable: jest.fn(), reset: jest.fn() }
  const telemetry = createRedisHealthTelemetry({ now: () => now, cpu: () => ({ user: 0, system: 0 }),
    loop: () => ({ active: 0, idle: 0 }), delay: () => monitor })
  expect(telemetry.sample()).toEqual({ eventLoopWindowMaxMs: 0, eventLoopUtilization: 0, processCpuPercent: 0 })
  now = 0
  expect(telemetry.sample()).toEqual({ eventLoopWindowMaxMs: 0, eventLoopUtilization: 0, processCpuPercent: 0 })
  telemetry.stop()
})
