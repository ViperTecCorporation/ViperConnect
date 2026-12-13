import { createStore, WaClient, WA_VERSION } from 'zapo-js'
import { normalizeZapoWebVersion, resolveZapoConnectionPolicy, VIPERCONNECT_ZAPO_CONNECTION_POLICY } from '../../src/services/zapo/zapo_connection_policy'

describe('SDK-derived Zapo connection policy with ViperConnect overrides', () => {
  test.each([undefined, null, '', '  '])('empty override inherits: %j', value => {
    expect(normalizeZapoWebVersion(value)).toBe('')
    expect(resolveZapoConnectionPolicy(false, value, '')).toEqual(VIPERCONNECT_ZAPO_CONNECTION_POLICY)
  })

  test.each(['2.3000.1054816457', '2.3.4.5', '2.3.4.5.6', '4294967295.0.1'])('accepts a numeric Web version: %s', version => {
    expect(normalizeZapoWebVersion(' ' + version + ' ')).toBe(version)
  })

  test.each([true, 123, [], {}, 'auto', 'https://example.invalid', '2.3', '2.3.4.5.6.7', '2.-3.4', '2.3.x', '2.3.4294967296', '2.3.9007199254740993', '0'.repeat(55) + '.2.3'])(
    'rejects an invalid override without falling back: %j', value => {
      expect(() => normalizeZapoWebVersion(value)).toThrow('zapo_web_version_invalid')
      expect(() => resolveZapoConnectionPolicy(false, value, '2.3000.123')).toThrow('zapo_web_version_invalid')
    })

  test('session wins over worker ENV; empty session inherits ENV and empty ENV inherits the SDK', () => {
    expect(resolveZapoConnectionPolicy(false, '2.3000.123', '2.3000.456')).toEqual({ version: '2.3000.123', recoverFromClientTooOld: true })
    expect(resolveZapoConnectionPolicy(false, '', '2.3000.456').version).toBe('2.3000.456')
    expect(resolveZapoConnectionPolicy(false, undefined, '').version).toBe(WA_VERSION)
  })

  test('invalid worker ENV fails explicitly, but is irrelevant for an explicit valid session', () => {
    expect(() => resolveZapoConnectionPolicy(false, '', 'invalid')).toThrow('zapo_web_version_invalid')
    expect(resolveZapoConnectionPolicy(false, '2.3000.123', 'invalid').version).toBe('2.3000.123')
  })

  test('mobile retains its native policy without Web/Android auto-version overrides', () => {
    expect(resolveZapoConnectionPolicy(true, 'invalid', [])).toEqual({ recoverFromClientTooOld: false })
  })

  test('ten interleaved sessions keep their own version override without changing the worker or SDK default', async () => {
    const baseline = VIPERCONNECT_ZAPO_CONNECTION_POLICY.version
    const versions = Array.from({ length: 10 }, (_value, index) => `2.3000.${1000000000 + index}`)
    const resolved = await Promise.all(versions.map(async (version, index) => {
      for (let turn = 0; turn < 10 - index; turn++) await Promise.resolve()
      return resolveZapoConnectionPolicy(false, version, '2.3000.2000000000').version
    }))
    expect(resolved).toEqual(versions)
    expect(VIPERCONNECT_ZAPO_CONNECTION_POLICY.version).toBe(baseline)
    expect(resolveZapoConnectionPolicy(false, '', '').version).toBe(WA_VERSION)
    expect(resolveZapoConnectionPolicy(false, '', '2.3000.2000000000').version).toBe('2.3000.2000000000')
  })

  test('derives the default Web version from the installed SDK and enables recovery', () => {
    expect(WA_VERSION).toMatch(/^\d+(?:\.\d+){2,4}$/)
    expect(VIPERCONNECT_ZAPO_CONNECTION_POLICY).toEqual({ version: WA_VERSION, recoverFromClientTooOld: true })
    expect(Object.isFrozen(VIPERCONNECT_ZAPO_CONNECTION_POLICY)).toBe(true)
  })

  test('follows a new SDK version without changing the ViperConnect default', () => {
    jest.isolateModules(() => {
      jest.doMock('zapo-js', () => ({ WA_VERSION: '2.3000.1054999998' }))
      try {
        const policy = require('../../src/services/zapo/zapo_connection_policy')
        expect(policy.resolveZapoConnectionPolicy(false, '', '')).toEqual({
          version: '2.3000.1054999998', recoverFromClientTooOld: true,
        })
      } finally {
        jest.dontMock('zapo-js')
      }
    })
  })

  test('the actual SDK fetches a version and reconnects on 405 despite an explicit version', async () => {
    const store = createStore()
    const logger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => logger }
    const client = new WaClient({ store, sessionId: 'synthetic-no-credentials', ...VIPERCONNECT_ZAPO_CONNECTION_POLICY }, logger)
    const connect = jest.spyOn(client, 'connect').mockResolvedValue(undefined)
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, text: async () => '{"client_revision":1054999999}' } as Response)
    try {
      client.emit('connection', { status: 'close', reason: 'failure_client_too_old', code: 405, isLogout: false })
      for (let turn = 0; turn < 30; turn++) await Promise.resolve()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(connect).toHaveBeenCalledTimes(1)
      expect((client as any).deps.authClient.versionOverride).toBe('2.3000.1054999999')
      expect((client as any).options.version).toBe(WA_VERSION)
    } finally {
      fetch.mockRestore()
      connect.mockRestore()
      await store.destroy()
    }
  })
})
