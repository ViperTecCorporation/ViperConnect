jest.mock('../../src/services/redis', () => ({ getRedis: jest.fn() }))
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { getRedis } from '../../src/services/redis'
import { automationKey, bindRedisMessageAutomation, loadRedisMessageAutomation } from '../../src/services/messages/automation_store'
import { isSessionCompatibilityDataKey } from '../../src/services/session_storage/source_scope'
import { compatibilityKeyOwner } from '../../src/services/session_storage/compat_redirect'

const container = process.env.SESSION_CONFIG_JSON_TEST_CONTAINER
const integration = container === 'viperconnect-mobile-lab-redis-1' && process.env.SESSION_STORAGE_PROVISION_TEST_CONFIRM === 'dev-isolated-keys' ? describe : describe.skip
integration('automation on existing DEV Redis with synthetic isolated keys', () => {
  const phone = '14155550101', other = '14155550199', id = `automation-synthetic-${randomUUID()}`, provider = `${id}-wa`, unused = `${id}-unused`
  const automation = { source: 'vipererp', type: 'payment_reminder', reference_id: 'synthetic-123456' }
  const keys = [id, provider, unused].flatMap(value => [automationKey(phone, value), automationKey(other, value)])
  let ownsKeys = false
  const command = (...args: string[]) => JSON.parse(execFileSync('docker', ['exec', container!, 'redis-cli', '--json', ...args], { encoding: 'utf8' }).trim())
  beforeAll(() => {
    expect(command('EXISTS', ...keys)).toBe(0)
    ownsKeys = true
    ;(getRedis as jest.Mock).mockResolvedValue({
      eval: async (script: string, { keys, arguments: args }: any) => command('EVAL', script, `${keys.length}`, ...keys, ...args),
      get: async (key: string) => command('GET', key),
    })
  })
  afterAll(() => { if (ownsKeys) command('DEL', ...keys) })
  test('CAS, aliases, session isolation, retention and replay use the real Lua implementation', async () => {
    await bindRedisMessageAutomation(phone, id, automation)
    command('PEXPIRE', automationKey(phone, id), '60000')
    await bindRedisMessageAutomation(phone, id, automation, [provider])
    expect(await loadRedisMessageAutomation(phone, provider)).toEqual(automation)
    expect(await loadRedisMessageAutomation(phone, id)).toEqual(automation)
    expect(await loadRedisMessageAutomation(other, id)).toBeUndefined()
    const first = command('PTTL', automationKey(phone, id)), aliasTtl = command('PTTL', automationKey(phone, provider))
    expect(aliasTtl).toBeLessThanOrEqual(first + 1000); expect(aliasTtl).toBeLessThanOrEqual(60000)
    await expect(bindRedisMessageAutomation(phone, id, { ...automation, reference_id: 'changed' }, [unused])).rejects.toThrow('automation_conflict')
    expect(command('EXISTS', automationKey(phone, unused))).toBe(0)
    expect(await loadRedisMessageAutomation(phone, provider)).toEqual(automation)
    expect(isSessionCompatibilityDataKey(automationKey(phone, id), phone)).toBe(true)
    expect(compatibilityKeyOwner(automationKey(phone, id))).toBe(phone)
  })
  test('expiry never becomes a permanent key and malformed persisted metadata is explicit', async () => {
    command('SET', automationKey(phone, unused), '{}', 'PX', '60000')
    await expect(loadRedisMessageAutomation(phone, unused)).rejects.toThrow('automation_metadata_invalid')
    command('PEXPIRE', automationKey(phone, unused), '0')
    expect(await loadRedisMessageAutomation(phone, unused)).toBeUndefined()
  })
})
