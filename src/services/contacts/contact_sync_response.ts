import { SendError } from '../send_error'
import type { ContactChangesPage, ContactSyncItem, ContactSyncRead } from './contact_sync_types'

const invalid = (): never => { throw new SendError(503, 'contact_sync_response_invalid') }
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const contact = (value: any): ContactSyncItem => {
  if (!value || !/^\d{1,30}@lid$/.test(value.user_id) || !text(value.version, 256)
    || typeof value.deleted !== 'boolean' || !Number.isSafeInteger(value.last_updated_ms) || value.last_updated_ms < 0) return invalid()
  const item: ContactSyncItem = { user_id: value.user_id, version: value.version, deleted: value.deleted, last_updated_ms: value.last_updated_ms }
  for (const key of ['phone_number', 'provider_phone_number'] as const) {
    if (value[key] === undefined) continue
    if (typeof value[key] !== 'string' || !/^\d{7,15}$/.test(value[key])) return invalid()
    item[key] = value[key]
  }
  for (const key of ['display_name', 'push_name', 'username'] as const) {
    if (value[key] === undefined) continue
    if (!text(value[key], key === 'username' ? 64 : 256)) return invalid()
    item[key] = value[key]
  }
  return item
}

/** RPC timeouts, old workers and malformed payloads are not empty success.
 * Whitelist DTO fields so SDK/private metadata cannot leak across this API. */
export function validateContactSyncResponse(value: any, changes: boolean): ContactChangesPage | ContactSyncRead {
  if (!value || value.schema_version !== 1 || !text(value.session_id, 128)) return invalid()
  const common = { schema_version: 1 as const, session_id: value.session_id }
  if (changes) {
    if (!Array.isArray(value.contacts) || value.contacts.length > 200 || typeof value.has_more !== 'boolean'
      || !text(value.next_cursor, 2048)) return invalid()
    return { ...common, contacts: value.contacts.map(contact), has_more: value.has_more, next_cursor: value.next_cursor }
  }
  const item = contact(value.contact)
  if (item.deleted) return invalid()
  return { ...common, contact: item }
}
