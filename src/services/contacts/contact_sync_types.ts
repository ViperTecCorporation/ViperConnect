export type ContactSyncQuery = { cursor?: string; limit?: number }
export type ContactSyncItem = {
  user_id: string; version: string; deleted: boolean; last_updated_ms: number
  phone_number?: string; provider_phone_number?: string; display_name?: string; push_name?: string; username?: string
}
export type ContactChangesPage = { schema_version: 1; session_id: string; contacts: ContactSyncItem[]; next_cursor: string; has_more: boolean }
export type ContactSyncRead = { schema_version: 1; session_id: string; contact: ContactSyncItem }
export interface ContactSync {
  capabilities(phone: string): Promise<Record<string, unknown>>
  changes(phone: string, query: ContactSyncQuery): Promise<ContactChangesPage>
  read(phone: string, userId: string): Promise<ContactSyncRead>
  patch(phone: string): Promise<never>
}
