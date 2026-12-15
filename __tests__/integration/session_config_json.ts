import { createClient } from '@redis/client'
import { execFileSync } from 'node:child_process'
import { SESSION_CONFIG_JSON_LUA } from '../../src/services/session_config_json'

// No keys, real writes, session configs or WhatsApp clients. Opt-in DEV only.
const url = process.env.SESSION_STORAGE_PROVISION_TEST_REDIS_URL
const container = process.env.SESSION_CONFIG_JSON_TEST_CONTAINER
const integration = (url || container) && process.env.SESSION_STORAGE_PROVISION_TEST_CONFIRM === 'dev-isolated-keys' ? describe : describe.skip
integration('session config webhooks on real Redis cjson', () => {
  const redis = createClient({ url, socket: { connectTimeout: 2000, reconnectStrategy: false } })
  beforeAll(async () => {
    if (container) {
      if (container !== 'viperconnect-mobile-lab-redis-1') throw new Error('dev_redis_container_required')
      return
    }
    if (!['127.0.0.1', 'localhost', 'redis'].includes(new URL(url!).hostname)) throw new Error('dev_redis_host_required')
    await redis.connect()
  })
  afterAll(async () => { if (redis.isOpen) await redis.quit() })
  const evalReadOnly = async (script: string, input: string) => container
    ? execFileSync('docker', ['exec', container, 'redis-cli', '--raw', 'EVAL_RO', script, '0', input], { encoding: 'utf8' }).trim()
    : redis.sendCommand(['EVAL_RO', script, '0', input])
  test.each([[], {}, null, false, 'invalid', { destination: 'do not discard' }, [{ id: 'one', urlAbsolute: 'https://example.test/hook?text="{}[]"', enabled: false }]])('preserves the webhook contract without erasing invalid nonempty data: %j', async webhooks => {
    const config = { provider: 'zapo', server: 'owner', autoConnect: false, label: 'ação "[]{}"', webhooks }
    const script = `${SESSION_CONFIG_JSON_LUA} local cfg=cjson.decode(ARGV[1]); local before=cfg.webhooks; local first=encode_session_config(cfg); if cfg.webhooks~=before then error('mutated source') end; if first~=encode_session_config(cfg) then error('not idempotent') end; return first`
    const result = await evalReadOnly(script, JSON.stringify(config))
    expect(JSON.parse(String(result))).toEqual({ ...config, webhooks: webhooks && typeof webhooks === 'object' && !Array.isArray(webhooks) && Object.keys(webhooks).length === 0 ? [] : webhooks })
  })
  test('handles webhook-only config and does not add missing webhooks', async () => {
    for (const [config, expected] of [[{ webhooks: [] }, { webhooks: [] }], [{}, {}], [{ label: 'preserved' }, { label: 'preserved' }]]) {
      expect(JSON.parse(String(await evalReadOnly(`${SESSION_CONFIG_JSON_LUA} return encode_session_config(cjson.decode(ARGV[1]))`, JSON.stringify(config))))).toEqual(expected)
    }
  })
})
