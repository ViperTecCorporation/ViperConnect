import { SendError } from '../../src/services/send_error'
import { isRetryableZapoStartupFailure } from '../../src/services/zapo/zapo_startup_recovery'

describe('Zapo initial recovery classification', () => {
  test.each([
    new Error('comms connection timeout after 10000ms'),
    new Error('zapo_connection_prompt_timeout'),
    Object.assign(new Error('network'), { code: 'ECONNRESET' }),
    Object.assign(new Error('wrapped'), { cause: Object.assign(new Error('network'), { code: 'EAI_AGAIN' }) }),
    new SendError(409, 'zapo_session_owned_by_another_worker: synthetic'),
  ])('allows only an identified transient failure: %s', error => {
    expect(isRetryableZapoStartupFailure(error)).toBe(true)
  })

  test.each([
    null, 'ECONNRESET', new Error('generic failure'),
    new Error('zapo_operation_cancelled'),
    Object.assign(new Error('invalid certificate'), { code: 'CERT_HAS_EXPIRED' }),
    new SendError(409, 'session_storage_generation_changed'),
    new SendError(409, 'session_storage_session_suspended'),
    new SendError(503, 'provider_failure'),
    Object.assign(new SendError(409, 'application_error'), { cause: Object.assign(new Error('network'), { code: 'ECONNRESET' }) }),
  ])('does not retry cancellation, config, capability or an unknown failure: %s', error => {
    expect(isRetryableZapoStartupFailure(error)).toBe(false)
  })

  test('bounds nested and circular causes', () => {
    const error = new Error('wrapper') as Error & { cause?: unknown }
    error.cause = error
    expect(isRetryableZapoStartupFailure(error)).toBe(false)
  })
})
