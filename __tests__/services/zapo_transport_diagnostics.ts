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
