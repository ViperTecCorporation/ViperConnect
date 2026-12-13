import logger from '../../src/services/logger'
import { transportDiagnosticLogger } from '../../src/services/zapo/zapo_transport_diagnostics'

jest.mock('../../src/services/logger', () => ({ __esModule: true, default: { warn: jest.fn() } }))
function base() {
  const log: any = { level: 'error' }
  for (const name of ['trace', 'debug', 'info', 'warn', 'error']) log[name] = jest.fn()
  log.child = jest.fn(() => log)
  return log
}
beforeEach(() => jest.clearAllMocks())

test('exact allowlist, bounded numeric fields and session hash; never forward sensitive context', () => {
  const original = base(), wrapped = transportDiagnosticLogger(original, '999123456789')
  wrapped.warn('frame handler queue is full, resuming socket to preserve bounds', { pending: 4096, message: 'secret', token: 'secret', stanza: 'secret', code: -5, inFlight: Infinity })
  expect(logger.warn).toHaveBeenCalledTimes(1)
  expect(logger.warn).toHaveBeenCalledWith({ sessionHash: expect.stringMatching(/^[a-f0-9]{16}$/), event: 'FRAME_QUEUE_FULL', suppressed: 0, pending: 4096 }, 'ZAPO_TRANSPORT_DIAGNOSTIC')
  expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toMatch(/secret|999123456789/)
  expect(original.warn).toHaveBeenCalledTimes(1)
  wrapped.warn('unreviewed SDK event', { anything: true })
  expect(logger.warn).toHaveBeenCalledTimes(1)
})

test('shares the 30-second event limiter with children, not with other sessions', () => {
  let at = 0
  const wrapped = transportDiagnosticLogger(base(), '999123456789', () => at)
  wrapped.warn('noise handshake failed')
  for (let i = 0; i < 1000; i++) wrapped.child({ arbitrary: 'secret' }).error('noise handshake failed')
  expect(logger.warn).toHaveBeenCalledTimes(1)
  at = 30000
  wrapped.error('noise handshake failed')
  expect(logger.warn).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'NOISE_HANDSHAKE_FAILED', suppressed: 1000 }), 'ZAPO_TRANSPORT_DIAGNOSTIC')
  transportDiagnosticLogger(base(), '999123456788', () => at).error('noise handshake failed')
  expect(logger.warn).toHaveBeenCalledTimes(3)
})

test('a diagnostic sink failure does not interrupt the original SDK logger', () => {
  const original = base(), wrapped = transportDiagnosticLogger(original, '999123456789')
  ;(logger.warn as jest.Mock).mockImplementationOnce(() => { throw new Error('diagnostic unavailable') })
  expect(() => wrapped.info('socket closed, scheduling reconnect', { code: 1006 })).not.toThrow()
  expect(original.info).toHaveBeenCalledTimes(1)
})

test('observes connection stages across child loggers without raw handshake context', () => {
  let at = 0
  const original = base(), wrapped = transportDiagnosticLogger(original, '999123456789', () => at)
  wrapped.debug('comms opening websocket', { url: 'secret', token: 'secret' })
  at = 120
  wrapped.child({ credentials: 'secret' }).debug('comms socket opened, starting noise session')
  at = 350
  wrapped.debug('comms connected and noise session established', { privateKey: 'secret' })
  expect(logger.warn).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'NOISE_READY', socketElapsedMs: 350, noiseElapsedMs: 230 }), 'ZAPO_TRANSPORT_DIAGNOSTIC')
  expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toMatch(/secret|999123456789|privateKey|credentials|url/)
  expect(original.debug).toHaveBeenCalledTimes(3)
})

test('a suppressed new attempt resets stage timings and never attributes an old Noise stage', () => {
  let at = 0
  const wrapped = transportDiagnosticLogger(base(), '999123456789', () => at)
  wrapped.debug('comms opening websocket')
  at = 100
  wrapped.debug('comms socket opened, starting noise session')
  at = 1000
  wrapped.debug('comms opening websocket')
  at = 1100
  wrapped.warn('socket open failed', { message: 'secret' })
  expect(logger.warn).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'SOCKET_OPEN_FAILED', socketElapsedMs: 100 }), 'ZAPO_TRANSPORT_DIAGNOSTIC')
  expect((logger.warn as jest.Mock).mock.calls.at(-1)[0]).not.toHaveProperty('noiseElapsedMs')
})

test('missing or invalid clock intervals never manufacture elapsed times', () => {
  let at = 50
  const wrapped = transportDiagnosticLogger(base(), '999123456789', () => at)
  wrapped.debug('comms connected and noise session established')
  expect((logger.warn as jest.Mock).mock.calls.at(-1)[0]).not.toHaveProperty('socketElapsedMs')
  wrapped.debug('comms opening websocket')
  at = 40
  wrapped.debug('comms socket opened, starting noise session')
  expect((logger.warn as jest.Mock).mock.calls.at(-1)[0]).not.toHaveProperty('socketElapsedMs')
  at = 3600051
  wrapped.debug('comms connected and noise session established')
  expect((logger.warn as jest.Mock).mock.calls.at(-1)[0]).not.toHaveProperty('socketElapsedMs')
})
