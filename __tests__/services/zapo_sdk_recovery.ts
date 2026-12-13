import { createStore, WaClient } from 'zapo-js'
import { guardZapoSdkConnect, ZapoSdkRecovery } from '../../src/services/zapo/zapo_sdk_recovery'

describe('SDK recovery lifecycle handoff', () => {
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })

  test('begin is deduplicated; claim waits for offline persistence and permits one attempt', async () => {
    const expired = jest.fn(), recovery = new ZapoSdkRecovery(expired)
    expect(recovery.active).toBe(false)
    expect(recovery.begin()).toBe(true)
    const fence = recovery.fence()
    expect(fence()).toBe(true)
    expect(recovery.begin()).toBe(false)
    let entered = false
    const claim = recovery.claim().then(() => { entered = true })
    await Promise.resolve()
    expect(entered).toBe(false)
    recovery.ready()
    await claim
    expect(entered).toBe(true)
    await expect(recovery.claim()).rejects.toThrow('zapo_sdk_recovery_not_pending')
    const done = recovery.wait()
    recovery.complete()
    expect(fence()).toBe(false)
    await done
    expect(recovery.active).toBe(false)
    expect(expired).not.toHaveBeenCalled()
    await recovery.wait()
    expect(recovery.begin()).toBe(true)
    expect(fence()).toBe(false)
    recovery.cancel()
  })

  test('cancel unblocks pending gates but rejects reconnect and prevents a new episode', async () => {
    const recovery = new ZapoSdkRecovery(jest.fn())
    recovery.begin()
    const claim = recovery.claim()
    const rejected = expect(claim).rejects.toThrow('zapo_operation_cancelled')
    const done = recovery.wait()
    recovery.cancel()
    await rejected
    await done
    expect(recovery.begin()).toBe(false)
    await expect(recovery.claim()).rejects.toThrow('zapo_sdk_recovery_not_pending')
  })

  test('timeout is bounded and repeated closes cannot extend the deadline', async () => {
    jest.useFakeTimers()
    const expired = jest.fn(), recovery = new ZapoSdkRecovery(expired)
    recovery.begin()
    await jest.advanceTimersByTimeAsync(44_999)
    expect(recovery.begin()).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    expect(recovery.active).toBe(false)
    expect(expired).toHaveBeenCalledTimes(1)
    recovery.cancel()
    await jest.advanceTimersByTimeAsync(60_000)
    expect(expired).toHaveBeenCalledTimes(1)
  })

  test('public connect decorator preserves this and gates every invocation', async () => {
    const client = { calls: 0, async connect() { this.calls++ } }
    const run = jest.fn(async connect => connect())
    expect(guardZapoSdkConnect(client, run)).toBe(client)
    await client.connect()
    await client.connect()
    expect(client.calls).toBe(2)
    expect(run).toHaveBeenCalledTimes(2)
    run.mockRejectedValueOnce(new Error('cancelled'))
    await expect(client.connect()).rejects.toThrow('cancelled')
    expect(client.calls).toBe(2)
  })

  test('actual SDK late version fetch cannot reconnect after lifecycle cancellation', async () => {
    const store = createStore()
    const logger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => logger }
    const client = new WaClient({ store, sessionId: 'synthetic-405', version: '2.3000.1054816457', recoverFromClientTooOld: true }, logger)
    const rawConnect = jest.spyOn(client, 'connect').mockResolvedValue(undefined)
    const recovery = new ZapoSdkRecovery(jest.fn())
    guardZapoSdkConnect(client, async connect => { await recovery.claim(); await connect() }, { isCurrent: () => true, capture: () => recovery.fence() })
    let finish!: (value: Response) => void
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    try {
      client.on('connection', event => { if (event.status === 'close' && event.reason === 'failure_client_too_old') { recovery.begin(); recovery.ready() } })
      client.emit('connection', { status: 'close', reason: 'failure_client_too_old', code: 405, isLogout: false })
      await Promise.resolve()
      recovery.cancel()
      finish({ ok: true, text: async () => '{"client_revision":1054999999}' } as Response)
      for (let turn = 0; turn < 40; turn++) await Promise.resolve()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(rawConnect).not.toHaveBeenCalled()
      expect((client as any).deps.authClient.versionOverride).toBeNull()
      expect(logger.warn).toHaveBeenCalledWith('client_too_old auto-recover failed', expect.any(Object))
    } finally { recovery.cancel(); await store.destroy() }
  })

  test('ten SDK 405 recoveries keep per-session versions, one connect each, and cancellation fences', async () => {
    const gates: Array<(response: Response) => void> = []
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { gates.push(resolve) }))
    const fixtures = Array.from({ length: 10 }, (_value, index) => {
      const store = createStore()
      const logger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => logger }
      const version = `2.3000.${1000000000 + index}`
      const client = new WaClient({ store, sessionId: `synthetic-405-${index}`, version, recoverFromClientTooOld: true }, logger)
      const connect = jest.spyOn(client, 'connect').mockResolvedValue(undefined)
      const recovery = new ZapoSdkRecovery(jest.fn())
      guardZapoSdkConnect(client, async run => { await recovery.claim(); await run() }, { isCurrent: () => true, capture: () => recovery.fence() })
      client.on('connection', event => {
        if (event.status === 'close' && event.reason === 'failure_client_too_old' && recovery.begin()) recovery.ready()
      })
      return { store, client, connect, recovery, version }
    })
    try {
      for (const fixture of fixtures) {
        const close = { status: 'close' as const, reason: 'failure_client_too_old', code: 405, isLogout: false }
        fixture.client.emit('connection', close)
        fixture.client.emit('connection', close)
      }
      await Promise.resolve()
      expect(gates).toHaveLength(10)
      fixtures.slice(0, 5).forEach(fixture => fixture.recovery.cancel())
      gates.forEach((resolve, index) => resolve({ ok: true, text: async () => `{"client_revision":${2000000000 + index}}` } as Response))
      for (let turn = 0; turn < 80; turn++) await Promise.resolve()
      fixtures.forEach((fixture, index) => {
        expect(fixture.connect).toHaveBeenCalledTimes(index < 5 ? 0 : 1)
        expect((fixture.client as any).options.version).toBe(fixture.version)
        expect((fixture.client as any).deps.authClient.versionOverride).toBe(index < 5 ? null : `2.3000.${2000000000 + index}`)
      })
    } finally {
      fixtures.forEach(fixture => fixture.recovery.cancel())
      fetch.mockRestore()
      await Promise.all(fixtures.map(fixture => fixture.store.destroy()))
    }
  })

  test('a replaced client cannot start recovery or borrow a later episode for a delayed version', async () => {
    const store = createStore(), recovery = new ZapoSdkRecovery(jest.fn())
    const logger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => logger }
    const client = new WaClient({ store, sessionId: 'synthetic-stale', recoverFromClientTooOld: true }, logger)
    const connect = jest.spyOn(client, 'connect').mockResolvedValue(undefined)
    let current = true, finish!: (value: Response) => void
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    guardZapoSdkConnect(client, async run => { await recovery.claim(); await run() }, { isCurrent: () => current, capture: () => recovery.fence() })
    client.on('connection', () => { recovery.begin(); recovery.ready() })
    const close = { status: 'close' as const, reason: 'failure_client_too_old', code: 405, isLogout: false }
    try {
      client.emit('connection', close)
      await Promise.resolve()
      recovery.complete()
      recovery.begin(); recovery.ready()
      finish({ ok: true, text: async () => '{"client_revision":1054999999}' } as Response)
      for (let turn = 0; turn < 80; turn++) await Promise.resolve()
      expect(connect).not.toHaveBeenCalled()
      expect((client as any).deps.authClient.versionOverride).toBeNull()
      // A fresh episode after settlement is allowed on this same instance.
      client.emit('connection', close)
      await Promise.resolve()
      finish({ ok: true, text: async () => '{"client_revision":1054888888}' } as Response)
      for (let turn = 0; turn < 80; turn++) await Promise.resolve()
      expect(connect).toHaveBeenCalledTimes(1)
      expect((client as any).deps.authClient.versionOverride).toBe('2.3000.1054888888')
      current = false
      client.emit('connection', close)
      for (let turn = 0; turn < 10; turn++) await Promise.resolve()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { recovery.cancel(); await store.destroy() }
  })

  test('missing audited SDK hooks fail explicitly instead of dropping the recovery fence', () => {
    const client = { connect: jest.fn() }
    expect(() => guardZapoSdkConnect(client, async run => run(), { isCurrent: () => true, capture: () => () => true }))
      .toThrow('zapo_sdk_recovery_unsupported_runtime')
  })
})
