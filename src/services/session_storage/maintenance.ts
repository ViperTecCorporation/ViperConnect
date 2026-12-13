import type { Config } from '../config'
import { openSessionDatabase, type SessionDatabase, type SqlitePrunePass } from './database'
import { pruneSqliteNativeMailboxPass } from './native_backend'
import { assertLocalStorageOwner, isSqliteSession } from './routing'
import { SessionStorageError, validateSessionPhone } from './types'

export interface SqliteMaintenanceResult {
  at: number; deletedCompatibility: number; deletedNative: number; totalDeleted: number
  rowBudget: number; budgetReached: boolean; freedPages: number
  candidateBudget?: number; examinedCompatibility?: number; examinedNative?: number; totalExamined?: number; candidateBudgetReached?: boolean
  fileShrunk: false; authCryptoPreserved: true; tombstonesPreserved: true
}
const nextNativeFirst = new WeakMap<SessionDatabase, { generation: number; nativeFirst: boolean }>()

/** One bounded owner-local pass. No socket, Redis source deletion, VACUUM or auth pruning. */
export function maintainSessionSqlite(phone: string, config: Config, options: { now?: number; rowBudget?: number } = {}): SqliteMaintenanceResult {
  validateSessionPhone(phone); assertLocalStorageOwner(config)
  if (!isSqliteSession(config) || !['active', 'offline'].includes(config.sessionStorage!.state)) throw new SessionStorageError(409, 'session_storage_maintenance_requires_sqlite')
  const now = options.now ?? Date.now(), budget = options.rowBudget ?? 500
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isInteger(budget) || budget < 1 || budget > 1000) throw new SessionStorageError(400, 'session_storage_prune_limit_invalid')
  const db = openSessionDatabase(phone, config)
  const generation = config.sessionStorage!.generation
  const previous = nextNativeFirst.get(db), nativeFirst = previous?.generation === generation && previous.nativeFirst
  let compatibility: SqlitePrunePass = { deleted: 0, examined: 0, budgetReached: false }, native = { ...compatibility }
  // Both backlogs receive scan credits, including a budget of one (alternate
  // first priority). Unused credits transfer by EXAMINED rows, never deletions.
  const firstBudget = Math.ceil(budget / 2)
  if (nativeFirst) {
    native = pruneSqliteNativeMailboxPass(phone, config, now, firstBudget)
    const remaining = Math.min(budget - native.examined, budget - native.deleted)
    if (remaining > 0) compatibility = db.pruneExpiredPass(now, remaining, phone, generation)
  } else {
    compatibility = db.pruneExpiredPass(now, firstBudget, phone, generation)
    if (compatibility.examined < budget) native = pruneSqliteNativeMailboxPass(phone, config, now, budget - compatibility.examined)
  }
  const deletedCompatibility = compatibility.deleted, deletedNative = native.deleted, totalExamined = compatibility.examined + native.examined
  const result: SqliteMaintenanceResult = { at: now, deletedCompatibility, deletedNative, totalDeleted: deletedCompatibility + deletedNative,
    rowBudget: budget, budgetReached: deletedCompatibility + deletedNative === budget,
    candidateBudget: budget, examinedCompatibility: compatibility.examined, examinedNative: native.examined, totalExamined, candidateBudgetReached: totalExamined === budget,
    freedPages: Number(db.get('PRAGMA freelist_count')?.freelist_count || 0), fileShrunk: false, authCryptoPreserved: true, tombstonesPreserved: true }
  db.run("INSERT INTO uno_storage_meta(key,value) VALUES('maintenance_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify(result)])
  nextNativeFirst.set(db, { generation, nativeFirst: !nativeFirst })
  return result
}
