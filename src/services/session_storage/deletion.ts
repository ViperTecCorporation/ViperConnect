import type { Config } from '../config'
import { SessionStorageError, validateSessionPhone, validateStorageDescriptor, type StorageProgress } from './types'

export interface StorageDeletionInput { phone: string; storageId: string; generation: number; confirm: true; deleteHistory: true }
export const deletionReceiptKey = (phone: string, input: Pick<StorageDeletionInput, 'storageId' | 'generation'>) => `unoapi-session-storage:deletion:${phone}:${input.storageId}:${input.generation}`
export function validateStorageDeletion(phone: string, body: unknown): StorageDeletionInput {
  validateSessionPhone(phone)
  const value = body as StorageDeletionInput
  if (!value || Object.keys(value).sort().join(',') !== 'confirm,deleteHistory,generation,phone,storageId'
    || value.phone !== phone || value.confirm !== true || value.deleteHistory !== true
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value.storageId)
    || !Number.isSafeInteger(value.generation) || value.generation < 1) throw new SessionStorageError(400, 'session_storage_delete_confirmation_required')
  return value
}

export interface StorageDeletionDependencies {
  owner: string
  read(): Promise<{ raw: string; config: Config }>
  hasClient(): boolean
  quiesce(): Promise<void>
  resume(): void
  owned<T>(run: (lease: { key: string; token: string; check(): Promise<void> }) => Promise<T>): Promise<T>
  inspect(config: Config, resuming: boolean): Promise<void>
  mark(raw: string, taskId: string, lease: { key: string; token: string }): Promise<string>
  check(raw: string, taskId: string, lease: { key: string; token: string }): Promise<void>
  erase(config: Config, check: () => Promise<void>): Promise<void>
  finish(raw: string, taskId: string, lease: { key: string; token: string }): Promise<void>
}

export function assertStorageDeletionSelection(phone: string, input: StorageDeletionInput, config: Config, owner: string, active: boolean) {
  const storage = config.sessionStorage
  if (!storage || storage.backend !== 'sqlite' || config.provider !== 'zapo' || !config.useRedis) throw new SessionStorageError(409, 'session_storage_delete_sqlite_required')
  validateStorageDescriptor(storage)
  if (storage.owner !== owner || (config.server || 'server_1') !== owner) throw new SessionStorageError(409, 'session_storage_wrong_owner')
  if (storage.storageId !== input.storageId || storage.generation !== input.generation || input.phone !== phone) throw new SessionStorageError(409, 'session_storage_generation_changed')
  if (config.mobilePrimaryDraftId || config.mobilePrimaryDeleting) throw new SessionStorageError(409, 'session_storage_delete_primary_forbidden')
  if (active || config.autoConnect !== false || config.sessionStorageUnlinked !== true || !['offline', 'deleting'].includes(storage.state)
    || storage.state === 'offline' && config.sessionStorageTaskId) throw new SessionStorageError(409, 'session_storage_delete_requires_unlinked')
}

/** Owner-local, two-phase deletion. A crash never clears the durable deleting fence. */
export async function deleteSqliteSession(phone: string, body: unknown, taskId: string, deps: StorageDeletionDependencies,
  progress: (value: StorageProgress) => Promise<void>) {
  const input = validateStorageDeletion(phone, body)
  if (!/^[a-f0-9-]{36}$/i.test(taskId)) throw new SessionStorageError(400, 'session_storage_task_invalid')
  const initial = await deps.read()
  assertStorageDeletionSelection(phone, input, initial.config, deps.owner, deps.hasClient())
  try {
    await deps.quiesce()
    return await deps.owned(async lease => {
      const current = await deps.read()
      assertStorageDeletionSelection(phone, input, current.config, deps.owner, deps.hasClient())
      if (current.raw !== initial.raw) throw new SessionStorageError(409, 'session_storage_configuration_changed')
      await lease.check()
      await deps.inspect(current.config, current.config.sessionStorage!.state === 'deleting')
      const marked = await deps.mark(current.raw, taskId, lease)
      const check = async () => { await lease.check(); await deps.check(marked, taskId, lease) }
      await progress({ phase: 'deleting' }); await check()
      await deps.erase(current.config, check)
      await progress({ phase: 'removing_registration' }); await check()
      await deps.finish(marked, taskId, lease)
      return { deleted: true, historyDeleted: true, backupsPreserved: true, mediaPreserved: true, remoteLogout: false }
    })
  } finally { deps.resume() }
}
