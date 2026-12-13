import { isZapoOwnershipConflict } from './zapo_reconnect_policy'

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN',
  'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EPIPE',
])

/** Only known transport failures may retain an initially failed managed client. */
export const isRetryableZapoStartupFailure = (error: unknown): boolean => {
  if (isZapoOwnershipConflict(error)) return true
  if (!(error instanceof Error)) return false
  // Application/capability/storage errors must not become transport retries.
  if ('title' in error || 'status' in error) return false
  if (/^comms connection timeout after \d+ms$/.test(error.message)
    || error.message === 'zapo_connection_prompt_timeout') return true
  const seen = new Set<unknown>()
  let cause: unknown = error
  for (let depth = 0; depth < 4 && cause instanceof Error && !seen.has(cause); depth++) {
    seen.add(cause)
    if (TRANSIENT_NETWORK_CODES.has(`${(cause as NodeJS.ErrnoException).code || ''}`)) return true
    cause = (cause as Error & { cause?: unknown }).cause
  }
  return false
}
