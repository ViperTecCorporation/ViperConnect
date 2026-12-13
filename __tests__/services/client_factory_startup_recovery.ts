/* eslint-disable @typescript-eslint/no-explicit-any */
jest.mock('@vipertec/zapo-voip', () => ({ voipPlugin: jest.fn(() => ({ name: 'voip' })) }))
jest.mock('@zapo-js/media-utils', () => ({ createMediaProcessor: jest.fn(() => ({ process: jest.fn() })) }))
jest.mock('../../src/services/session_lifecycle_observer', () => ({
  SessionLifecycleObserver: jest.fn(() => ({ observe: jest.fn(), stop: jest.fn() })),
}))
jest.mock('../../src/services/status/status_recipients', () => ({
  statusRecipients: { loadOrBootstrap: jest.fn().mockResolvedValue([]) },
}))
// Only constructor dependencies are replaced; factory, connect, failure cleanup,
// scheduling, readiness, lifecycle reads and disconnect are the product methods.
jest.mock('../../src/services/client_zapo', () => {
  const actual = jest.requireActual('../../src/services/client_zapo')
  return { ...actual, ClientZapo: class extends actual.ClientZapo {
    constructor(phone: string, listener: any, getConfig: any, onNewLogin: any) {
      const fixture = mockFixtures.get(phone)!
      super(phone, listener, getConfig, onNewLogin, fixture.registry, fixture.sdkFactory, fixture.leaseFactory, fixture.maintenance)
      fixture.instances.push(this)
    }
  } }
})

import { mockDeep } from 'jest-mock-extended'
import type { WaClient, WaStoreSession } from 'zapo-js'
import { clients } from '../../src/services/client'
import { defaultConfig, type Config } from '../../src/services/config'
import type { Listener } from '../../src/services/listener'
import type { Store } from '../../src/services/store'
import { ClientZapo } from '../../src/services/client_zapo'
import { getClientProvider } from '../../src/services/providers/client_factory'
import { markSessionConfigRegistration } from '../../src/services/session_storage/connection_registration'
import { SendError } from '../../src/services/send_error'

const mockFixtures = new Map<string, any>()

function fixture(index = 0) {
  const phone = `9990000000${index.toString().padStart(3, '0')}`
  const handlers: Record<string, (...args: any[]) => any> = {}
  const session = mockDeep<WaStoreSession>(), store = mockDeep<Store>()
  const credentials = { meJid: `${phone}@s.whatsapp.net` } as any
  session.auth.load.mockResolvedValue(credentials)
  const sdk = mockDeep<WaClient>()
  sdk.on.mockImplementation(((event: string, handler: (...args: any[]) => any) => { handlers[event] = handler; return sdk }) as any)
  sdk.getCredentials.mockReturnValue(credentials)
  sdk.getState.mockReturnValue({ connected: true, registered: true, hasQr: false, hasPairingCode: false })
  sdk.group.queryAllGroups.mockResolvedValue([])
  sdk.connect.mockRejectedValueOnce(new Error('comms connection timeout after 10000ms'))
    .mockImplementation(async () => { await handlers.connection({ status: 'open', isNewLogin: false }) })
  const config: Config = { ...defaultConfig, provider: 'zapo', useRedis: false, autoConnect: true,
    retryRequestDelayMs: 1_000, getStore: jest.fn().mockResolvedValue(store),
    sessionStorage: { backend: 'redis', storageId: '12345678-1234-4234-8234-123456789abc', owner: 'server_1', generation: 1, state: 'offline' } }
  const lease = { acquire: jest.fn().mockResolvedValue(true), renew: jest.fn().mockResolvedValue(true), release: jest.fn().mockResolvedValue(true) }
  const value = { config, sdk, handlers, store, session, instances: [] as ClientZapo[],
    registry: { get: jest.fn(() => ({ session: () => session })), destroy: jest.fn() },
    sdkFactory: jest.fn(() => sdk), lease, leaseFactory: jest.fn(() => lease),
    maintenance: { pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }) },
    args: { phone, listener: mockDeep<Listener>(), getConfig: jest.fn(async () => config), onNewLogin: jest.fn() } }
  mockFixtures.set(phone, value)
  return value
}

describe('real factory + ClientZapo initial recovery', () => {
  beforeEach(() => { clients.clear(); mockFixtures.clear(); jest.useFakeTimers() })
  afterEach(async () => {
    for (const value of mockFixtures.values()) for (const instance of value.instances) await instance.disconnect()
    jest.clearAllTimers(); jest.useRealTimers(); clients.clear()
  })

  test('ten sessions recover autonomously after a first Noise timeout, without exposing cached offline clients', async () => {
    const fixtures = Array.from({ length: 10 }, (_unused, index) => fixture(index))
    const first = fixtures.map(value => getClientProvider(value.args).catch(error => error))
    const duplicate = fixtures.map(value => getClientProvider(value.args).catch(error => error))
    const failures = await Promise.all(first), overlaps = await Promise.all(duplicate)
    expect(failures.every(error => error.message === 'comms connection timeout after 10000ms')).toBe(true)
    expect(overlaps).toEqual(failures)
    for (const value of fixtures) {
      expect(value.instances).toHaveLength(1)
      expect(value.sdk.connect).toHaveBeenCalledTimes(1)
      await expect(getClientProvider(value.args)).rejects.toThrow('503: zapo_startup_recovery_pending')
    }
    await jest.advanceTimersByTimeAsync(999)
    expect(fixtures.every(value => value.sdk.connect.mock.calls.length === 1)).toBe(true)
    // No new getClientProvider/send/reload demand is necessary to recover.
    await jest.advanceTimersByTimeAsync(1)
    for (const value of fixtures) {
      expect(value.instances).toHaveLength(1)
      expect(value.sdkFactory).toHaveBeenCalledTimes(2)
      expect(value.sdk.connect).toHaveBeenCalledTimes(2)
      await expect(getClientProvider(value.args)).resolves.toBe(value.instances[0])
      expect(value.sdk.logout).not.toHaveBeenCalled()
    }
  })

  test('retains exponential backoff and deduplicates demand across repeated transient failures', async () => {
    const value = fixture()
    value.sdk.connect.mockReset().mockRejectedValue(new Error('comms connection timeout after 10000ms'))
    await expect(getClientProvider(value.args)).rejects.toThrow('comms connection timeout')
    await jest.advanceTimersByTimeAsync(1_000)
    expect(value.sdk.connect).toHaveBeenCalledTimes(2)
    await Promise.all(Array.from({ length: 10 }, () => getClientProvider(value.args).catch(error => error)))
    await jest.advanceTimersByTimeAsync(1_999)
    expect(value.sdk.connect).toHaveBeenCalledTimes(2)
    await jest.advanceTimersByTimeAsync(1)
    expect(value.sdk.connect).toHaveBeenCalledTimes(3)
    expect(value.instances).toHaveLength(1)
  })

  test('a replaced SDK cannot reopen the session or deliver a delayed message from the failed connection', async () => {
    const value = fixture(0), replacement = fixture(1)
    replacement.sdk.connect.mockReset().mockImplementation(async () => {
      await replacement.handlers.connection({ status: 'open', isNewLogin: false })
    })
    value.sdkFactory.mockReset().mockReturnValueOnce(value.sdk).mockReturnValue(replacement.sdk)
    await expect(getClientProvider(value.args)).rejects.toThrow('comms connection timeout')
    const abandonedHandlers = { ...value.handlers }
    await jest.advanceTimersByTimeAsync(1_000)
    await expect(getClientProvider(value.args)).resolves.toBe(value.instances[0])
    expect(value.sdk.connect).toHaveBeenCalledTimes(1)
    expect(replacement.sdk.connect).toHaveBeenCalledTimes(1)
    const statusWrites = value.store.sessionStore.setStatus.mock.calls.length
    const deliveries = value.args.listener.process.mock.calls.length
    const authWrites = value.session.auth.save.mock.calls.length
    await abandonedHandlers.connection({ status: 'open', isNewLogin: false })
    await abandonedHandlers.message({ key: { id: 'abandoned-generation', remoteJid: '999@lid', fromMe: false }, message: { conversation: 'synthetic' }, timestampSeconds: 1 })
    expect(value.store.sessionStore.setStatus).toHaveBeenCalledTimes(statusWrites)
    expect(value.session.auth.save).toHaveBeenCalledTimes(authWrites)
    expect(value.args.listener.process).toHaveBeenCalledTimes(deliveries)
    expect(value.store.dataStore.setMessage).not.toHaveBeenCalled()
    expect((value.instances[0] as any).socket).toBe(replacement.sdk)
  })

  test('the original prompt deadline closes a stalled SDK before a distinct retry opens', async () => {
    const value = fixture(0), replacement = fixture(1)
    let finishAbandoned!: () => void
    value.sdk.connect.mockReset().mockImplementation(() => new Promise<void>(resolve => { finishAbandoned = resolve }))
    replacement.sdk.connect.mockReset().mockImplementation(async () => {
      await replacement.handlers.connection({ status: 'open', isNewLogin: false })
    })
    value.sdkFactory.mockReset().mockReturnValueOnce(value.sdk).mockReturnValue(replacement.sdk)
    const initial = getClientProvider(value.args).catch(error => error)
    await jest.advanceTimersByTimeAsync(60_000)
    expect((await initial).message).toBe('zapo_connection_prompt_timeout')
    expect(value.sdk.disconnect).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1_000)
    await expect(getClientProvider(value.args)).resolves.toBe(value.instances[0])
    expect((value.instances[0] as any).socket).toBe(replacement.sdk)
    finishAbandoned()
    await Promise.resolve()
    expect((value.instances[0] as any).socket).toBe(replacement.sdk)
    expect(value.sdkFactory).toHaveBeenCalledTimes(2)
  })

  test('a valid pairing prompt after recovery remains available without requiring an open socket', async () => {
    const value = fixture()
    value.session.auth.load.mockResolvedValue(null)
    value.sdk.connect.mockReset().mockRejectedValueOnce(new Error('comms connection timeout after 10000ms'))
      .mockImplementation(async () => { await value.handlers.auth_pairing_required({ forceManual: false }) })
    await expect(getClientProvider(value.args)).rejects.toThrow('comms connection timeout')
    await jest.advanceTimersByTimeAsync(1_000)
    await expect(getClientProvider(value.args)).resolves.toBe(value.instances[0])
    expect((value.instances[0] as any).connected).toBe(false)
    expect(value.instances).toHaveLength(1)
  })

  test.each(['manual', 'suspended', 'generation', 'deleted', 'provider', 'version', 'auth-removed', 'terminal'])(
    '%s prevents the pending managed startup from reopening the session', async reason => {
      const value = fixture()
      await expect(getClientProvider(value.args)).rejects.toThrow('comms connection timeout')
      const offlineWrites = value.store.sessionStore.setStatus.mock.calls.filter(call => call[1] === 'offline').length
      if (reason === 'manual') await value.instances[0].disconnect()
      if (reason === 'suspended') value.config.autoConnect = false
      if (reason === 'generation') value.config.sessionStorage!.generation++
      if (reason === 'deleted') { value.config.useRedis = true; markSessionConfigRegistration(value.config, false) }
      if (reason === 'provider') value.config.provider = 'baileys'
      if (reason === 'version') value.config.zapoWebVersion = '2.3000.9999999999'
      if (reason === 'auth-removed') value.session.auth.load.mockResolvedValue(null)
      if (reason === 'terminal') value.sdk.connect.mockRejectedValue(new SendError(409, 'session_unlinked'))
      await jest.advanceTimersByTimeAsync(120_000)
      expect(value.sdk.connect).toHaveBeenCalledTimes(reason === 'terminal' ? 2 : 1)
      if (!['manual', 'terminal'].includes(reason)) expect(value.store.sessionStore.setStatus.mock.calls.filter(call => call[1] === 'offline')).toHaveLength(offlineWrites + (reason === 'auth-removed' ? 1 : 0))
      expect(clients.has(value.args.phone)).toBe(false)
      expect(value.sdk.logout).not.toHaveBeenCalled()
      expect(value.args.listener.process.mock.calls.some(call => call[2] === 'qrcode')).toBe(false)
    },
  )

  test('ownership contention retains one fenced client and acquires a fresh lease before retrying', async () => {
    const value = fixture()
    value.config.useRedis = true
    value.lease.acquire.mockResolvedValueOnce(false)
    value.sdk.connect.mockReset().mockImplementation(async () => { await value.handlers.connection({ status: 'open', isNewLogin: false }) })
    await expect(getClientProvider(value.args)).rejects.toThrow('owned_by_another_worker')
    await expect(getClientProvider(value.args)).rejects.toThrow('startup_recovery_pending')
    expect(value.sdkFactory).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1_000)
    expect(value.lease.acquire).toHaveBeenCalledTimes(2)
    expect(value.sdk.connect).toHaveBeenCalledTimes(1)
    await expect(getClientProvider(value.args)).resolves.toBe(value.instances[0])
  })

  test('an initial SDK timeout releases its lease and the autonomous retry reacquires ownership', async () => {
    const value = fixture()
    value.config.useRedis = true
    await expect(getClientProvider(value.args)).rejects.toThrow('comms connection timeout')
    expect(value.lease.acquire).toHaveBeenCalledTimes(1)
    expect(value.lease.release).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1_000)
    expect(value.lease.acquire).toHaveBeenCalledTimes(2)
    expect(value.lease.renew).toHaveBeenCalled()
    await expect(getClientProvider(value.args)).resolves.toBe(value.instances[0])
  })
})
