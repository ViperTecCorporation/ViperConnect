import type { getConfig } from '../config'
import type { ContactSync, ContactChangesPage, ContactSyncQuery, ContactSyncRead } from './contact_sync_types'
import { SendError } from '../send_error'
import { isStorageWorker, storageOwner } from '../session_storage/routing'
import { sessionStorageRpc } from '../session_storage/rpc'
import { validateContactSyncResponse } from './contact_sync_response'

export class ContactSyncService implements ContactSync {
  constructor(private readonly loadConfig: getConfig, private readonly rpc = sessionStorageRpc) {}

  async capabilities(phone: string) {
    const config = await this.loadConfig(phone)
    const supported = config.provider === 'zapo' && config.sessionStorage?.backend === 'sqlite'
    return { schema_version: 1, provider: config.provider, storage: config.sessionStorage?.backend || 'redis',
      read: supported, delta: supported, outbound: false, outbound_cas: false,
      reason: supported ? 'contact_sync_outbound_not_supported' : config.provider !== 'zapo' ? 'contact_sync_requires_zapo' : 'contact_sync_requires_sqlite',
      limit_max: 200, cursor_ttl_seconds: 86400, history_retention_seconds: 604800,
      tombstones: 'storage_observation_only', remote_deletion_authoritative: false }
  }

  private async query<T>(phone: string, operation: string, input: unknown): Promise<T> {
    const config = await this.loadConfig(phone)
    if (config.provider !== 'zapo') throw new SendError(409, 'contact_sync_requires_zapo')
    if (config.sessionStorage?.backend !== 'sqlite') throw new SendError(501, 'contact_sync_requires_sqlite')
    if (['migrating', 'restoring', 'deleting'].includes(config.sessionStorage.state)) throw new SendError(409, 'session_storage_operation_in_progress')
    let result: unknown
    if (!isStorageWorker() || config.sessionStorage.owner !== storageOwner()) result = await this.rpc<T>(phone, config, operation, [input])
    else {
      const local = module.require('../session_storage/contact_changes_query') as typeof import('../session_storage/contact_changes_query')
      result = operation === 'query.contact-changes' ? local.queryContactChanges(phone, config, input as ContactSyncQuery)
        : local.readContactObservation(phone, config, input as string)
    }
    return validateContactSyncResponse(result, operation === 'query.contact-changes') as T
  }

  changes(phone: string, query: ContactSyncQuery): Promise<ContactChangesPage> { return this.query(phone, 'query.contact-changes', query) }
  read(phone: string, userId: string): Promise<ContactSyncRead> { return this.query(phone, 'query.contact-observation', userId) }

  async patch(phone: string): Promise<never> {
    const config = await this.loadConfig(phone)
    if (config.provider !== 'zapo') throw new SendError(409, 'contact_sync_requires_zapo')
    // A local lock/hash is not CAS against the remote WhatsApp address book.
    // Do not call contacts/import or enqueue any mutation/retry here.
    throw new SendError(501, 'contact_sync_outbound_not_supported')
  }
}
