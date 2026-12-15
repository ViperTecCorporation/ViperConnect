import type { Config } from '../config'
import { SESSION_CONFIG_JSON_LUA } from '../session_config_json'
import { configs } from '../config'
import { clients } from '../client'
import { stores } from '../store'
import { dataStores } from '../data_store'
import { mediaStores } from '../media_store'
import { getRedis, configKey, sessionPhoneIndexKey } from '../redis'
import { RedisLease } from '../redis_lease'
import { SESSION_EVENT_LUA, SESSION_WEBHOOK_KEYS, sessionEvent } from '../session_webhook_store'
import { storageOwner, assertLocalStorageOwner } from './routing'
import { requireStorageVolume, storageRoot } from './capability'
import { beginSessionStorageQuiesce, endSessionStorageQuiesce, waitSessionStorageIdle } from './activity'
import { deleteSqliteSession, deletionReceiptKey, validateStorageDeletion } from './deletion'
import { inspectDeletionFiles, eraseDeletionFiles } from './deletion_files'
import { closeSessionDatabase, getSessionSqlitePath } from './database'
import { SessionStorageError, type StorageProgress } from './types'

export const MARK_STORAGE_DELETING_LUA = `
${SESSION_CONFIG_JSON_LUA}
if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2] or redis.call('GET',KEYS[3])~=ARGV[3] or redis.call('EXISTS',KEYS[4])==1 then return 0 end
local cfg=cjson.decode(ARGV[1]); local s=cfg.sessionStorage
if not s or s.backend~='sqlite' or cfg.provider~='zapo' or cfg.autoConnect~=false or cfg.sessionStorageUnlinked~=true or (type(cfg.mobilePrimaryDraftId)=='string' and cfg.mobilePrimaryDraftId~='') or cfg.mobilePrimaryDeleting==true then return 0 end
if s.state=='deleting' then
 local raw=redis.call('GET',KEYS[5]); if not raw then return 0 end
 local receipt=cjson.decode(raw)
 if receipt.state~='deleting' or receipt.storageId~=s.storageId or receipt.generation~=s.generation then return 0 end
elseif s.state~='offline' or cfg.sessionStorageTaskId then return 0 end
s.state='deleting'; cfg.sessionStorageTaskId=ARGV[2]
local marked=encode_session_config(cfg)
redis.call('SET',KEYS[1],marked); redis.call('SET',KEYS[5],ARGV[4]); redis.call('PUBLISH','unoapi-config:update',ARGV[5]); return marked`

export const CHECK_STORAGE_DELETION_LUA = `
if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2] or redis.call('GET',KEYS[3])~=ARGV[3] then return 0 end
local raw=redis.call('GET',KEYS[4]); if not raw or cjson.decode(raw).taskId~=ARGV[2] then return 0 end
return 1`

// Reuse the existing atomic removed-event, destination and assignment cleanup.
// All fences are checked before ANY audit/index/config mutation.
export const FINISH_STORAGE_DELETION_LUA = `
if redis.call('GET',KEYS[5])~=ARGV[10] or redis.call('GET',KEYS[9])~=ARGV[11] or redis.call('GET',KEYS[10])~=ARGV[12] then return 0 end
local receiptRaw=redis.call('GET',KEYS[11]); if not receiptRaw or cjson.decode(receiptRaw).taskId~=ARGV[11] then return 0 end
local previous=cjson.decode(ARGV[10])
local function removeEvent()
${SESSION_EVENT_LUA}
end
local result=removeEvent()
if result~=1 then return 0 end
redis.call('DEL',KEYS[12])
if previous.authToken and previous.authToken~='' then redis.call('SREM',KEYS[13],previous.authToken) end
redis.call('SET',KEYS[11],ARGV[13]); redis.call('PUBLISH','unoapi-config:update',ARGV[2]); return 1`

export async function runStorageDeletion(phone: string, supplied: Config, body: unknown, taskId: string, progress: (value: StorageProgress) => Promise<void>) {
  const input = validateStorageDeletion(phone, body), redis = await getRedis(), owner = storageOwner()
  assertLocalStorageOwner(supplied); requireStorageVolume()
  const receiptKey = deletionReceiptKey(phone, input), taskKey = `unoapi-session-storage:task:lock:${phone}`
  const read = async () => {
    const raw = await redis.get(configKey(phone))
    if (!raw) throw new SessionStorageError(404, 'session_storage_session_not_found')
    return { raw, config: { ...supplied, ...JSON.parse(raw), baseStore: storageRoot() } as Config }
  }
  const invalidate = () => { configs.delete(phone); stores.delete(phone); dataStores.delete(phone); mediaStores.delete(phone) }
  return deleteSqliteSession(phone, input, taskId, {
    owner, read, hasClient: () => clients.has(phone),
    quiesce: async () => { beginSessionStorageQuiesce(phone); await waitSessionStorageIdle(phone) },
    resume: () => { invalidate(); endSessionStorageQuiesce(phone) },
    owned: async run => {
      const lease = new RedisLease(`zapo-session:${phone}`, 120000)
      if (!await lease.acquire()) throw new SessionStorageError(409, 'session_storage_waiting_disconnect')
      let lost = false
      const timer = setInterval(() => { void lease.renew().then(ok => { if (!ok) lost = true }, () => { lost = true }) }, 15000); timer.unref?.()
      try { return await run({ ...lease.ownership(), check: async () => { if (lost || !await lease.renew()) throw new SessionStorageError(409, 'session_storage_lease_lost') } }) }
      finally { clearInterval(timer); await lease.release() }
    },
    inspect: async (config, resuming) => {
      const { zapoStoreRegistry } = module.require('../zapo/zapo_store_registry') as typeof import('../zapo/zapo_store_registry')
      await zapoStoreRegistry.release(config)
      closeSessionDatabase(getSessionSqlitePath(phone, config))
      await inspectDeletionFiles(phone, config, resuming)
    },
    mark: async (raw, id, lease) => {
      const receipt = { state: 'deleting', phone, storageId: input.storageId, generation: input.generation, taskId: id, owner, updatedAt: Date.now() }
      const result = await redis.eval(MARK_STORAGE_DELETING_LUA, { keys: [configKey(phone), taskKey, lease.key, `unoapi-session-storage:backup-scheduler-lock:${phone}`, receiptKey], arguments: [raw, id, lease.token, JSON.stringify(receipt), phone] })
      if (typeof result !== 'string' || !result) throw new SessionStorageError(409, 'session_storage_delete_conflict')
      const current = await read(); configs.set(phone, current.config)
      return result
    },
    check: async (raw, id, lease) => {
      if (clients.has(phone) || Number(await redis.eval(CHECK_STORAGE_DELETION_LUA, { keys: [configKey(phone), taskKey, lease.key, receiptKey], arguments: [raw, id, lease.token] })) !== 1) throw new SessionStorageError(409, 'session_storage_delete_conflict')
    },
    erase: (config, check) => eraseDeletionFiles(phone, config, check),
    finish: async (raw, id, lease) => {
      const { destinations, states, outbox, heartbeat } = SESSION_WEBHOOK_KEYS
      const event = sessionEvent(phone, 'removed', { reason: 'session_sqlite_deleted', intentional: true, reconnect_expected: false, requires_pairing: true })
      const receipt = { state: 'ready', phone, storageId: input.storageId, generation: input.generation, taskId: id, owner, updatedAt: Date.now() }
      const result = await redis.eval(FINISH_STORAGE_DELETION_LUA, {
        keys: [destinations, states, outbox, heartbeat, configKey(phone), sessionPhoneIndexKey(), 'manager-identity:{v1}:assignments', 'manager-identity:{v1}:history', taskKey, lease.key, receiptKey, `unoapi-status:${phone}`, 'unoapi-config:auth-token-index'],
        arguments: ['remove', phone, JSON.stringify(event), '', String(Date.parse(event.occurred_at)), 'remove_assignment', '', '', '', raw, id, lease.token, JSON.stringify(receipt)],
      })
      if (Number(result) !== 1) throw new SessionStorageError(409, 'session_storage_delete_conflict')
    },
  }, progress)
}
