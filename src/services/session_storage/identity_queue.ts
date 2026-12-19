import { UNOAPI_QUEUE_NAME } from '../../defaults'
import { SendError } from '../send_error'

// Only bounded, local identity reads. Media/network work and every mutation
// remain on the original serial queue; this is not a second writer.
const operations = new Set([
  'query.contact', 'data.getPnForLid', 'data.getLidForPn', 'data.getContactInfo',
  'data.getContactName', 'data.getJid', 'data.loadUnoId', 'data.loadProviderId',
  'data.loadMediaPayload', 'data.getImageUrl',
  'data.loadMessageAutomation',
])

export const isIdentityRead = (operation: unknown): boolean => typeof operation === 'string' && operations.has(operation)

export function sessionStorageQueue(owner: string, identity = false): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(owner)) throw new SendError(400, 'session_storage_invalid_owner')
  return `${UNOAPI_QUEUE_NAME}.session-storage.${owner}${identity ? '.identity' : ''}`
}
