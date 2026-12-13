import { randomUUID } from 'node:crypto'
import Redis from 'ioredis'
import { WaAuthRedisStore } from '@zapo-js/store-redis'
import { MobileDeviceService, MobileDeviceError, MOBILE_DRAFTS_KEY } from '../mobile_device_service'
import { RegistrationVault } from './registration_vault'
import { REGISTRATION_PREFIX } from './registration_service'
import { convertWhalibmobCredentials } from './whalibmob_credentials'
import { BACKUP_MAX_RECORDS, BACKUP_DOMAINS, BACKUP_DATA_DOMAINS, BACKUP_UNO_DOMAINS, BackupMode, BackupRecord, backupRecordKey, isMobileBackupKey, validateMobileBackup, MobileBackupManifest, backupRegistration } from './backup_manifest'
import { BACKUP_MAX_BYTES, decryptMobileBackup, encryptMobileBackup, validateBackupPassword } from './backup_archive'
import { mobilePrimaryReady, mobilePrimaryServer } from './runtime_policy'
import { requestRestoredConnection } from './restored_connection'
import { mobileBackupDestinationHasKeys } from './backup_destination'
import { assertRedisManualBackup, installedBackupVersion, BACKUP_REDIS_STORE_VERSION, type BackupZapoVersion } from './backup_compatibility'

export const COMMIT_MOBILE_BACKUP = `
if redis.call('GET', KEYS[5]) ~= ARGV[5] then return 0 end
local dt = redis.call('TYPE', KEYS[1]).ok
local it = redis.call('TYPE', KEYS[4]).ok
if (dt ~= 'none' and dt ~= 'hash') or (it ~= 'none' and it ~= 'set') then return 0 end
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 or redis.call('HLEN', KEYS[1]) >= 100 then return 0 end
if redis.call('EXISTS', KEYS[2], KEYS[3]) ~= 0 then return 0 end
for i = 6, #KEYS, 2 do
  if redis.call('EXISTS', KEYS[i]) ~= 1 or redis.call('EXISTS', KEYS[i+1]) ~= 0 then return 0 end
end
local expiry = cjson.decode(ARGV[6] or '{}')
for i = 6, #KEYS, 2 do
  redis.call('RENAME', KEYS[i], KEYS[i+1])
  if expiry[KEYS[i+1]] then redis.call('PEXPIREAT', KEYS[i+1], expiry[KEYS[i+1]])
  else redis.call('PERSIST', KEYS[i+1]) end
end
redis.call('SET', KEYS[2], ARGV[3])
redis.call('SET', KEYS[3], ARGV[4])
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('SADD', KEYS[4], ARGV[1])
redis.call('PUBLISH', 'unoapi-config:update', ARGV[1])
return 1`

// One expensive encryption/import per web process. The session lock also spans replicas.
let busy = false
export async function createMobileBackupService() {
  const redisService = module.require('../redis.js') as typeof import('../redis')
  const { getConfigRedis } = module.require('../config_redis.js') as typeof import('../config_redis')
  const { ReloadAmqp } = module.require('../reload_amqp.js') as typeof import('../reload_amqp')
  const { resolveZapoRedisKeyPrefix } = module.require('../zapo/zapo_store.js') as typeof import('../zapo/zapo_store')
  const { ZAPO_REDIS_KEY_PREFIX } = module.require('../../defaults.js') as typeof import('../../defaults')
  const prefix = resolveZapoRedisKeyPrefix(ZAPO_REDIS_KEY_PREFIX)
  const drafts = new MobileDeviceService()
  const fail = (code: string, status = 409): never => { throw new MobileDeviceError(status, code) }

  async function run<T>(action: (redis: Redis, vault: RegistrationVault, version: BackupZapoVersion) => Promise<T>): Promise<T> {
    if (!mobilePrimaryReady()) return fail('mobile_registration_key_required', 503)
    const version = installedBackupVersion('mobile_backup_incompatible')
    if (busy) return fail('mobile_backup_busy')
    busy = true
    let redis: Redis | undefined
    try {
      const vault = new RegistrationVault(process.env.MOBILE_REGISTRATION_KEY || '')
      redis = new Redis(process.env.REDIS_URL || '', { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false })
      redis.on('error', () => { /* The controller returns a sanitized error, never connection credentials. */ })
      await redis.connect()
      return await action(redis, vault, version)
    } finally { redis?.disconnect(); busy = false }
  }

  async function exportSource(id: string, redis: { get(key: string): Promise<string | null> }, vault: RegistrationVault) {
    const draft = await drafts.get(id), raw = await redis.get(REGISTRATION_PREFIX + id)
    const state: any = raw && vault.open(id, raw), phone = state?.sessionPhone || state?.canonicalPhone
    if (state?.status !== 'registered' || !/^[1-9]\d{7,14}$/.test(phone || '')) return fail('mobile_registration_required')
    const config = await redisService.getConfig(phone)
    assertRedisManualBackup(config, 'mobile_backup_sqlite_requires_session_storage_endpoint')
    if (!config?.mobilePrimaryImported || config.mobilePrimaryDraftId !== id || config.server !== mobilePrimaryServer() || config.provider !== 'zapo' || !config.useRedis || config.mobilePrimaryDeleting) return fail('mobile_backup_requires_imported_redis_device')
    return { draft, state, phone, config }
  }

  async function scopedKeys(redis: Redis, phone: string, mode: BackupMode = 'credentials'): Promise<string[]> {
    const keys = new Set<string>()
    // Exact base key plus descendants; never allow a partial phone match.
    const scopes: Array<{ domain: string; keyPrefix: string; namespace?: 'uno' }> = [...BACKUP_DOMAINS, ...(mode === 'complete' ? BACKUP_DATA_DOMAINS : [])].map(domain => ({ domain, keyPrefix: prefix }))
    if (mode === 'complete') scopes.push(...BACKUP_UNO_DOMAINS.map(domain => ({ domain, keyPrefix: 'unoapi-', namespace: 'uno' as const })))
    for (const scope of scopes) {
      const base = `${scope.keyPrefix}${scope.domain}:${phone}`
      if (await redis.exists(base)) keys.add(base)
      let cursor = '0'
      do {
        const page = await redis.scan(cursor, 'MATCH', `${base}:*`, 'COUNT', 200)
        cursor = page[0]
        for (const key of page[1]) if (isMobileBackupKey(key.slice(scope.keyPrefix.length), phone, mode, scope.namespace)) keys.add(key)
        if (keys.size > BACKUP_MAX_RECORDS) return fail('mobile_backup_too_large', 413)
      } while (cursor !== '0')
    }
    return [...keys].sort()
  }

  async function lock<T>(redis: Redis, phone: string, action: (key: string, token: string, renew: () => Promise<void>) => Promise<T>): Promise<T> {
    const key = `unoapi-lease:zapo-session:${phone}`, token = randomUUID()
    if (await redis.set(key, token, 'PX', 120000, 'NX') !== 'OK') return fail('mobile_backup_waiting_disconnect')
    const renew = async () => {
      if (Number(await redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE',KEYS[1],120000) end return 0", 1, key, token)) !== 1) fail('mobile_backup_lease_lost')
    }
    try { return await action(key, token, renew) }
    finally { await redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", 1, key, token) }
  }

  return {
    // Check before accepting a background task, not only after returning 202.
    assertExportable: async (id: string) => {
      if (!mobilePrimaryReady()) return fail('mobile_registration_key_required', 503)
      installedBackupVersion('mobile_backup_incompatible')
      const source = await exportSource(id, await redisService.getRedis(), new RegistrationVault(process.env.MOBILE_REGISTRATION_KEY || ''))
      return { phone: source.phone, draftId: source.draft.id }
    },
    export: async (id: string, body: any) => {
      validateBackupPassword(body?.password)
      if (body.confirmSuspend !== true || Object.keys(body).some(key => !['password', 'confirmSuspend', 'mode'].includes(key))) return fail('mobile_backup_confirmation_required', 400)
      const mode: BackupMode = body.mode ?? 'credentials'
      if (!['credentials', 'complete'].includes(mode)) return fail('mobile_backup_mode_invalid', 400)
      return run(async (redis, vault, version) => {
        const { draft, state, phone } = await exportSource(id, redis, vault)
        // Suspension preserves webhooks and credentials; no deregister/logout is invoked.
        await redisService.setConfig(phone, { autoConnect: false })
        await new ReloadAmqp(getConfigRedis).run(phone)
        for (let attempt = 0; attempt < 50 && await redis.exists(`unoapi-lease:zapo-session:${phone}`); attempt++) await new Promise(resolve => setTimeout(resolve, 200))
        return lock(redis, phone, async (_key, _token, renew) => {
          await drafts.get(id)
          const snapshot: MobileBackupManifest = { version: 2, mode, zapo: version, redisStore: BACKUP_REDIS_STORE_VERSION, prefix, createdAt: new Date().toISOString(), device: { phone, name: draft.name, platform: draft.platform, accountType: draft.accountType }, registration: backupRegistration(state), records: [] }
          const epochKey = `mobile-primary:{v1}:companions:${id}`
          const epoch = await redis.get(epochKey)
          if (epoch) snapshot.companionEpoch = vault.open(epochKey, epoch)
          let size = 0
          for (const key of await scopedKeys(redis, phone, mode)) {
            const capturedAt = Date.now(), ttl = await redis.pttl(key)
            if (ttl === -2) continue
            const dump = await redis.dumpBuffer(key)
            if (!dump) return fail('mobile_backup_state_changed')
            const namespace = key.startsWith(prefix) ? undefined : 'uno' as const
            const record: BackupRecord = { key: key.slice(namespace ? 'unoapi-'.length : prefix.length), dump: dump.toString('base64'), ...(namespace ? { namespace } : {}), ...(ttl >= 0 ? { expiresAt: capturedAt + ttl } : {}) }
            size += record.key.length + record.dump.length
            if (size > BACKUP_MAX_BYTES / 2 - 262144) return fail('mobile_backup_too_large', 413)
            snapshot.records.push(record)
            if (snapshot.records.length % 100 === 0) await renew()
          }
          validateMobileBackup(snapshot, prefix)
          await renew()
          const latest = await redisService.getConfig(phone)
          assertRedisManualBackup(latest, 'mobile_backup_sqlite_requires_session_storage_endpoint')
          if (latest?.autoConnect !== false || latest.mobilePrimaryDraftId !== id || latest.mobilePrimaryDeleting) return fail('mobile_backup_state_changed')
          const archive = await encryptMobileBackup(snapshot, body.password)
          await renew()
          // Server checkpoint only after successful encryption, while holding socket ownership.
          const configKey = redisService.configKey(phone)
          const rawConfig = await redis.get(configKey)
          const finalConfig = rawConfig && JSON.parse(rawConfig)
          assertRedisManualBackup(finalConfig, 'mobile_backup_sqlite_requires_session_storage_endpoint')
          if (finalConfig?.autoConnect !== false || finalConfig.mobilePrimaryDraftId !== id || finalConfig.mobilePrimaryDeleting) return fail('mobile_backup_state_changed')
          const checkpoint = await redis.eval(`
            if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('GET', KEYS[2]) ~= ARGV[2] then return 0 end
            redis.call('SET', KEYS[3], ARGV[3])
            return 1`, 3, _key, configKey, `mobile-primary:{v1}:backup-completed:${phone}`, _token, rawConfig!, id)
          if (Number(checkpoint) !== 1) return fail('mobile_backup_state_changed')
          return { fileName: `dispositivo-${phone}-${Date.now()}.viperdevice`, archive, sourceSuspended: true }
        })
      })
    },
    restore: async (body: any, actor: string) => {
      if (!body || body.confirmOriginOffline !== true || Object.keys(body).some(key => !['archive', 'password', 'confirmOriginOffline'].includes(key))) return fail('mobile_restore_confirmation_required', 400)
      return run(async (redis, vault) => {
        const snapshot = await decryptMobileBackup(body.archive, body.password)
        validateMobileBackup(snapshot, prefix)
        const { phone } = snapshot.device
        const credentials = await convertWhalibmobCredentials(snapshot.registration.store, { expectedCanonicalPhone: snapshot.registration.canonicalPhone, advSecretKey: Buffer.from(snapshot.registration.advSecret, 'base64') })
        const restored = await lock(redis, phone, async (leaseKey, token, renew) => {
          if (await redisService.getConfig(phone) || (await drafts.list()).some(d => d.phone === phone) || await mobileBackupDestinationHasKeys(redis, prefix, phone, renew)) return fail('mobile_restore_destination_exists')
          const id = randomUUID(), stage = `mobile_backup_stage:${id.replace(/-/g, '')}:`, staged: string[] = []
          try {
            const records = snapshot.records.filter(record => record.expiresAt === undefined || record.expiresAt > Date.now())
            for (const record of records) {
              const key = stage + backupRecordKey(record, prefix)
              await redis.restore(key, 300000, Buffer.from(record.dump, 'base64'))
              staged.push(key)
              if (staged.length % 100 === 0) await renew()
            }
            const auth = await new WaAuthRedisStore({ redis, keyPrefix: stage + prefix, sessionId: phone }).load()
            if (!auth || auth.meJid !== credentials.meJid || auth.deviceInfo?.os !== credentials.deviceInfo?.os || auth.deviceInfo?.business !== credentials.deviceInfo?.business || !Buffer.from(auth.noiseKeyPair.pubKey).equals(Buffer.from(credentials.noiseKeyPair.pubKey)) || !Buffer.from(auth.registrationInfo.identityKeyPair.pubKey).equals(Buffer.from(credentials.registrationInfo.identityKeyPair.pubKey))) return fail('mobile_backup_identity_mismatch', 400)
            const draft = { ...snapshot.device, id, connectionMode: 'mobile_primary', state: 'draft', createdAt: new Date().toISOString(), createdBy: actor }
            const config = { provider: 'zapo', server: mobilePrimaryServer(), name: draft.name, useRedis: true, useS3: true, autoConnect: true, markOnlineOnConnect: false, webhooks: [], mobilePrimaryDraftId: id, mobilePrimaryImported: true }
            const keys = [MOBILE_DRAFTS_KEY, REGISTRATION_PREFIX + id, redisService.configKey(phone), redisService.sessionPhoneIndexKey(), leaseKey, ...records.flatMap(record => [stage + backupRecordKey(record, prefix), backupRecordKey(record, prefix)])]
            if (snapshot.companionEpoch) {
              const epochKey = `mobile-primary:{v1}:companions:${id}`, stagingKey = stage + 'companions'
              await redis.set(stagingKey, vault.seal(epochKey, snapshot.companionEpoch), 'EX', 300)
              staged.push(stagingKey)
              keys.push(stagingKey, epochKey)
            }
            await renew()
            const expiry = Object.fromEntries(records.filter(record => record.expiresAt !== undefined).map(record => [backupRecordKey(record, prefix), record.expiresAt]))
            const result = await redis.eval(COMMIT_MOBILE_BACKUP, keys.length, ...keys, phone, JSON.stringify(draft), vault.seal(id, backupRegistration(snapshot.registration)), JSON.stringify(config), token, JSON.stringify(expiry))
            if (Number(result) !== 1) return fail('mobile_restore_destination_exists')
            return { device: draft, restored: true }
          } finally {
            // Only random staging keys from this import; renamed live keys are never touched.
            for (let offset = 0; offset < staged.length; offset += 100) await redis.del(...staged.slice(offset, offset + 100))
          }
        })
        return { ...restored, ...await requestRestoredConnection(phone, phone => new ReloadAmqp(getConfigRedis).run(phone)) }
      })
    },
  }
}
