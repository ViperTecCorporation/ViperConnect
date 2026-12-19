import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { MobileDeviceError } from '../mobile_device_service'

// Audited package pairs, not a blanket semver promise for encrypted state.
export type BackupZapoVersion = '1.9.0' | '1.11.0' | '1.12.0' | '1.12.1' | '1.12.2' | '1.13.0' | '1.14.0'
export type BackupRedisStoreVersion = '1.3.0' | '1.4.0' | '1.5.0'
export const BACKUP_REDIS_STORE_VERSION = '1.5.0' as const
export const isBackupZapoVersion = (value: unknown): value is BackupZapoVersion =>
  ['1.9.0', '1.11.0', '1.12.0', '1.12.1', '1.12.2', '1.13.0', '1.14.0'].includes(value as string)

export const isBackupVersionPair = (zapo: unknown, redisStore: unknown): boolean =>
  isBackupZapoVersion(zapo) && redisStore === (zapo === '1.14.0' ? '1.5.0' : zapo === '1.13.0' ? '1.4.0' : '1.3.0')

export function validateBackupRuntime(zapo: unknown, redisStore: unknown, code: string): BackupZapoVersion {
  if (zapo !== '1.14.0' || redisStore !== BACKUP_REDIS_STORE_VERSION) throw new MobileDeviceError(400, code)
  return zapo
}

export function installedBackupVersion(code: string): BackupZapoVersion {
  return validateBackupRuntime(JSON.parse(readFileSync(require.resolve('zapo-js/package.json'), 'utf8')).version,
    JSON.parse(readFileSync(join(dirname(require.resolve('@zapo-js/store-redis')), '../package.json'), 'utf8')).version, code)
}

/** The legacy Redis-DUMP format must never read stale Redis copies of a SQLite session. */
export function assertRedisManualBackup(config: any, code: string): void {
  if (config?.sessionStorage?.backend === 'sqlite') throw new MobileDeviceError(409, code)
  if (config?.sessionStorage && ['migrating', 'restoring', 'deleting'].includes(config.sessionStorage.state)) throw new MobileDeviceError(409, 'session_storage_operation_in_progress')
}
