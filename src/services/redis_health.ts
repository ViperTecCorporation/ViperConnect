import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

const HEALTH_INTERVAL_MS = 15_000
const PING_WARN_MS = 200
type LoopUsage = { idle: number; active: number }
type CpuUsage = { user: number; system: number }
type DelayMonitor = { max: number; enable(): unknown; disable(): unknown; reset(): void }
type TelemetryFields = { eventLoopWindowMaxMs: number; eventLoopUtilization: number; processCpuPercent: number }
export interface RedisHealthTelemetry { sample(): TelemetryFields; stop(): void }
interface TelemetryRuntime {
  now(): number; cpu(): CpuUsage; loop(): LoopUsage; delay(resolution: number): DelayMonitor
}
const number = (value: number) => Number.isFinite(value) ? Math.max(0, Math.round(value * 100) / 100) : 0

/** Local process measurements, not an attribution of time to the Redis server. */
export function createRedisHealthTelemetry(runtime: TelemetryRuntime = {
  now: () => performance.now(), cpu: () => process.cpuUsage(), loop: () => performance.eventLoopUtilization(),
  delay: resolution => monitorEventLoopDelay({ resolution }),
}): RedisHealthTelemetry {
  const monitor = runtime.delay(20)
  let at = runtime.now(), cpu = runtime.cpu(), loop = runtime.loop(), stopped = false
  monitor.enable()
  return {
    sample() {
      const nextAt = runtime.now(), nextCpu = runtime.cpu(), nextLoop = runtime.loop()
      const active = Math.max(0, nextLoop.active - loop.active), idle = Math.max(0, nextLoop.idle - loop.idle)
      const elapsed = nextAt - at, used = Math.max(0, nextCpu.user - cpu.user) + Math.max(0, nextCpu.system - cpu.system)
      const fields = { eventLoopWindowMaxMs: number(monitor.max / 1e6),
        eventLoopUtilization: number(active + idle > 0 ? Math.min(1, active / (active + idle)) : 0),
        processCpuPercent: number(elapsed > 0 ? used / (elapsed * 10) : 0) }
      at = nextAt; cpu = nextCpu; loop = nextLoop; monitor.reset()
      return fields
    },
    stop() { if (!stopped) { stopped = true; monitor.disable() } },
  }
}

export interface RedisHealthDependencies {
  now(): number
  schedule(callback: () => void, intervalMs: number): ReturnType<typeof setInterval>
  cancel(timer: ReturnType<typeof setInterval>): void
  telemetry(): RedisHealthTelemetry
}
type HealthLogger = { warn(...args: unknown[]): unknown }
type RedisClient = { ping(): Promise<unknown> } | undefined
const dependencies: RedisHealthDependencies = {
  now: () => performance.now(), schedule: (callback, ms) => setInterval(callback, ms),
  cancel: timer => clearInterval(timer), telemetry: createRedisHealthTelemetry,
}

/** One bounded probe; pending commands are never cancelled or retried here. */
export class RedisHealthProbe {
  private timer?: ReturnType<typeof setInterval>
  private telemetry?: RedisHealthTelemetry
  private inFlight = false
  private stopped = false
  private nextAt: number
  constructor(private readonly client: () => RedisClient, private readonly logger: HealthLogger,
    private readonly deps: RedisHealthDependencies = dependencies) {
    this.nextAt = deps.now() + HEALTH_INTERVAL_MS
    try { this.telemetry = deps.telemetry() } catch { /* Diagnostics cannot disable the existing ping. */ }
    try {
      this.timer = deps.schedule(() => {
        const now = deps.now(), intervalDelayMs = number(now - this.nextAt)
        this.nextAt = now + HEALTH_INTERVAL_MS
        void this.tick(intervalDelayMs)
      }, HEALTH_INTERVAL_MS)
      this.timer.unref?.()
    } catch (error) { this.stop(); throw error }
  }
  get running() { return !this.stopped }
  async tick(intervalDelayMs = 0) {
    if (this.stopped || this.inFlight) return
    this.inFlight = true
    const started = this.deps.now()
    let failed = false
    try { await this.client()!.ping() } catch { failed = true }
    finally {
      this.inFlight = false
      if (!this.stopped) {
        const roundTripMs = number(this.deps.now() - started)
        const fields: Record<string, number> = { roundTripMs, intervalDelayMs: number(intervalDelayMs) }
        try {
          const measured = this.telemetry?.sample()
          if (measured) for (const key of ['eventLoopWindowMaxMs', 'eventLoopUtilization', 'processCpuPercent'] as const) {
            if (Number.isFinite(measured[key]) && measured[key] >= 0) fields[key] = measured[key]
          }
        } catch { /* Missing local telemetry is omitted, not reported as zero. */ }
        try {
          if (failed) this.logger.warn(fields, 'Redis ping falhou')
          else if (roundTripMs > PING_WARN_MS) this.logger.warn(fields, 'Redis ping lento: %d ms', roundTripMs)
        } catch { /* Logging never changes Redis connectivity. */ }
      }
    }
  }
  stop() {
    if (this.stopped) return
    this.stopped = true
    if (this.timer) this.deps.cancel(this.timer)
    try { this.telemetry?.stop() } catch { /* Best-effort diagnostics cleanup. */ }
  }
}

let health: RedisHealthProbe | undefined
export function startRedisHealthProbe(client: () => RedisClient, logger: HealthLogger, deps?: RedisHealthDependencies) {
  if (!health?.running) health = new RedisHealthProbe(client, logger, deps)
  return health
}
export function stopRedisHealthProbe() { health?.stop(); health = undefined }
