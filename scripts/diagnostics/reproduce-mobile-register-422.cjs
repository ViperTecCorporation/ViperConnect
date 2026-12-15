// Regression proof for the previously reproduced failure. No real session writes.
// Requires running lab Valkey for optional read-only Lua proof; all controller
// storage, reload and RPC dependencies are replaced before loading the source.
const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const Module = require('node:module')
require('ts-node/register/transpile-only')
const root = path.resolve(__dirname, '../..')
let saved, writes = 0, reloads = 0, provisions = 0
const redis = {
  getConfig: async () => saved,
  getPhoneByBusinessAccountId: async () => undefined,
  getPhoneByPhoneNumberId: async () => undefined,
  setConfig: async (_phone, patch) => { writes++; saved = { ...saved, ...patch } },
}
const log = { debug() {}, info() {}, warn() {}, error() {} }
const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain)
  if (resolved === path.join(root, 'src/services/redis.ts')) return redis
  if (resolved === path.join(root, 'src/services/logger.ts')) return { __esModule: true, default: log }
  if (resolved === path.join(root, 'src/services/session_storage/rpc.ts')) return {
    sessionStorageRpc: async () => { provisions++; throw new Error('Unexpected provisioning of an existing session') },
  }
  return originalLoad.apply(this, arguments)
}
const lua = value => JSON.parse(execFileSync('docker', ['exec', 'viperconnect-mobile-lab-redis-1', 'redis-cli', '--raw',
  'EVAL_RO', 'return cjson.encode(cjson.decode(ARGV[1]))', '0', JSON.stringify(value)], { encoding: 'utf8' }).trim())
// Run the exact application scripts with a local redis.call shadow. Real Redis
// commands are never reached; EVAL_RO additionally prohibits database writes.
const provisionLua = (script, args, initialRaw = args[0]) => {
  const sandbox = `local raw=ARGV[#ARGV]
local redis={call=function(command,key,value)
  if command=='GET' then return raw end
  if command=='SET' then raw=value; return 'OK' end
  if command=='PUBLISH' then return 0 end
  error('Unexpected command')
end}
local function run() ${script} end
local result=run(); return cjson.encode({result=result,raw=raw})`
  return JSON.parse(execFileSync('docker', ['exec', 'viperconnect-mobile-lab-redis-1', 'redis-cli', '--raw',
    'EVAL_RO', sandbox, '0', ...args, initialRaw], { encoding: 'utf8' }).trim())
}

async function main() {
  const { RegistrationController } = require('../../src/controllers/registration_controller')
  const { defaultConfig } = require('../../src/services/config')
  const { localizeApiError } = require('../../src/services/api_error_localization')
  const { mergeMobileWebhooks } = require('../../src/services/mobile_primary/integration_policy')
  const { RECORD_PROVISION_LUA, CONFIRM_PROVISION_LUA } = require('../../src/services/session_storage/provisioning')
  const { STORAGE_CAS_LUA } = require('../../src/services/session_storage/catalog')
  assert(RECORD_PROVISION_LUA.includes('cjson.decode(ARGV[1])') && RECORD_PROVISION_LUA.includes('cjson.encode(cfg)'))
  assert(CONFIRM_PROVISION_LUA.includes('cjson.decode(ARGV[1])') && CONFIRM_PROVISION_LUA.includes('cjson.encode(cfg)'))
  const emptyAfterLua = lua({ webhooks: [] }).webhooks
  assert.deepEqual(emptyAfterLua, {})
  const attempt = '12345678-1234-4234-8234-123456789abc'
  const initial = JSON.stringify({ provider: 'zapo', server: 'synthetic', autoConnect: false, webhooks: [],
    mobilePrimaryDraftId: 'synthetic', sessionStorageProvisionPending: { id: attempt, autoConnect: true } })
  const record = provisionLua(RECORD_PROVISION_LUA, [initial, attempt, 'synthetic', JSON.stringify({ id: attempt, backend: 'redis', owner: 'synthetic', generation: 0 }), 'synthetic'])
  assert.equal(record.result, 1); assert.deepEqual(JSON.parse(record.raw).webhooks, [])
  const confirm = provisionLua(CONFIRM_PROVISION_LUA, [record.raw, attempt, 'synthetic', 'synthetic'])
  assert.equal(confirm.result, 1); assert.deepEqual(JSON.parse(confirm.raw).webhooks, [])
  assert.equal(JSON.parse(confirm.raw).autoConnect, true)
  const staleRecord = provisionLua(RECORD_PROVISION_LUA, [initial, 'another-attempt', 'synthetic', '{}', 'synthetic'])
  assert.equal(staleRecord.result, 0); assert.equal(staleRecord.raw, initial)
  const wrongOwner = provisionLua(CONFIRM_PROVISION_LUA, [record.raw, attempt, 'another-owner', 'synthetic'])
  assert.equal(wrongOwner.result, 0); assert.equal(wrongOwner.raw, record.raw)
  const descriptor = { backend: 'sqlite', storageId: attempt, owner: 'synthetic', generation: 1, state: 'offline' }
  const catalog = provisionLua(STORAGE_CAS_LUA, ['0', 'redis', JSON.stringify(descriptor), '', '', '', 'synthetic', attempt], initial)
  assert.equal(catalog.result, 1); assert.deepEqual(JSON.parse(catalog.raw).webhooks, [])
  assert.deepEqual(JSON.parse(catalog.raw).sessionStorage, descriptor)
  const wrongGeneration = provisionLua(STORAGE_CAS_LUA, ['9', 'redis', JSON.stringify(descriptor), '', '', '', 'synthetic', attempt], initial)
  assert.equal(wrongGeneration.result, 0); assert.equal(wrongGeneration.raw, initial)
  assert.deepEqual(mergeMobileWebhooks(emptyAfterLua, [{ id: 'default', urlAbsolute: 'https://example.test/hook' }]), [{ id: 'default', urlAbsolute: 'https://example.test/hook' }])
  assert.throws(() => mergeMobileWebhooks({ unexpected: 'do not erase' }, [{ id: 'default', urlAbsolute: 'https://example.test/hook' }]), /session_webhooks_invalid/)
  const rows = []
  for (const defaultBackend of ['redis', 'sqlite']) {
    for (const backend of ['redis', 'sqlite']) {
      for (const scenario of ['primary_valid_array', 'primary_lua_empty_object', 'traditional_lua_empty_object']) {
        const primary = scenario.startsWith('primary')
        saved = { provider: 'zapo', server: 'synthetic', autoConnect: true, connectionType: 'qrcode', zapoWebClientProfile: 'default',
          webhooks: scenario === 'primary_valid_array' ? [] : emptyAfterLua,
          ...(primary ? { mobilePrimaryDraftId: 'synthetic-draft', mobilePrimaryImported: true } : {}),
          ...(backend === 'sqlite' ? { sessionStorage: { backend, storageId: '12345678-1234-4234-8234-123456789abc', owner: 'synthetic', generation: 1, state: 'active' } } : {}) }
        const before = JSON.stringify(saved)
        writes = 0; reloads = 0; provisions = 0
        process.env.SESSION_STORAGE_DEFAULT = defaultBackend
        const getConfig = async () => ({ ...defaultConfig, ...saved, webhooks: Array.isArray(saved.webhooks) ? saved.webhooks : [], useRedis: true, useS3: true })
        const controller = new RegistrationController(getConfig, { run: async () => { reloads++ } }, { run: async () => { throw new Error('Logout forbidden') } })
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.original = body; this.body = this.statusCode >= 400 ? localizeApiError(body) : body; return this } }
        await controller.register({ params: { phone: '5511000000000' }, body: { autoConnect: true, connectionType: 'qrcode',
          webhooks: [{ id: 'default', urlAbsolute: 'https://example.test/hook' }], useRedis: true, useS3: true }, headers: {}, query: {} }, res)
        assert.equal(res.statusCode, 200)
        assert.equal(provisions, 0)
        const previous = JSON.parse(before)
        assert.equal(saved.mobilePrimaryDraftId, previous.mobilePrimaryDraftId)
        assert.deepEqual(saved.sessionStorage, previous.sessionStorage)
        assert.deepEqual(saved.webhooks, [{ id: 'default', urlAbsolute: 'https://example.test/hook' }])
        assert.equal(reloads, 0)
        rows.push({ defaultBackend, backend, scenario, upstreamStatus: res.statusCode, configWrites: writes, reloads, provisions,
          legacyEmptyObjectRecovered: scenario === 'primary_lua_empty_object' })
      }
    }
  }
  console.log(JSON.stringify({ diagnosticOnly: true, lua: 'EVAL_RO without keys, exact provision scripts with in-memory redis.call shadow',
    recordConfirmed: record.result === 1, confirmationConfirmed: confirm.result === 1, sqliteCatalogConfirmed: catalog.result === 1,
    guardsPreserved: ['attempt', 'owner', 'generation'],
    storedWebhooksAfterProvision: JSON.parse(confirm.raw).webhooks,
    controller: 'real source with mocked storage/reload/RPC', rows }, null, 2))
}
const oldDefault = process.env.SESSION_STORAGE_DEFAULT
main().catch(error => { console.error(error.message); process.exitCode = 1 }).finally(() => {
  Module._load = originalLoad
  if (oldDefault === undefined) delete process.env.SESSION_STORAGE_DEFAULT
  else process.env.SESSION_STORAGE_DEFAULT = oldDefault
})
