import { createHash } from 'node:crypto'
import type { WaClient } from 'zapo-js'
import logger from '../logger'

type SdkLogger = NonNullable<ConstructorParameters<typeof WaClient>[1]>
const events: Record<string, string> = {
  'failed to decode noise frame': 'NOISE_DECODE_FAILED',
  'noise handshake failed': 'NOISE_HANDSHAKE_FAILED',
  'frame handler queue is full, resuming socket to preserve bounds': 'FRAME_QUEUE_FULL',
  'pending comms frame buffer overflow': 'PENDING_FRAMES_FULL',
  'keepalive ping failed, reconnecting socket': 'KEEPALIVE_FAILED',
  'socket open failed': 'SOCKET_OPEN_FAILED',
  'socket closed, scheduling reconnect': 'SOCKET_CLOSED',
  'comms opening websocket': 'SOCKET_OPEN_START',
  'comms socket opened, starting noise session': 'NOISE_START',
  'comms connected and noise session established': 'NOISE_READY',
}

/** Observe exact SDK events without enabling trace, raw stanzas or credentials.
 * Share a small limiter with all child loggers of this one session. */
export function transportDiagnosticLogger(base: SdkLogger, session: string, now = Date.now): SdkLogger {
  const sessionHash = createHash('sha256').update(session).digest('hex').slice(0, 16)
  const counts = new Map<string, { at: number; suppressed: number }>()
  let socketStartedAt: number | undefined
  let noiseStartedAt: number | undefined
  const observe = (message: string, context?: Readonly<Record<string, unknown>>) => {
    const event = Object.prototype.hasOwnProperty.call(events, message) ? events[message] : undefined
    if (!event) return
    const at = now(), previous = counts.get(event)
    // Update the current attempt even when its log is suppressed. Timings cover
    // scheduling as well as network/handshake work, not network latency alone.
    if (event === 'SOCKET_OPEN_START') { socketStartedAt = at; noiseStartedAt = undefined }
    if (event === 'NOISE_START') noiseStartedAt = at
    if (previous && at - previous.at < 30_000) { previous.suppressed = Math.min(previous.suppressed + 1, 2147483647); return }
    const fields: Record<string, number> = {}
    for (const key of ['pending', 'inFlight', 'currentCount', 'incomingCount', 'maxCount', 'reconnectAttempts', 'code']) {
      const value = context?.[key]
      if (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 2147483647) fields[key] = value as number
    }
    const elapsed = (start: number | undefined) => start !== undefined && Number.isSafeInteger(at - start) && at >= start && at - start <= 3600000 ? at - start : undefined
    if (['NOISE_START', 'NOISE_READY', 'SOCKET_OPEN_FAILED', 'NOISE_HANDSHAKE_FAILED'].includes(event)) {
      const socketElapsedMs = elapsed(socketStartedAt)
      if (socketElapsedMs !== undefined) fields.socketElapsedMs = socketElapsedMs
      if (event !== 'NOISE_START') {
        const noiseElapsedMs = elapsed(noiseStartedAt)
        if (noiseElapsedMs !== undefined) fields.noiseElapsedMs = noiseElapsedMs
      }
    }
    counts.set(event, { at, suppressed: 0 })
    try { logger.warn({ sessionHash, event, suppressed: previous?.suppressed || 0, ...fields }, 'ZAPO_TRANSPORT_DIAGNOSTIC') }
    catch { /* Observability must not affect the connection. */ }
  }
  const wrap = (target: SdkLogger): SdkLogger => ({
    level: target.level,
    trace: (message, context) => { observe(message, context); target.trace(message, context) },
    debug: (message, context) => { observe(message, context); target.debug(message, context) },
    info: (message, context) => { observe(message, context); target.info(message, context) },
    warn: (message, context) => { observe(message, context); target.warn(message, context) },
    error: (message, context) => { observe(message, context); target.error(message, context) },
    child: (bindings, options) => wrap(target.child(bindings, options)),
  })
  return wrap(base)
}
