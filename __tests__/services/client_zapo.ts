/* eslint-disable @typescript-eslint/no-explicit-any */
jest.mock('@vipertec/zapo-voip', () => ({
  voipPlugin: jest.fn().mockReturnValue({ name: 'voip' }),
}))
jest.mock('@zapo-js/media-utils', () => ({
  createMediaProcessor: jest.fn().mockReturnValue({ process: jest.fn() }),
}))
jest.mock('../../src/services/session_lifecycle_observer', () => ({
  SessionLifecycleObserver: jest.fn().mockImplementation(() => ({ observe: jest.fn(), stop: jest.fn() })),
}))
jest.mock('../../src/services/passkey_bridge', () => ({
  createPasskeyBridgeSession: jest.fn().mockResolvedValue({ status: 'request' }),
  updatePasskeyBridgeSession: jest.fn().mockResolvedValue({ status: 'response-sent' }),
}))
jest.mock('../../src/services/status/status_recipients', () => ({
  statusRecipients: {
    loadOrBootstrap: jest.fn().mockResolvedValue([]),
    touch: jest.fn().mockResolvedValue(undefined),
  },
}))
jest.mock('../../src/services/zapo/zapo_poll_addon_decrypt', () => ({
  decryptZapoPollVoteWithJidFallback: jest.fn().mockResolvedValue(null),
}))

import { mockDeep } from 'jest-mock-extended'
import { createStore, proto, WaClient as RuntimeWaClient, type WaClient, type WaStore, type WaStoreSession } from 'zapo-js'
import { ClientZapo } from '../../src/services/client_zapo'
import { ZapoContactCrypto } from '../../src/services/zapo/zapo_contact_crypto'
import { clients } from '../../src/services/client'
import { defaultConfig } from '../../src/services/config'
import type { DataStore } from '../../src/services/data_store'
import type { Listener } from '../../src/services/listener'
import type { SessionStore } from '../../src/services/session_store'
import type { Store } from '../../src/services/store'
import type { MediaStore } from '../../src/services/media_store'
import { updatePasskeyBridgeSession } from '../../src/services/passkey_bridge'
import { voipPlugin } from '@vipertec/zapo-voip'
import { zapoUsernameIndex } from '../../src/services/zapo/zapo_username_index'
import { decryptZapoPollVoteWithJidFallback } from '../../src/services/zapo/zapo_poll_addon_decrypt'
import { registerZapoStatePreparation } from '../../src/services/zapo/zapo_persistent_state'
import { registerZapoHistoryReader } from '../../src/services/zapo/zapo_history'
import logger from '../../src/services/logger'
import * as proxyOptions from '../../src/services/zapo/zapo_proxy'
import * as redisAccess from '../../src/services/redis'
import { VIPERCONNECT_ZAPO_CONNECTION_POLICY } from '../../src/services/zapo/zapo_connection_policy'
import { guardZapoSdkConnect } from '../../src/services/zapo/zapo_sdk_recovery'
import { markSessionConfigRegistration } from '../../src/services/session_storage/connection_registration'

describe('ClientZapo', () => {
  const phone = '5566999999999'
  let client: ReturnType<typeof mockDeep<WaClient>>
  let session: ReturnType<typeof mockDeep<WaStoreSession>>
  let sessionStore: ReturnType<typeof mockDeep<SessionStore>>
  let dataStore: ReturnType<typeof mockDeep<DataStore>>
  let listener: ReturnType<typeof mockDeep<Listener>>
  let mediaStore: ReturnType<typeof mockDeep<MediaStore>>
  let handlers: Record<string, (...args: any[]) => any>
  let service: ClientZapo
  let config: typeof defaultConfig

  const stubRedisOwnership = () => {
    ;(service as any).leaseFactory = jest.fn().mockReturnValue({
      acquire: jest.fn().mockResolvedValue(true),
      renew: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    })
    ;(service as any).maintenance = {
      pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }),
    }
  }

  beforeEach(() => {
    clients.clear()
    jest.clearAllMocks()
    handlers = {}
    client = mockDeep<WaClient>()
    session = mockDeep<WaStoreSession>()
    sessionStore = mockDeep<SessionStore>()
    dataStore = mockDeep<DataStore>()
    listener = mockDeep<Listener>()
    mediaStore = mockDeep<MediaStore>()
    mediaStore.getFilePath.mockImplementation((_phone, mediaId) => `${phone}/${mediaId}.jpeg`)
    mediaStore.getFileUrl.mockImplementation(async (filePath) => `https://s3.example.test/${filePath}`)
    mediaStore.saveMediaBuffer.mockResolvedValue(true)
    sessionStore.isStatusOnline.mockResolvedValue(false)
    client.on.mockImplementation(((event: string, handler: (...args: any[]) => any) => {
      handlers[event] = handler
      return client
    }) as never)
    client.connect.mockResolvedValue(undefined)
    ;(client.voip as any).pauseForStorageMigration = jest.fn(() => jest.fn())
    client.getState.mockReturnValue({ connected: true, registered: true, hasQr: false, hasPairingCode: false })
    client.message.send.mockResolvedValue({ id: 'zapo-message-1' } as never)
    client.profile.getLidsByPhoneNumbers.mockResolvedValue([
      {
        queriedJid: '5566111@s.whatsapp.net',
        exists: true,
        phoneJid: '5566111@s.whatsapp.net',
        lidJid: '111@lid',
        invalid: false,
      },
    ] as never)
    client.profile.resolveUsername.mockResolvedValue({ status: 'not-found' } as never)
    jest.mocked(decryptZapoPollVoteWithJidFallback).mockResolvedValue(null)
    client.message.requestHistorySync.mockResolvedValue({ messageId: 'history-1' } as never)
    client.auth.requestPairingCode.mockResolvedValue('1234-5678')
    client.group.queryAllGroups.mockResolvedValue([])
    client.group.queryGroupMetadata.mockResolvedValue({ id: '120363@g.us', subject: 'Equipe' } as never)
    const unoStore = { sessionStore, dataStore, mediaStore } as unknown as Store
    config = { ...defaultConfig, provider: 'zapo' as const, getStore: jest.fn().mockResolvedValue(unoStore) }
    const zapoStore = { session: jest.fn().mockReturnValue(session) } as unknown as WaStore
    service = new ClientZapo(
      phone,
      listener,
      jest.fn().mockResolvedValue(config),
      jest.fn(),
      { get: jest.fn().mockReturnValue(zapoStore), destroy: jest.fn() },
      jest.fn().mockReturnValue(client),
    )
  })

  test('manual encryption recovery rejects disconnected sessions without invoking maintenance', async () => {
    const recover = jest.spyOn(ZapoContactCrypto.prototype, 'recover')
    try {
      await expect(service.recoverContactCrypto('123@lid')).rejects.toThrow('409: zapo_client_not_connected')
      expect(recover).not.toHaveBeenCalled()
    } finally { recover.mockRestore() }
  })

  test('SQLite status adapter publishes fenced state without the old unfenced status write', async () => {
    config.useRedis = true
    config.sessionStorage = { backend: 'sqlite', owner: 'server_1', storageId: '12345678-1234-4234-8234-123456789abc', generation: 2, state: 'offline' }
    ;(service as any).config = config; (service as any).unoStore = { sessionStore }
    const evalLua = jest.fn().mockResolvedValue(1)
    const redis = jest.spyOn(redisAccess, 'getRedis').mockResolvedValue({ eval: evalLua } as any)
    const clear = jest.spyOn(redisAccess, 'clearConnectCount').mockResolvedValue(undefined as any)
    ;(service as any).lease = { ownership: () => ({ key: `unoapi-lease:zapo-session:${phone}`, token: 'owner-token' }) }
    try {
      await (service as any).setSessionStatus('online')
      expect(config.sessionStorage.state).toBe('active'); expect(clear).toHaveBeenCalledWith(phone)
      expect(sessionStore.setStatus).not.toHaveBeenCalled()
      evalLua.mockResolvedValueOnce(0)
      await (service as any).setSessionStatus('offline')
      expect(config.sessionStorage.state).toBe('active')
      await (service as any).setSessionStatus('offline')
      expect(config.sessionStorage.state).toBe('offline')
    } finally { (service as any).lease = undefined; redis.mockRestore(); clear.mockRestore() }
  })

  test.each(['migrating', 'restoring', 'fixture'])('fresh connect rejects the actual %s config before loading any store', async (state) => {
    config.sessionStorage = { backend: 'redis', storageId: '12345678-1234-4234-8234-123456789abc', owner: 'server_1', generation: 1,
      state: state === 'restoring' ? 'restoring' : state === 'migrating' ? 'migrating' : 'offline', ...(state === 'fixture' ? { fixture: true } : {}) }
    await expect(service.connect(1)).rejects.toThrow(state === 'fixture' ? 'external_effects_forbidden' : 'operation_in_progress')
    expect(config.getStore).not.toHaveBeenCalled(); expect(client.connect).not.toHaveBeenCalled()
  })

  test('migration beginning while acquiring ownership fences socket construction', async () => {
    config.useRedis = true; stubRedisOwnership()
    ;(service as any).leaseFactory.mockReturnValue({ acquire: async () => {
      config.sessionStorage = { backend: 'redis', storageId: '12345678-1234-4234-8234-123456789abc', owner: 'server_1', generation: 1, state: 'migrating' }
      return true
    }, renew: async () => true, release: async () => true })
    await expect(service.connect(1)).rejects.toThrow('operation_in_progress')
    expect((service as any).clientFactory).not.toHaveBeenCalled(); expect(client.connect).not.toHaveBeenCalled()
  })

  test('generation changing during client construction closes the unused client without connecting', async () => {
    config.sessionStorage = { backend: 'redis', storageId: '12345678-1234-4234-8234-123456789abc', owner: 'server_1', generation: 1, state: 'active' }
    ;(service as any).clientFactory.mockImplementation(() => { config.sessionStorage = { ...config.sessionStorage!, generation: 2 }; return client })
    await expect(service.connect(1)).rejects.toThrow('generation_changed')
    expect(client.disconnect).toHaveBeenCalledTimes(1); expect(client.connect).not.toHaveBeenCalled()
  })

  test('storage pause finishes accepted messages with metadata socket available before disconnecting', async () => {
    await service.connect(1)
    let finish!: () => void
    const learn = jest.spyOn(service as any, 'learnMessageUsername').mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    jest.spyOn(service as any, 'enrichMessageUsername').mockResolvedValue(undefined)
    jest.spyOn(service as any, 'enrichDirectPhoneAlias').mockResolvedValue(undefined)
    const message = handlers.message({ key: { id: 'accepted-before-pause', remoteJid: '123@lid', fromMe: true }, message: { conversation: 'synthetic' }, timestampSeconds: 1 })
    while (!finish) await Promise.resolve()
    expect(service.hasPendingStorageEvents()).toBe(true)
    listener.process.mockImplementationOnce(async () => { expect((service as any).socket).toBe(client) })
    const paused = service.pauseForStorageMigration()
    await Promise.resolve(); expect(client.disconnect).not.toHaveBeenCalled()
    await handlers.message({ key: { id: 'not-admitted', remoteJid: '123@lid', fromMe: true }, message: { conversation: 'synthetic' }, timestampSeconds: 1 })
    expect(learn).toHaveBeenCalledTimes(1)
    finish(); await message; await paused
    expect(service.hasPendingStorageEvents()).toBe(false)
    expect(dataStore.setMessage).toHaveBeenCalledWith('123@lid', expect.objectContaining({ key: expect.objectContaining({ id: 'accepted-before-pause' }) }))
    expect(listener.process.mock.invocationCallOrder.at(-1)).toBeLessThan(client.disconnect.mock.invocationCallOrder[0])
  })

  test('refuses migration before suppressing events or disconnecting a session with a live call', async () => {
    await service.connect(1)
    const stop = jest.fn(), feed = jest.fn()
    ;(service as any).voiceBridge = { stop, publishInboundAudio: feed }
    ;(client.voip as any).pauseForStorageMigration.mockImplementation(() => {
      throw Object.assign(new Error('session_storage_active_calls'), { code: 'session_storage_active_calls' })
    })
    await expect(service.pauseForStorageMigration()).rejects.toMatchObject({ status: 409, code: 'session_storage_active_calls' })
    expect(client.disconnect).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
    expect((service as any).acceptingEvents).toBe(true)
    await handlers.voip_call_inbound_audio({ call: { callId: 'live-call' }, pcm: new Float32Array(960) })
    expect(feed).toHaveBeenCalledWith('live-call', expect.any(Float32Array))
  })

  test('aborting callback drain restores call admission and event handling without disconnecting', async () => {
    await service.connect(1)
    const resume = jest.fn()
    ;(client.voip as any).pauseForStorageMigration.mockReturnValue(resume)
    const failure = jest.spyOn((service as any).acceptedEvents, 'drain').mockRejectedValueOnce(new Error('synthetic-drain-failed'))
    await expect(service.pauseForStorageMigration()).rejects.toThrow('synthetic-drain-failed')
    expect(resume).toHaveBeenCalledTimes(1); expect(client.disconnect).not.toHaveBeenCalled()
    expect((service as any).acceptingEvents).toBe(true)
    failure.mockRestore()
    const feed = jest.fn(); (service as any).voiceBridge = { stop: jest.fn(), publishInboundAudio: feed }
    await handlers.voip_call_inbound_audio({ call: { callId: 'restored' }, pcm: new Float32Array(960) })
    expect(feed).toHaveBeenCalledTimes(1)
  })

  test('successful pause never reopens call admission after the native socket is disposed', async () => {
    await service.connect(1)
    const resume = jest.fn()
    ;(client.voip as any).pauseForStorageMigration.mockReturnValue(resume)
    await service.pauseForStorageMigration()
    expect(client.disconnect).toHaveBeenCalledTimes(1); expect(resume).not.toHaveBeenCalled()
  })

  test('an old plugin without the migration fence is refused before disconnect', async () => {
    await service.connect(1)
    ;(client.voip as any).pauseForStorageMigration = undefined
    await expect(service.pauseForStorageMigration()).rejects.toMatchObject({ status: 409, code: 'session_storage_voip_gate_required' })
    expect(client.disconnect).not.toHaveBeenCalled(); expect((service as any).acceptingEvents).toBe(true)
  })

  test('manual encryption recovery delegates only while both connection states are online', async () => {
    const recover = jest.spyOn(ZapoContactCrypto.prototype, 'recover').mockResolvedValue({ success: true, user_id: '123@lid', resent: false, cooldown_seconds: 300 })
    try {
      ;(service as any).socket = client
      ;(service as any).zapoSession = session
      ;(service as any).connected = true
      await expect(service.recoverContactCrypto('123@lid')).resolves.toEqual(expect.objectContaining({ resent: false }))
      expect(recover).toHaveBeenCalledWith('123@lid')
      client.getState.mockReturnValue({ connected: false } as never)
      await expect(service.recoverContactCrypto('123@lid')).rejects.toThrow('409: zapo_client_not_connected')
      expect(recover).toHaveBeenCalledTimes(1)
    } finally { recover.mockRestore() }
  })

  afterEach(async () => {
    await service?.disconnect().catch(() => undefined)
    jest.clearAllTimers()
    jest.useRealTimers()
    clients.clear()
  })

  test('own profile delegates only to the connected Zapo socket', async () => {
    await expect(service.ownProfile({ action: 'get' })).rejects.toThrow('profile_session_not_connected')
    ;(service as any).socket = client
    client.getCredentials.mockReturnValue({ meJid: `${phone}@s.whatsapp.net` } as any)
    client.getState.mockReturnValue({ connected: true, registered: true, hasQr: false, hasPairingCode: false })
    await expect(service.ownProfile({ action: 'set', field: 'name', value: 'Perfil' })).resolves.toEqual({ success: true })
    expect(client.profile.setPushName).toHaveBeenCalledWith('Perfil')
  })

  test.each([false, true])('selects network transport from stored credentials (mobile=%s)', async mobile => {
    session.auth.load.mockResolvedValue({ meJid: `${phone}@s.whatsapp.net`, ...(mobile ? { deviceInfo: { platform: 'ios' } } : {}) } as never)
    const spy = jest.spyOn(proxyOptions, 'createZapoProxyOptions')
    try {
      await service.connect(1)
      expect(spy).toHaveBeenCalledWith(config.proxyUrl, undefined, expect.any(Object), undefined, mobile ? 'mobile-tcp' : 'websocket')
      expect(client.connect).toHaveBeenCalledTimes(1)
    } finally { spy.mockRestore() }
  })

  test.each(['default', 'wa_personal', 'wa_business'] as const)('ViperConnect owns the version and reconnect for profile %s', async profile => {
    config.zapoWebClientProfile = profile
    await service.connect(1)
    expect((service as any).clientFactory).toHaveBeenCalledWith(expect.objectContaining(VIPERCONNECT_ZAPO_CONNECTION_POLICY), expect.any(Function), expect.objectContaining({ isCurrent: expect.any(Function), capture: expect.any(Function) }))
  })

  test('the explicit Web policy preserves the stored mobile version', async () => {
    const credentials = { meJid: `${phone}@s.whatsapp.net`, deviceInfo: { appVersion: '2.26.37.73' } }
    session.auth.load.mockResolvedValue(credentials as never)
    await service.connect(1)
    expect(credentials.deviceInfo.appVersion).toBe('2.26.37.73')
    const options = (service as any).clientFactory.mock.calls[0][0]
    expect(options).not.toHaveProperty('version')
    expect(options.recoverFromClientTooOld).toBe(false)
    const sdkStore = createStore()
    const sdkLogger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => sdkLogger }
    const runtime = new RuntimeWaClient({ ...options, store: sdkStore, plugins: [] }, sdkLogger)
    try {
      // Run the actual SDK's auth/config builder, not just a mocked factory:
      // a Web version in these options throws before any socket is opened.
      const auth = (runtime as any).deps.authClient
      auth.credentials = credentials
      const comms = await auth.buildCommsConfig({})
      const login = proto.ClientPayload.decode(comms.noise.loginPayload)
      expect(login.userAgent?.appVersion).toMatchObject({ primary: 2, secondary: 26, tertiary: 37, quaternary: 73 })
    } finally { await sdkStore.destroy() }
  })

  test('a session Web override reaches the actual client factory', async () => {
    config.zapoWebVersion = '2.3000.1234567890'
    await service.connect(1)
    expect((service as any).clientFactory).toHaveBeenCalledWith(expect.objectContaining({ version: config.zapoWebVersion, recoverFromClientTooOld: true }), expect.any(Function), expect.any(Object))
  })

  test('a version change during client construction cancels the obsolete preparation', async () => {
    ;(service as any).clientFactory.mockImplementation(() => { config.zapoWebVersion = '2.3000.1234567890'; return client })
    await expect(service.connect(1)).rejects.toThrow('generation_changed')
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(client.connect).not.toHaveBeenCalled()
  })

  test('405 hands off to SDK without replacing the socket, releasing ownership or scheduling a second connect', async () => {
    jest.useFakeTimers()
    config.retryRequestDelayMs = 1_000
    await service.connect(1)
    await handlers.connection({ status: 'open' })
    const oldConnection = handlers.connection
    await oldConnection({ status: 'close', reason: 'failure_client_too_old', code: 405, isLogout: false })
    await oldConnection({ status: 'close', reason: 'failure_client_too_old', code: 405, isLogout: false })
    expect((service as any).connected).toBe(false)
    expect((service as any).socket).toBe(client)
    expect((service as any).reconnectTimer).toBeUndefined()
    await jest.advanceTimersByTimeAsync(10_000)
    expect(client.connect).toHaveBeenCalledTimes(1)
    await oldConnection({ status: 'open' })
    expect((service as any).connected).toBe(true)
    await jest.advanceTimersByTimeAsync(60_000)
    expect((service as any).clientFactory).toHaveBeenCalledTimes(1)
    expect(client.logout).not.toHaveBeenCalled()
    await handlers.connection({ status: 'close', reason: 'failure_client_too_old', code: 405, isLogout: false })
    await service.disconnect()
    await jest.advanceTimersByTimeAsync(60_000)
    expect(client.connect).toHaveBeenCalledTimes(1)
  })

  test('405 keeps the exclusive lease while recovering and a failed SDK fetch expires before a fenced retry', async () => {
    jest.useFakeTimers()
    config.useRedis = true; stubRedisOwnership()
    await service.connect(1)
    const lease = (service as any).lease
    await handlers.connection({ status: 'close', reason: 'failure_client_too_old', isLogout: false })
    expect(lease.release).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(44_999)
    expect(client.disconnect).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(lease.release).toHaveBeenCalledTimes(1)
    expect(client.connect).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(59_999)
    expect(client.connect).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1)
    expect(client.connect).toHaveBeenCalledTimes(2)
  })

  test.each(['manual', 'migrating', 'restoring', 'suspended', 'unregistered', 'lease-lost', 'changed'])('SDK recovery connect is fenced for %s', async state => {
    if (state === 'lease-lost' || state === 'unregistered') { config.useRedis = true; stubRedisOwnership() }
    await service.connect(1)
    const run = (service as any).clientFactory.mock.calls[0][1]
    // Injected factories do not decorate their Jest connect stub; exercise the actual runner explicitly.
    const networkConnect = jest.fn().mockResolvedValue(undefined)
    await run(networkConnect)
    await handlers.connection({ status: 'close', reason: 'failure_client_too_old', isLogout: false })
    if (state === 'manual') await service.disconnect()
    if (state === 'migrating' || state === 'restoring') config.sessionStorage = { backend: 'redis', owner: 'server_1', storageId: '12345678-1234-4234-8234-123456789abc', generation: 1, state }
    if (state === 'suspended') config.autoConnect = false
    if (state === 'unregistered') markSessionConfigRegistration(config, false)
    if (state === 'lease-lost') (service as any).lease.renew.mockResolvedValue(false)
    if (state === 'changed') config.zapoWebVersion = '2.3000.123'
    await expect(run(networkConnect)).rejects.toThrow()
    expect(networkConnect).toHaveBeenCalledTimes(1)
  })

  test('SDK reconnect gate rechecks generation after asynchronous config reads', async () => {
    await service.connect(1)
    const run = (service as any).clientFactory.mock.calls[0][1], network = jest.fn().mockResolvedValue(undefined)
    await run(network)
    await handlers.connection({ status: 'close', reason: 'failure_client_too_old', isLogout: false })
    let finish!: (value: typeof config) => void
    ;(service as any).getConfig.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const retry = run(network)
    while (!finish) await Promise.resolve()
    await service.disconnect()
    finish(config)
    await expect(retry).rejects.toThrow('zapo_operation_cancelled')
    expect(network).toHaveBeenCalledTimes(1)
  })

  test('actual SDK and wrapper recover 405 on the same client, using the fetched version without a competing reconnect', async () => {
    const sdkStore = createStore()
    const sdkLogger = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => sdkLogger }
    let runtime!: RuntimeWaClient, network!: jest.SpyInstance
    ;(service as any).clientFactory.mockImplementation((options: any, run: any, fence: any) => {
      runtime = new RuntimeWaClient({ ...options, store: sdkStore, plugins: [] }, sdkLogger)
      ;(runtime as any).deps.authClient.credentials = { meJid: `${phone}@s.whatsapp.net` }
      network = jest.spyOn((runtime as any).deps.connectionManager, 'connect').mockImplementation(async () => undefined)
      jest.spyOn(runtime.group, 'queryAllGroups').mockResolvedValue([])
      return guardZapoSdkConnect(runtime, run, fence)
    })
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, text: async () => '{"client_revision":1054999999}' } as Response)
    try {
      await service.connect(1)
      for (let i = 0; i < 30; i++) await Promise.resolve()
      runtime.emit('connection', { status: 'close', reason: 'failure_client_too_old', code: 405, isLogout: false })
      for (let i = 0; i < 80; i++) await Promise.resolve()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(network).toHaveBeenCalledTimes(2)
      expect((runtime as any).deps.authClient.versionOverride).toBe('2.3000.1054999999')
      expect((service as any).socket).toBe(runtime)
      expect((service as any).connected).toBe(true)
      expect((service as any).clientFactory).toHaveBeenCalledTimes(1)
      expect((service as any).reconnectTimer).toBeUndefined()
      expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'online')
    } finally { fetch.mockRestore(); await service.disconnect(); await sdkStore.destroy() }
  })

  test('an initial handshake rejection during 405 waits for SDK recovery instead of discarding the client', async () => {
    let rejectHandshake!: (error: Error) => void
    client.connect.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectHandshake = reject }))
    const first = service.connect(1)
    while (!handlers.connection) await new Promise(resolve => setImmediate(resolve))
    await handlers.connection({ status: 'close', reason: 'failure_client_too_old', isLogout: false })
    rejectHandshake(new Error('synthetic-405'))
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect((service as any).socket).toBe(client)
    expect(client.disconnect).not.toHaveBeenCalled()
    await handlers.connection({ status: 'open' })
    await expect(first).resolves.toBeUndefined()
    expect((service as any).clientFactory).toHaveBeenCalledTimes(1)
  })

  test('an open awaiting credential persistence cannot overwrite a later 405 recovery episode', async () => {
    await service.connect(1)
    let finish!: () => void
    client.getCredentials.mockReturnValue({ meJid: `${phone}@s.whatsapp.net` } as any)
    session.auth.save.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const oldOpen = handlers.connection({ status: 'open' })
    await handlers.connection({ status: 'close', reason: 'failure_client_too_old', isLogout: false })
    finish()
    await oldOpen
    expect((service as any).connected).toBe(false)
    expect((service as any).sdkRecovery.active).toBe(true)
    expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'offline')
    await (service as any).sdkRecovery.claim()
  })

  test('status writes serialize an in-flight online write before the newer offline write', async () => {
    await service.connect(1)
    let finish!: () => void
    const writes: string[] = []
    sessionStore.setStatus.mockImplementationOnce(async (_phone, status) => {
      await new Promise<void>(resolve => { finish = resolve })
      writes.push(status)
    }).mockImplementation(async (_phone, status) => { writes.push(status) })
    const open = handlers.connection({ status: 'open' })
    while (!finish) await Promise.resolve()
    const close = handlers.connection({ status: 'close', reason: 'failure_client_too_old', isLogout: false })
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(writes).toEqual([])
    finish()
    await Promise.all([open, close])
    expect(writes).toEqual(['online', 'offline'])
    expect((service as any).connected).toBe(false)
    expect((service as any).sdkRecovery.active).toBe(true)
  })

  test('waits for existing key persistence before loading auth or connecting', async () => {
    let finish!: (result: [string, string[]]) => void
    const scan = jest.fn().mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const store = (service as any).storeRegistry.get(config)
    registerZapoStatePreparation(store, { scan } as any, 'unoapi:zapo:')
    const connecting = service.connect(1)
    while (!scan.mock.calls.length) await new Promise((resolve) => setImmediate(resolve))
    expect(session.auth.load).not.toHaveBeenCalled()
    expect(client.connect).not.toHaveBeenCalled()
    finish(['0', []])
    await connecting
    expect(client.connect).toHaveBeenCalledTimes(1)
  })

  test.each([false, true])('online presence respects normal config and forces mobile available (mobile=%s)', async (mobile) => {
    jest.useFakeTimers()
    config.markOnlineOnConnect = false
    if (mobile) { config.mobilePrimaryDraftId = 'test-mobile'; config.mobilePrimaryImported = true }
    await service.connect(1)
    expect(client.presence.send).not.toHaveBeenCalled()
    await handlers.connection({ status: 'open' })
    await jest.advanceTimersByTimeAsync(0)
    expect(client.presence.send).toHaveBeenCalledWith('available')
    if (mobile) expect(client.presence.send).not.toHaveBeenCalledWith('unavailable')
    else expect(client.presence.send).toHaveBeenCalledWith('unavailable')
    await jest.advanceTimersByTimeAsync(3 * 60 * 60 * 1000)
    if (mobile) expect(client.presence.send.mock.calls).toEqual([['available'], ['available']])
    await service.disconnect()
    client.presence.send.mockClear()
    await jest.advanceTimersByTimeAsync(3 * 60 * 60 * 1000)
    expect(client.presence.send).not.toHaveBeenCalled()
  })

  test.each([false, true])('connection close stops presence (isLogout=%s)', async (isLogout) => {
    jest.useFakeTimers()
    await service.connect(1)
    await handlers.connection({ status: 'open' })
    await jest.advanceTimersByTimeAsync(0)
    await handlers.connection({ status: 'close', isLogout })
    client.presence.send.mockClear()
    await jest.advanceTimersByTimeAsync(3 * 60 * 60 * 1000)
    expect(client.presence.send).not.toHaveBeenCalled()
  })

  test.each([
    { reason: 'stream_error_device_removed', code: null, isLogout: true },
    { reason: 'stream_error_force_logout', code: 516, isLogout: true },
    { reason: 'stream_error_replaced', code: null, isLogout: false },
    { reason: undefined, code: undefined, isLogout: false },
  ])('logs safe disconnect diagnostics without changing status handling: %j', async event => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined)
    try {
      await service.connect(1)
      await handlers.connection({ status: 'open' })
      warn.mockClear()
      await handlers.connection({ status: 'close', ...event, credentials: { secret: 'DO_NOT_LOG' }, token: 'DO_NOT_LOG' })
      expect(warn).toHaveBeenCalledWith({
        phone, reason: event.reason ?? null, code: event.code ?? null,
        isLogout: event.isLogout, intentionalDisconnect: false, wasConnected: true,
      }, 'ZAPO_CONNECTION_CLOSED')
      expect(JSON.stringify(warn.mock.calls)).not.toContain('DO_NOT_LOG')
      expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, event.isLogout ? 'disconnected' : 'offline')
      warn.mockClear()
      await handlers.connection({ status: 'close', ...event })
      expect(warn).not.toHaveBeenCalled() // Superseded socket must not report a new close.
    } finally { warn.mockRestore() }
  })

  test('disconnect cancels a pending connect so a fresh attempt can generate QR', async () => {
    client.connect.mockReturnValueOnce(new Promise(() => undefined))
    const first = service.connect(1)
    const rejected = expect(first).rejects.toThrow('zapo_operation_cancelled')
    while (!handlers.auth_qr) await new Promise((resolve) => setImmediate(resolve))
    await service.disconnect()
    await rejected
    await service.connect(1)
    expect(client.connect).toHaveBeenCalledTimes(2)
  })

  test('a close event releases the pending handshake before reconnecting', async () => {
    client.connect.mockReturnValueOnce(new Promise(() => undefined))
    const first = service.connect(1)
    const rejected = expect(first).rejects.toThrow('zapo_operation_cancelled')
    while (!handlers.connection) await new Promise((resolve) => setImmediate(resolve))
    await handlers.connection({ status: 'close', isLogout: false })
    await rejected
    await service.connect(1)
    expect(client.connect).toHaveBeenCalledTimes(2)
  })

  test('logout invalidates the old socket so manual pairing cannot reuse it', async () => {
    await service.connect(1)
    await handlers.connection({ status: 'close', isLogout: true })
    await expect(service.requestPairingCode()).rejects.toThrow('zapo_client_not_connected')
    await service.connect(1)
    await expect(service.requestPairingCode()).resolves.toBe('1234-5678')
    expect(client.connect).toHaveBeenCalledTimes(2)
  })

  test('times out a stuck connection and allows another attempt', async () => {
    jest.useFakeTimers()
    client.connect.mockReturnValueOnce(new Promise(() => undefined))
    const first = service.connect(1)
    const rejected = expect(first).rejects.toThrow('zapo_connection_prompt_timeout')
    await jest.advanceTimersByTimeAsync(60_000)
    await rejected
    expect(client.disconnect).toHaveBeenCalled()
    await service.connect(1)
    expect(client.connect).toHaveBeenCalledTimes(2)
  })

  test('a timed-out pairing request does not block the next code request', async () => {
    jest.useFakeTimers()
    await service.connect(1)
    client.auth.requestPairingCode.mockReturnValueOnce(new Promise(() => undefined))
    const rejected = expect(service.requestPairingCode()).rejects.toThrow('zapo_pairing_code_timeout')
    await jest.advanceTimersByTimeAsync(30_000)
    await rejected
    await expect(service.requestPairingCode()).resolves.toBe('1234-5678')
  })

  test('requires a full history sync when connecting a new Zapo pairing', async () => {
    session.auth.load.mockResolvedValue(null)

    await service.connect(1)

    expect(session.auth.load).toHaveBeenCalledTimes(1)
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect((service as any).clientFactory).toHaveBeenCalledWith(expect.objectContaining({
      history: { enabled: true, requireFullSync: true },
      addons: { autoDecrypt: false },
      media: expect.objectContaining({
        processor: expect.any(Object),
        generateWaveform: true,
        normalizeVoiceNote: true,
      }),
    }), expect.any(Function), expect.any(Object))
    expect(Object.keys(handlers)).toEqual(expect.arrayContaining([
      'auth_qr',
      'connection',
      'message',
      'receipt',
      'picture',
      'voip_call_incoming',
    ]))
    expect(voipPlugin).toHaveBeenCalledWith({
      maxConcurrentCalls: expect.any(Number),
      logLevel: 'debug',
      preferWebRelayPort: false,
    })
  })

  test.each([
    ['default', false, false],
    ['wa_personal', false, true],
    ['wa_business', false, true],
    ['default', true, true],
    ['wa_personal', true, true],
    ['wa_business', true, true],
  ] as const)('selects relay port policy for profile=%s mobile-primary=%s', async (profile, mobile, preferWebRelayPort) => {
    config.zapoWebClientProfile = profile
    if (mobile) { config.mobilePrimaryDraftId = 'test-mobile'; config.mobilePrimaryImported = true }

    await service.connect(1)

    expect(voipPlugin).toHaveBeenCalledWith(expect.objectContaining({
      preferWebRelayPort,
    }))
  })

  test('reuses native Zapo credentials without requesting pairing history again', async () => {
    session.auth.load.mockResolvedValue({ meJid: `${phone}@s.whatsapp.net` } as never)

    await service.connect(1)

    expect((service as any).clientFactory).toHaveBeenCalledWith(expect.objectContaining({
      history: { enabled: true, requireFullSync: false },
    }), expect.any(Function), expect.any(Object))
    expect(client.connect).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['default', undefined, undefined],
    ['wa_personal', 'android tablet', 'e'],
    ['wa_business', 'IPAD', 'e'],
  ] as const)('maps persisted web profile %s into client identity options', async (profile, deviceBrowser, devicePlatform) => {
    config.zapoWebClientProfile = profile
    await service.connect(1)
    const options = (service as any).clientFactory.mock.calls[0][0]
    expect(options.deviceBrowser).toBe(deviceBrowser)
    expect(options.devicePlatform).toBe(devicePlatform)
    expect(client.connect).toHaveBeenCalledTimes(1)
  })

  test('releases the socket when connection fails after the QR prompt was emitted', async () => {
    let rejectConnect: (error: Error) => void = () => undefined
    client.connect.mockReturnValue(new Promise<void>((_resolve, reject) => {
      rejectConnect = reject
    }))

    const connecting = service.connect(1)
    await new Promise((resolve) => setImmediate(resolve))
    handlers.auth_qr({ qr: 'qr-after-connect-start' })
    await connecting

    rejectConnect(new Error('handshake failed'))
    await new Promise((resolve) => setImmediate(resolve))

    expect((service as any).socket).toBeUndefined()
    expect((service as any).messages).toBeUndefined()
    expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'offline')
    await service.disconnect()
  })

  test('returns control when the server requests a passkey signer', async () => {
    client.connect.mockReturnValue(new Promise<void>(() => undefined))

    const connecting = service.connect(1)
    await new Promise((resolve) => setImmediate(resolve))
    handlers.auth_passkey_required({ hasSigner: true })

    await expect(connecting).resolves.toBeUndefined()
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: { conversation: 'zapo_passkey_signer_ready' },
    })], 'status')
    await service.disconnect()
  })

  test.each([false, true])('persists incoming names only for mobile primary=%s', async (mobile) => {
    if (mobile) { config.mobilePrimaryDraftId = 'test-mobile'; config.mobilePrimaryImported = true }
    await service.connect(1)
    await handlers.message({
      key: { id: 'named-message', remoteJid: '111@lid', fromMe: false },
      pushName: 'Nome recebido', message: { conversation: 'oi' }, timestampSeconds: 1,
    })
    if (mobile) expect(session.contacts.upsert).toHaveBeenCalledWith(expect.objectContaining({ jid: '111@lid', pushName: 'Nome recebido' }))
    else expect(session.contacts.upsert).not.toHaveBeenCalled()
    expect(listener.process).toHaveBeenCalledWith(phone, expect.any(Array), 'notify')
  })

  test('a mobile contact storage failure does not discard the incoming message', async () => {
    config.mobilePrimaryDraftId = 'test-mobile'
    config.mobilePrimaryImported = true
    session.contacts.upsert.mockRejectedValue(new Error('storage unavailable'))
    await service.connect(1)
    await handlers.message({
      key: { id: 'name-failure', remoteJid: '111@lid', fromMe: false },
      pushName: 'Nome recebido', message: { conversation: 'oi' }, timestampSeconds: 1,
    })
    expect(listener.process).toHaveBeenCalledWith(phone, expect.any(Array), 'notify')
  })

  test('maps connection, message and receipt events to Uno listener contracts', async () => {
    await service.connect(1)
    await handlers.connection({ status: 'open', isNewLogin: false })
    await handlers.message({
      key: { id: 'in-1', remoteJid: '111@lid', remoteJidAlt: '5511@s.whatsapp.net', fromMe: false, isNewsletter: false },
      timestampSeconds: 1,
      message: { conversation: 'oi' },
    })
    await handlers.receipt({ messageIds: ['in-1'], chatJid: '111@lid', status: 'read', timestampMs: 2000 })
    await handlers.group({ groupJid: '120363@g.us', chatJid: '120363@g.us', action: 'subject' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(sessionStore.setStatus).toHaveBeenCalledWith(phone, 'online')
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: { conversation: `Connected with ${phone} using Zapo` },
    })], 'status')
    expect(listener.process).toHaveBeenCalledWith(phone, expect.any(Array), 'notify')
    expect(listener.process).toHaveBeenCalledWith(phone, expect.any(Array), 'update')
    expect(dataStore.setGroupMetada).toHaveBeenCalledWith('120363@g.us', expect.objectContaining({ subject: 'Equipe' }))
  })

  test('enriches an incoming webhook message with a username cached by LID', async () => {
    const lookup = jest.spyOn(zapoUsernameIndex, 'resolveByLid').mockResolvedValue('raulasalazart')
    config.useRedis = true
    stubRedisOwnership()
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'username-cache-1',
        remoteJid: '149396209594612@lid',
        remoteJidAlt: '573106677588@s.whatsapp.net',
        fromMe: false,
        isNewsletter: false,
      },
      timestampSeconds: 1,
      message: { conversation: 'oi' },
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({ senderUsername: 'raulasalazart' }),
    })], 'notify')
    expect(lookup).toHaveBeenCalledWith(phone, '149396209594612@lid', expect.any(Number), false)
    lookup.mockRestore()
  })

  test('learns the peer recipientUsername from a self-authored direct message', async () => {
    const touch = jest.spyOn(zapoUsernameIndex, 'touch').mockResolvedValue()
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'username-recipient-1',
        remoteJid: '149396209594612@lid',
        remoteJidAlt: '573106677588@s.whatsapp.net',
        recipientUsername: 'cliente.teste',
        fromMe: true,
        isGroup: false,
        isNewsletter: false,
      },
      timestampSeconds: 1,
      message: { conversation: 'oi' },
    })

    expect(touch).toHaveBeenCalledWith(phone, 'cliente.teste', '149396209594612@lid')
    touch.mockRestore()
  })

  test('learns participantUsername from group receipts', async () => {
    const touch = jest.spyOn(zapoUsernameIndex, 'touch').mockResolvedValue()
    await service.connect(1)

    await handlers.receipt({
      messageIds: ['group-username-1'],
      chatJid: '120363@g.us',
      participantJid: '149396209594612@lid',
      participantUsername: 'cliente.grupo',
      status: 'delivered',
      timestampMs: 2_000,
    })

    expect(touch).toHaveBeenCalledWith(phone, 'cliente.grupo', '149396209594612@lid')
    touch.mockRestore()
  })

  test('keeps the official own_username event in the temporal index', async () => {
    const touch = jest.spyOn(zapoUsernameIndex, 'touch').mockResolvedValue()
    session.auth.load.mockResolvedValue({ meJid: `${phone}@s.whatsapp.net`, meLid: '999@lid' } as never)
    await service.connect(1)

    await handlers.own_username({ kind: 'set', username: 'empresa.oficial' })

    expect(touch).toHaveBeenCalledWith(phone, 'empresa.oficial', '999@lid')
    touch.mockRestore()
  })

  test('marks incoming messages as read on receipt when configured', async () => {
    config.readOnReceipt = true
    await service.connect(1)

    const event = {
      key: { id: 'incoming-read-1', remoteJid: '111@lid', fromMe: false, isNewsletter: false },
      timestampSeconds: 1,
      message: { conversation: 'oi' },
    }
    await handlers.message(event)

    expect(client.message.sendReceipt).toHaveBeenCalledWith(event, { type: 'read' })
  })

  test('does not lose an incoming message when the optional read receipt fails', async () => {
    config.readOnReceipt = true
    client.message.sendReceipt.mockRejectedValue(new Error('receipt unavailable'))
    await service.connect(1)

    await expect(handlers.message({
      key: { id: 'incoming-read-failure', remoteJid: '111@lid', fromMe: false, isNewsletter: false },
      timestampSeconds: 1,
      message: { conversation: 'oi' },
    })).resolves.toBeUndefined()

    expect(listener.process).toHaveBeenCalledWith(phone, expect.any(Array), 'notify')
  })

  test('forwards the decrypted poll addon without also forwarding its encrypted placeholder', async () => {
    await service.connect(1)
    client.message.tryDecryptAddon.mockImplementation(async (event: any) => {
      await handlers.message_addon({
        key: event.key,
        targetMessageId: 'poll-parent-1',
        kind: 'poll_vote',
        decrypted: {
          kind: 'poll_vote',
          pollVote: {},
          selectedOptionNames: ['Zapo'],
        },
      })
    })

    await handlers.message({
      key: {
        id: 'poll-vote-1',
        remoteJid: '120363@g.us',
        participant: '94047083475061@lid',
        fromMe: true,
        isGroup: true,
        isNewsletter: false,
      },
      message: {
        pollUpdateMessage: {
          pollCreationMessageKey: { id: 'poll-parent-1' },
          vote: { encPayload: Uint8Array.from([1]), encIv: Uint8Array.from([2]) },
        },
      },
    })

    expect(client.message.tryDecryptAddon).toHaveBeenCalledTimes(1)
    expect(decryptZapoPollVoteWithJidFallback).not.toHaveBeenCalled()
    expect(listener.process).toHaveBeenCalledTimes(1)
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: {
        pollUpdateMessage: expect.objectContaining({
          vote: expect.objectContaining({ selectedOptionNames: ['Zapo'] }),
        }),
      },
    })], 'notify')
  })

  test('uses the legacy poll decryptor only after the official Zapo path produces no addon', async () => {
    jest.mocked(decryptZapoPollVoteWithJidFallback).mockResolvedValue({
      key: {
        id: 'poll-vote-legacy-1',
        remoteJid: '120363@g.us',
        participant: '94047083475061@lid',
        fromMe: false,
        isGroup: true,
        isNewsletter: false,
      },
      targetMessageId: 'poll-parent-1',
      kind: 'poll_vote',
      decrypted: {
        kind: 'poll_vote',
        pollVote: {},
        selectedOptionNames: ['Fallback'],
      },
    } as never)
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'poll-vote-legacy-1',
        remoteJid: '120363@g.us',
        participant: '94047083475061@lid',
        fromMe: false,
        isGroup: true,
        isNewsletter: false,
      },
      message: {
        pollUpdateMessage: {
          pollCreationMessageKey: { id: 'poll-parent-1' },
          vote: { encPayload: Uint8Array.from([1]), encIv: Uint8Array.from([2]) },
        },
      },
    })

    expect(client.message.tryDecryptAddon).toHaveBeenCalledTimes(1)
    expect(decryptZapoPollVoteWithJidFallback).toHaveBeenCalledTimes(1)
    expect(listener.process).toHaveBeenCalledWith(
      phone,
      [
        expect.objectContaining({
          message: {
            pollUpdateMessage: expect.objectContaining({
              vote: expect.objectContaining({ selectedOptionNames: ['Fallback'] }),
            }),
          },
        }),
      ],
      'notify',
    )
  })

  test('keeps the encrypted poll update as a fallback when Zapo emits no addon', async () => {
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'poll-vote-fallback-1',
        remoteJid: '120363@g.us',
        participant: '94047083475061@lid',
        fromMe: true,
        isGroup: true,
        isNewsletter: false,
      },
      message: {
        pollUpdateMessage: {
          pollCreationMessageKey: { id: 'poll-parent-1' },
          vote: { encPayload: Uint8Array.from([1]), encIv: Uint8Array.from([2]) },
        },
      },
    })

    expect(client.message.tryDecryptAddon).toHaveBeenCalledTimes(1)
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({ id: 'poll-vote-fallback-1' }),
    })], 'notify')
  })

  test('forwards persisted Zapo history inside the configured day window', async () => {
    const now = Date.now()
    config.ignoreHistoryMessages = false
    config.historyMaxAgeDays = 7
    session.threads.list.mockResolvedValue([{ jid: '111@lid' }])
    session.messages.listByThread.mockResolvedValue([{
      id: 'history-zapo-1',
      threadJid: '111@lid',
      fromMe: false,
      timestampMs: now - 24 * 60 * 60 * 1_000,
      messageBytes: proto.Message.encode({ conversation: 'histórico' }).finish(),
    }])
    await service.connect(1)

    await handlers.history_sync_chunk({
      progress: 100,
      messagesCount: 1,
      conversationsCount: 1,
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({ id: 'history-zapo-1', remoteJid: '111@lid' }),
      message: expect.objectContaining({ conversation: 'histórico' }),
    })], 'history')
  })

  test('replays persisted history on demand without requesting a new QR code', async () => {
    const now = Date.now()
    session.threads.list.mockResolvedValue([{ jid: '111@lid' }])
    session.messages.listByThread.mockResolvedValue([{
      id: 'history-replay-1',
      threadJid: '111@lid',
      fromMe: false,
      timestampMs: now,
      messageBytes: proto.Message.encode({ conversation: 'replay' }).finish(),
    }])
    await service.connect(1)

    await expect(service.fetchMessageHistory({
      replay_stored: true,
      force_replay: true,
      days: 3,
    })).resolves.toEqual({ forwarded: 1 })

    expect(client.message.requestHistorySync).not.toHaveBeenCalled()
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({ id: 'history-replay-1' }),
    })], 'history')
  })

  test('SQLite replay forwards bounded pages and acknowledges only callbacks that completed', async () => {
    const now = Date.now(), records = Array.from({ length: 453 }, (_, index) => ({ id: `page-${String(index).padStart(4, '0')}`, threadJid: '111@lid', fromMe: false, timestampMs: now - 1000,
      messageBytes: proto.Message.encode({ conversation: `synthetic-${index}` }).finish() }))
    registerZapoHistoryReader(session, async (_cutoff, cursor) => {
      const after = cursor ? records.findIndex(record => record.id === cursor.id) + 1 : 0, page = records.slice(after, after + 200), last = page.at(-1)
      return { records: page, ...(after + 200 < records.length && last ? { next: { timestampMs: last.timestampMs, id: last.id } } : {}) }
    })
    jest.spyOn(service as any, 'enrichMessageUsername').mockImplementation(async value => value)
    listener.process.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('synthetic-page-failure')).mockResolvedValue(undefined)
    await service.connect(1)
    await expect(service.fetchMessageHistory({ replay_stored: true, days: 7 })).rejects.toThrow('synthetic-page-failure')
    expect(listener.process.mock.calls.map(([, messages]) => messages.length)).toEqual([200, 200])
    expect((service as any).forwardedHistoryIds.size).toBe(200)
    listener.process.mockClear()
    await expect(service.fetchMessageHistory({ replay_stored: true, days: 7 })).resolves.toEqual({ forwarded: 253 })
    expect(listener.process.mock.calls.map(([, messages]) => messages.length)).toEqual([200, 53])
    expect((service as any).forwardedHistoryIds.size).toBe(453)
    expect(client.message.requestHistorySync).not.toHaveBeenCalled(); expect(client.message.send).not.toHaveBeenCalled()
  })

  test('waits for the final Zapo history chunk before forwarding persisted messages', async () => {
    config.ignoreHistoryMessages = false
    session.threads.list.mockResolvedValue([])
    await service.connect(1)

    await handlers.history_sync_chunk({ progress: 60, messagesCount: 1, conversationsCount: 1 })
    expect(session.threads.list).not.toHaveBeenCalled()

    await handlers.history_sync_chunk({ progress: 100, messagesCount: 1, conversationsCount: 1 })
    expect(session.threads.list).toHaveBeenCalledTimes(1)
  })

  test('retries persisted history when the listener fails before delivery confirmation', async () => {
    config.ignoreHistoryMessages = false
    session.threads.list.mockResolvedValue([{ jid: '111@lid' }])
    session.messages.listByThread.mockResolvedValue([{
      id: 'history-retry-1',
      threadJid: '111@lid',
      fromMe: false,
      timestampMs: Date.now(),
      messageBytes: proto.Message.encode({ conversation: 'tentar novamente' }).finish(),
    }])
    listener.process.mockRejectedValueOnce(new Error('webhook unavailable')).mockResolvedValue(undefined)
    await service.connect(1)

    await handlers.history_sync_chunk({ progress: 100, messagesCount: 1, conversationsCount: 1 })
    await handlers.history_sync_chunk({ progress: 100, messagesCount: 1, conversationsCount: 1 })

    expect(listener.process).toHaveBeenCalledTimes(2)
  })

  test('forwards unavailable view-once messages as an explicit placeholder', async () => {
    await service.connect(1)

    await handlers.message_unavailable({
      key: { id: 'view-once-1', remoteJid: '111@lid', fromMe: false },
      kind: 'view_once',
      timestampSeconds: 10,
      pushName: 'Contato',
    })

    expect(dataStore.setKey).toHaveBeenCalledWith(
      'view-once-1',
      expect.objectContaining({ remoteJid: '111@lid' }),
    )
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      messageStubParameters: ['view_once_unavailable'],
    })], 'notify')
  })

  test('forwards unavailable hosted messages as an explicit integration placeholder', async () => {
    await service.connect(1)

    await handlers.message_unavailable({
      key: { id: 'hosted-1', remoteJid: '111@lid', fromMe: false },
      kind: 'hosted',
      timestampSeconds: 11,
      pushName: 'Contato oficial',
    })

    expect(dataStore.setKey).toHaveBeenCalledWith(
      'hosted-1',
      expect.objectContaining({ remoteJid: '111@lid' }),
    )
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      messageStubParameters: ['hosted_message_unavailable'],
    })], 'notify')
  })

  test('waits for the recovered message when Zapo requested a placeholder resend', async () => {
    await service.connect(1)

    await handlers.message_unavailable({
      key: { id: 'other-1', remoteJid: '111@lid', fromMe: false },
      kind: 'other',
      resendRequested: true,
    })

    expect(listener.process).not.toHaveBeenCalled()
  })

  test.each(['other', 'bot'] as const)('forwards unrecoverable %s placeholders to the integration', async (kind) => {
    await service.connect(1)

    await handlers.message_unavailable({
      key: { id: `${kind}-1`, remoteJid: '111@lid', fromMe: false },
      kind,
      resendRequested: false,
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      messageStubParameters: ['hosted_message_unavailable'],
    })], 'notify')
  })

  test('seeds the exact Zapo PN and LID mappings from group metadata', async () => {
    client.group.queryAllGroups.mockResolvedValue([{
      id: '120363@g.us',
      subject: 'Equipe',
      participants: [{
        jid: '86110369755163@lid',
        phoneNumber: '556696328386@s.whatsapp.net',
      }],
    }] as never)
    await service.connect(1)

    await handlers.connection({ status: 'open', isNewLogin: false })
    await new Promise((resolve) => setImmediate(resolve))

    expect(dataStore.setJidMapping).toHaveBeenCalledWith(
      phone,
      '556696328386@s.whatsapp.net',
      '86110369755163@lid',
    )
  })

  test('bounds startup group-cache writes instead of fanning out every participant at once', async () => {
    const groups = Array.from({ length: 6 }, (_, i) => ({
      id: `group-${i}@g.us`, subject: `Group ${i}`,
      participants: Array.from({ length: 80 }, (_, n) => ({ jid: `lid-${i}-${n}@lid`, phoneNumber: `155500${i}${n}` })),
    }))
    client.group.queryAllGroups.mockResolvedValue(groups as never)
    let active = 0, peak = 0
    const write = async () => {
      active++; peak = Math.max(peak, active)
      await new Promise<void>(resolve => setImmediate(resolve))
      active--
    }
    dataStore.setGroupMetada.mockImplementation(write)
    dataStore.setJidMapping.mockImplementation(write)
    Object.assign(service as any, { unoStore: { dataStore }, socket: client, connected: true })

    await (service as any).syncGroupCache(client)

    expect(peak).toBeLessThanOrEqual(4)
    expect(dataStore.setGroupMetada).toHaveBeenCalledTimes(6)
    expect(dataStore.setJidMapping).toHaveBeenCalledTimes(480)
    expect(session.auth.save).not.toHaveBeenCalled()
  })

  test.each(['manual', 'generation', 'socket', 'store', 'draining', 'storage-generation'])('cancels optional group-cache hydration after yielding on %s', async reason => {
    client.group.queryAllGroups.mockResolvedValue([
      { id: 'first@g.us', participants: Array.from({ length: 20 }, (_p, n) => ({ jid: `member-${n}@lid`, phoneNumber: `155500${n}` })) },
      { id: 'second@g.us', participants: [] },
    ] as never)
    const state = service as any
    Object.assign(state, { unoStore: { dataStore }, socket: client, connected: true,
      config: { ...config, sessionStorage: { backend: 'sqlite', owner: 'server_1', storageId: 'synthetic-storage', generation: 1, state: 'active' } } })
    dataStore.setJidMapping.mockImplementation(async () => {
      if (dataStore.setJidMapping.mock.calls.length !== 1) return
      setImmediate(() => {
        if (reason === 'manual') state.intentionalDisconnect = true
        if (reason === 'generation') state.connectionGeneration++
        if (reason === 'socket') state.socket = undefined
        if (reason === 'store') state.unoStore = undefined
        if (reason === 'draining') state.acceptingEvents = false
        if (reason === 'storage-generation') state.config.sessionStorage.generation++
      })
    })

    await state.syncGroupCache(client)

    expect(dataStore.setGroupMetada).toHaveBeenCalledTimes(1)
    expect(dataStore.setJidMapping).toHaveBeenCalledTimes(4)
    expect(session.auth.save).not.toHaveBeenCalled()
  })

  test('enriches group messages with the subject cached in Redis', async () => {
    dataStore.getGroupMetada.mockResolvedValue({
      id: '120363363045088699@g.us',
      subject: 'Grupo correto',
      participants: [],
    })
    await service.connect(1)

    const message = await service.getMessageMetadata({
      key: { id: 'group-cached', remoteJid: '120363363045088699@g.us' },
      message: { conversation: 'mensagem' },
    })

    expect(message).toEqual(expect.objectContaining({
      groupMetadata: expect.objectContaining({ subject: 'Grupo correto' }),
    }))
    expect(client.group.queryGroupMetadata).not.toHaveBeenCalledWith('120363363045088699@g.us')
  })

  test('queries and caches group metadata before the webhook when Redis is cold', async () => {
    dataStore.getGroupMetada.mockResolvedValue(undefined)
    client.group.queryGroupMetadata.mockResolvedValue({
      id: '120363363045088699@g.us',
      subject: 'Grupo recuperado',
      participants: [],
    } as never)
    await service.connect(1)

    const message = await service.getMessageMetadata({
      key: { id: 'group-cold', remoteJid: '120363363045088699@g.us' },
      message: { conversation: 'mensagem offline' },
    })

    expect(message).toEqual(expect.objectContaining({
      groupMetadata: expect.objectContaining({ subject: 'Grupo recuperado' }),
    }))
    expect(dataStore.setGroupMetada).toHaveBeenCalledWith(
      '120363363045088699@g.us',
      expect.objectContaining({ subject: 'Grupo recuperado' }),
    )
  })

  test('persists complete Zapo credentials when pairing finishes', async () => {
    const credentials = { meJid: `${phone}@s.whatsapp.net` } as never
    await service.connect(1)

    await handlers.auth_paired({ credentials })

    expect(session.auth.save).toHaveBeenCalledWith(credentials)
  })

  test('replaces the QR prompt with a readable pairing-code image in pairing-code mode', async () => {
    config.connectionType = 'pairing_code'
    client.auth.requestPairingCode.mockImplementation(async () => {
      await handlers.auth_pairing_code({ code: '1234-5678' })
      return '1234-5678'
    })
    await service.connect(1)

    await handlers.auth_qr({ qr: 'qr-must-not-be-forwarded' })
    await new Promise((resolve) => setImmediate(resolve))

    expect(client.auth.requestPairingCode).toHaveBeenCalledWith(phone)
    expect(listener.process).toHaveBeenCalledTimes(1)
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: {
        imageMessage: expect.objectContaining({
          url: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
          mimetype: 'image/svg+xml',
          caption: 'Zapo pairing code',
        }),
      },
    })], 'qrcode')
  })

  test('keeps forwarding the native QR image in QR-code mode', async () => {
    config.connectionType = 'qrcode'
    await service.connect(1)
    let resolveQrForwarded = () => undefined
    const qrForwarded = new Promise<void>((resolve) => {
      resolveQrForwarded = resolve
    })
    listener.process.mockImplementation(async () => {
      resolveQrForwarded()
    })

    await handlers.auth_qr({ qr: 'native-zapo-qr' })
    await qrForwarded

    expect(client.auth.requestPairingCode).not.toHaveBeenCalled()
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: {
        imageMessage: expect.objectContaining({
          url: expect.stringMatching(/^data:image\/png;base64,/),
          mimetype: 'image/png',
          caption: 'Zapo pairing',
        }),
      },
    })], 'qrcode')
  })

  test('ignores stale QR events after disconnect while accepting a genuine reconnect', async () => {
    config.connectionType = 'qrcode'
    await service.connect(1)
    const staleQrHandler = handlers.auth_qr

    await service.disconnect()
    listener.process.mockClear()
    await staleQrHandler({ qr: 'stale-qr-after-disconnect' })
    await new Promise((resolve) => setImmediate(resolve))

    expect(listener.process).not.toHaveBeenCalled()

    await service.connect(1)
    const currentQrHandler = handlers.auth_qr
    let resolveCurrentQr = () => undefined
    const currentQr = new Promise<void>((resolve) => {
      resolveCurrentQr = resolve
    })
    listener.process.mockImplementation(async () => {
      resolveCurrentQr()
    })
    await currentQrHandler({ qr: 'current-qr-after-reconnect' })
    await currentQr

    expect(listener.process).toHaveBeenCalledTimes(1)
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: {
        imageMessage: expect.objectContaining({
          caption: 'Zapo pairing',
          mimetype: 'image/png',
        }),
      },
    })], 'qrcode')
  })

  test('marks the Zapo passkey bridge completed only after auth_paired', async () => {
    await service.connect(1)
    const factoryOptions = (service as any).clientFactory.mock.calls[0][0]
    const assertion = factoryOptions.signPasskeyAssertion(Uint8Array.from([7, 8]))
    await new Promise((resolve) => setImmediate(resolve))
    const bridgeId = (service as any).pendingPasskey.bridgeId

    await service.sendPasskeyResponse({
      credentialId: Buffer.from([1, 2]),
      assertionJson: '{}',
    })
    await assertion
    expect(updatePasskeyBridgeSession).not.toHaveBeenCalledWith(bridgeId, { status: 'completed' })

    await handlers.auth_paired({ credentials: { meJid: '111@lid' } })
    expect(updatePasskeyBridgeSession).toHaveBeenCalledWith(bridgeId, { status: 'completed' })
  })

  test('a stale bridge id cannot resolve a different pending signer or confirm another bridge', async () => {
    await service.connect(1)
    const factoryOptions = (service as any).clientFactory.mock.calls[0][0]
    const assertion = factoryOptions.signPasskeyAssertion(Uint8Array.from([7, 8]))
    await new Promise(resolve => setImmediate(resolve))
    const bridgeId = (service as any).pendingPasskey.bridgeId
    const payload = { credentialId: Buffer.from([1, 2]), assertionJson: '{}' }
    await expect(service.sendPasskeyResponse(payload, 'stale-bridge')).rejects.toThrow('passkey_bridge_session_mismatch')
    expect((service as any).pendingPasskey.bridgeId).toBe(bridgeId)
    await expect(service.sendPasskeyConfirmation('stale-bridge')).rejects.toThrow('passkey_bridge_session_mismatch')
    await service.sendPasskeyResponse(payload, bridgeId)
    await expect(assertion).resolves.toMatchObject({ credentialId: Uint8Array.from([1, 2]) })
    await expect(service.sendPasskeyConfirmation(bridgeId)).resolves.toMatchObject({ ok: { provider_managed_confirmation: true } })
  })

  test('forwards protocol messages such as edits and revokes', async () => {
    await service.connect(1)
    const event = {
      key: { id: 'protocol-1', remoteJid: '111@lid', fromMe: false },
      timestampSeconds: 10,
      message: { protocolMessage: { type: 0 } },
      protocolMessage: { type: 0 },
    }

    await handlers.message_protocol(event)

    expect(dataStore.setKey).toHaveBeenCalledWith('protocol-1', expect.objectContaining({ remoteJid: '111@lid' }))
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      message: event.message,
    })], 'notify')
  })

  test('moves the stored contact and Uno mapping when Zapo reports a LID rotation', async () => {
    session.contacts.getByJid.mockResolvedValue({
      jid: '111@lid',
      lid: '111@lid',
      phoneNumber: '5566111',
      lastUpdatedMs: 1,
    })
    await service.connect(1)

    await handlers.mex_notification({ kind: 'lid_change', oldLidJid: '111@lid', newLidJid: '222@lid' })

    expect(session.contacts.upsert).toHaveBeenCalledWith(expect.objectContaining({ jid: '222@lid', lid: '222@lid' }))
    expect(session.contacts.deleteByJid).toHaveBeenCalledWith('111@lid')
    expect(dataStore.setJidMapping).toHaveBeenCalledWith(phone, '5566111@s.whatsapp.net', '222@lid')
  })

  test('enriches a Zapo group sender LID with the stored phone number', async () => {
    session.contacts.getByJid.mockResolvedValue({ phoneNumber: '5566991112222' } as never)
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'group-1',
        remoteJid: '120363@g.us',
        participant: '123456789@lid',
        fromMe: false,
        isGroup: true,
        isNewsletter: false,
      },
      timestampSeconds: 1,
      message: { conversation: 'oi grupo' },
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({
        participant: '123456789@lid',
        participantAlt: '5566991112222@s.whatsapp.net',
      }),
    })], 'notify')
  })

  test('enriches the recipient of a phone-authored direct message from its LID', async () => {
    const touch = jest.spyOn(zapoUsernameIndex, 'touch').mockResolvedValue()
    session.contacts.getByJid.mockResolvedValue({ phoneNumber: '5566991112222' } as never)
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'own-1',
        remoteJid: '123456789@lid',
        fromMe: true,
        isGroup: false,
        isNewsletter: false,
      },
      timestampSeconds: 1,
      message: { conversation: 'mensagem enviada pelo aparelho' },
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({
        remoteJid: '123456789@lid',
        remoteJidAlt: '5566991112222@s.whatsapp.net',
        fromMe: true,
      }),
    })], 'notify')
    expect(dataStore.setJidMapping).toHaveBeenCalledWith(
      phone,
      '5566991112222@s.whatsapp.net',
      '123456789@lid',
    )
    expect(touch).not.toHaveBeenCalled()
    touch.mockRestore()
  })

  test('enriches an incoming direct message when Zapo only provides its LID', async () => {
    session.contacts.getByJid.mockResolvedValue({ phoneNumber: '556699554300' } as never)
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'incoming-lid-only',
        remoteJid: '123456789@lid',
        fromMe: false,
        isGroup: false,
        isNewsletter: false,
      },
      timestampSeconds: 1,
      message: { conversation: 'primeiro contato' },
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({
        remoteJid: '123456789@lid',
        remoteJidAlt: '556699554300@s.whatsapp.net',
        fromMe: false,
      }),
    })], 'notify')
    expect(dataStore.setJidMapping).toHaveBeenCalledWith(
      phone,
      '556699554300@s.whatsapp.net',
      '123456789@lid',
    )
  })

  test('preserves an existing legacy recipient PN in the Zapo envelope', async () => {
    await service.connect(1)

    await handlers.message({
      key: {
        id: 'own-legacy-pn',
        remoteJid: '11343495192601@lid',
        remoteJidAlt: '556699554300@s.whatsapp.net',
        fromMe: true,
        isGroup: false,
        isNewsletter: false,
      },
      timestampSeconds: 1,
      message: { conversation: 'eco pelo aparelho' },
    })

    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({
        remoteJidAlt: '556699554300@s.whatsapp.net',
      }),
    })], 'notify')
    expect(dataStore.setJidMapping).toHaveBeenCalledWith(
      phone,
      '556699554300@s.whatsapp.net',
      '11343495192601@lid',
    )
  })

  test('persists the canonical phone mapping learned from a Zapo receipt', async () => {
    session.contacts.getByJid.mockResolvedValue({ phoneNumber: '5566999554300' } as never)
    await service.connect(1)

    await handlers.receipt({
      messageIds: ['own-device-1'],
      chatJid: '11343495192601@lid',
      status: 'delivered',
      timestampMs: 2000,
    })

    expect(dataStore.setJidMapping).toHaveBeenCalledWith(
      phone,
      '5566999554300@s.whatsapp.net',
      '11343495192601@lid',
    )
  })

  test('filters individual and non-delivered group receipts according to session config', async () => {
    config.ignoreGroupIndividualReceipts = true
    config.groupOnlyDeliveredStatus = true
    await service.connect(1)

    await handlers.receipt({ messageIds: ['group-1'], chatJid: '120363@g.us', participantJid: '1@lid', status: 'delivered' })
    await handlers.receipt({ messageIds: ['group-1'], chatJid: '120363@g.us', status: 'read' })
    expect(listener.process).not.toHaveBeenCalledWith(phone, expect.any(Array), 'update')

    await handlers.receipt({ messageIds: ['group-1'], chatJid: '120363@g.us', status: 'delivered' })
    expect(listener.process).toHaveBeenCalledWith(phone, expect.any(Array), 'update')
  })

  test('delegates messages, contacts, history, privacy and app state operations', async () => {
    session.privacyToken.getByJid.mockResolvedValue({ token: Buffer.from('x') } as never)
    await service.connect(1)
    await handlers.connection({ status: 'open', isNewLogin: false })
    await expect(service.send({ to: '5566111', type: 'text', text: { body: 'oi' } }, {})).resolves.toEqual(expect.objectContaining({ ok: expect.any(Object) }))
    session.contacts.getByJid.mockResolvedValueOnce({
      jid: '111@lid',
      lid: '111@lid',
      phoneNumber: '5566111',
      displayName: 'Amor Vida',
      pushName: 'Amor',
      lastUpdatedMs: 1,
    })
    await expect(service.contacts(['5566111', 'invalid'])).resolves.toEqual([
      expect.objectContaining({
        status: 'valid',
        wa_id: '5566111',
        user_id: '111@lid',
        display_name: 'Amor Vida',
        push_name: 'Amor',
      }),
      expect.objectContaining({ status: 'invalid' }),
    ])
    session.contacts.getByJid.mockResolvedValueOnce({
      jid: '111@lid',
      lid: '111@lid',
      phoneNumber: '5566111',
      lastUpdatedMs: 1,
    })
    await expect(service.saveContact({
      phone_number: '5566111',
      full_name: 'Amor Vida',
      user_id: '111@lid',
    })).resolves.toEqual(expect.objectContaining({
      success: true,
      contact: expect.objectContaining({ phone_number: '5566111', user_id: '111@lid' }),
    }))
    expect(client.chat.set).toHaveBeenCalledWith(expect.objectContaining({
      schema: 'Contact',
      id: '5566111@s.whatsapp.net',
      fullName: 'Amor Vida',
    }))
    await expect(service.fetchMessageHistory({ count: 5 })).resolves.toEqual({ request_id: 'history-1' })
    await expect(service.fetchPrivacyTokens(['5566111@s.whatsapp.net'])).resolves.toEqual(expect.objectContaining({ stored: 1 }))
    await expect(service.requestPairingCode()).resolves.toBe('1234-5678')
    expect(client.auth.requestPairingCode).toHaveBeenCalledWith(phone)
    await service.resyncAppState()
    expect(client.chat.sync).toHaveBeenCalledTimes(1)
  })

  test('includes a cached username in numeric contact verification', async () => {
    const lookup = jest.spyOn(zapoUsernameIndex, 'resolveByLid').mockResolvedValue('raulasalazart')
    config.useRedis = true
    stubRedisOwnership()
    session.contacts.getByJid.mockResolvedValue({
      jid: '111@lid',
      lid: '111@lid',
      phoneNumber: '5566111',
      displayName: 'Raul',
      lastUpdatedMs: 1,
    } as never)
    await service.connect(1)

    await expect(service.contacts(['5566111'])).resolves.toEqual([
      expect.objectContaining({
        wa_id: '5566111',
        user_id: '111@lid',
        username: 'raulasalazart',
      }),
    ])
    expect(lookup).toHaveBeenCalledWith(phone, '111@lid', expect.any(Number), false)
    lookup.mockRestore()
  })

  test('resolves an uncached username through the official Zapo profile coordinator', async () => {
    const lookup = jest.spyOn(zapoUsernameIndex, 'resolve').mockResolvedValue(undefined)
    const touch = jest.spyOn(zapoUsernameIndex, 'touch').mockResolvedValue()
    client.profile.resolveUsername.mockResolvedValue({
      status: 'found',
      jid: '149396209594612@lid',
      username: 'cliente.teste',
      isBusiness: true,
      pnJid: '573106677588@s.whatsapp.net',
    } as never)
    session.contacts.getByJid.mockResolvedValue(undefined)
    await service.connect(1)

    await expect(service.contacts(['@cliente.teste'])).resolves.toEqual([
      expect.objectContaining({
        input: '@cliente.teste',
        user_id: '149396209594612@lid',
        username: 'cliente.teste',
        status: 'valid',
      }),
    ])
    expect(client.profile.resolveUsername).toHaveBeenCalledWith({ username: '@cliente.teste' })
    expect(touch).toHaveBeenCalledWith(phone, 'cliente.teste', '149396209594612@lid')
    expect(session.contacts.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        jid: '149396209594612@lid',
        phoneNumber: '573106677588',
        username: 'cliente.teste',
      }),
    )
    lookup.mockRestore()
    touch.mockRestore()
  })

  test('does not send while the Zapo socket is still pairing', async () => {
    await service.connect(1)

    await expect(service.send({ to: '5566111', type: 'text', text: { body: 'oi' } }, {}))
      .rejects.toThrow('zapo_client_not_connected')
    expect(client.message.send).not.toHaveBeenCalled()
  })

  test('reconciles silent transport drops and rebuilds after the grace period without logout', async () => {
    jest.useFakeTimers()
    await service.connect(1)
    await handlers.connection({ status: 'open', isNewLogin: false })
    client.getState.mockReturnValue({ connected: false, registered: true, hasQr: false, hasPairingCode: false })
    await jest.advanceTimersByTimeAsync(15_000)
    expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'offline')
    await expect(service.send({ to: '5566111', type: 'text', text: { body: 'oi' } }, {})).rejects.toThrow('zapo_client_not_connected')
    expect(client.disconnect).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(60_000)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(client.logout).not.toHaveBeenCalled()
    expect((service as any).reconnectTimer).toBeDefined()
  })

  test('does not rebuild when internal resume recovers during the grace period', async () => {
    jest.useFakeTimers()
    await service.connect(1)
    await handlers.connection({ status: 'open', isNewLogin: false })
    client.getState.mockReturnValue({ connected: false, registered: true, hasQr: false, hasPairingCode: false })
    await jest.advanceTimersByTimeAsync(15_000)
    client.getState.mockReturnValue({ connected: true, registered: true, hasQr: false, hasPairingCode: false })
    await jest.advanceTimersByTimeAsync(15_000)
    expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'online')
    expect(client.disconnect).not.toHaveBeenCalled()
    expect((service as any).connected).toBe(true)
  })

  test('three consecutive IQ timeouts recover transport but preserve the original send error', async () => {
    await service.connect(1)
    await handlers.connection({ status: 'open', isNewLogin: false })
    const error = new Error('query timeout (test) after 10000ms')
    client.message.send.mockRejectedValue(error)
    const payload = { to: '5566111', type: 'text', text: { body: 'oi' } }
    for (let i = 0; i < 3; i++) await expect(service.send(payload, {})).rejects.toBe(error)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(client.message.send).toHaveBeenCalledTimes(3)
    expect(client.logout).not.toHaveBeenCalled()
  })

  test('manual disconnect wins while transport recovery cleanup is pending', async () => {
    await service.connect(1)
    await handlers.connection({ status: 'open', isNewLogin: false })
    let finish!: () => void
    client.disconnect.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const recovering = (service as any).recoverTransport(client, 'test')
    await service.disconnect()
    finish()
    await recovering
    expect((service as any).reconnectTimer).toBeUndefined()
    expect((service as any).intentionalDisconnect).toBe(true)
  })

  test('releases ownership and rebuilds the socket after an unexpected close', async () => {
    jest.useFakeTimers()
    config.useRedis = true
    config.retryRequestDelayMs = 1_000
    const lease = {
      acquire: jest.fn().mockResolvedValue(true),
      renew: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    }
    ;(service as any).leaseFactory = jest.fn().mockReturnValue(lease)
    ;(service as any).maintenance = { pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }) }
    await service.connect(1)

    await handlers.connection({ status: 'close', isLogout: false })

    expect(lease.release).toHaveBeenCalledTimes(1)
    expect((service as any).socket).toBeUndefined()
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  test('registers an orphaned reconnecting client again when its socket opens', async () => {
    await service.connect(1)
    clients.delete(phone)

    await handlers.connection({ status: 'open', isNewLogin: false })

    expect(clients.get(phone)).toBe(service)
  })

  test('disconnects and logs out without touching the isolated Baileys rollback credentials', async () => {
    await service.connect(1)
    await service.logout()
    expect(client.logout).toHaveBeenCalledTimes(1)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'offline')
    expect((service as any).socket).toBeUndefined()
    expect((service as any).messages).toBeUndefined()
  })

  test('treats logout without a local socket as an idempotent disconnect', async () => {
    await expect(service.logout()).resolves.toBeUndefined()

    expect(client.logout).not.toHaveBeenCalled()
    expect((service as any).socket).toBeUndefined()
  })

  test('clears runtime ownership even when the Zapo socket disconnect fails', async () => {
    config.useRedis = true
    const lease = {
      acquire: jest.fn().mockResolvedValue(true),
      renew: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    }
    ;(service as any).leaseFactory = jest.fn().mockReturnValue(lease)
    ;(service as any).maintenance = { pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }) }
    client.disconnect.mockRejectedValue(new Error('socket close failed'))
    await service.connect(1)

    await expect(service.disconnect()).rejects.toThrow('socket close failed')

    expect((service as any).socket).toBeUndefined()
    expect(lease.release).toHaveBeenCalledTimes(1)
  })

  test('bounds replay deduplication state and clears it on disconnect', async () => {
    const forwardedHistoryIds = (service as any).forwardedHistoryIds
    for (let index = 0; index <= 100_000; index += 1) {
      forwardedHistoryIds.add(`message-${index}`)
    }

    expect(forwardedHistoryIds.size).toBe(100_000)
    expect(forwardedHistoryIds.has('message-0')).toBe(false)
    expect(forwardedHistoryIds.has('message-100000')).toBe(true)

    await service.connect(1)
    await service.disconnect()

    expect(forwardedHistoryIds.size).toBe(0)
  })

  test('owns Redis-backed sessions with a distributed lease and runs index maintenance', async () => {
    config.useRedis = true
    const lease = {
      acquire: jest.fn().mockResolvedValue(true),
      renew: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    }
    const maintenance = { pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }) }
    ;(service as any).leaseFactory = jest.fn().mockReturnValue(lease)
    ;(service as any).maintenance = maintenance

    await service.connect(1)
    await new Promise((resolve) => setImmediate(resolve))
    expect(lease.acquire).toHaveBeenCalledTimes(1)
    expect(maintenance.pruneMessageIndexBatch).toHaveBeenCalledWith(phone)

    await service.disconnect()
    expect(lease.release).toHaveBeenCalledTimes(1)
  })

  test('does not create a second Zapo socket when another worker owns the Redis session', async () => {
    config.useRedis = true
    const lease = {
      acquire: jest.fn().mockResolvedValue(false),
      renew: jest.fn(),
      release: jest.fn(),
    }
    ;(service as any).leaseFactory = jest.fn().mockReturnValue(lease)

    await expect(service.connect(1)).rejects.toMatchObject({ code: 409 })
    expect(client.connect).not.toHaveBeenCalled()
    expect(lease.release).not.toHaveBeenCalled()
  })

  test('retries after a stale Zapo ownership lease expires', async () => {
    jest.useFakeTimers()
    config.useRedis = true
    config.retryRequestDelayMs = 1_000
    const lease = {
      acquire: jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
      renew: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    }
    ;(service as any).leaseFactory = jest.fn().mockReturnValue(lease)
    ;(service as any).maintenance = { pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }) }
    clients.set(phone, service)

    await expect(service.connect(1)).rejects.toMatchObject({ code: 409 })
    await jest.advanceTimersByTimeAsync(1_000)

    expect(lease.acquire).toHaveBeenCalledTimes(2)
    expect(client.connect).toHaveBeenCalledTimes(1)
    await service.disconnect()
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  test('disconnects conservatively when Redis session ownership can no longer be confirmed', async () => {
    config.useRedis = true
    const lease = {
      acquire: jest.fn().mockResolvedValue(true),
      renew: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(true),
    }
    ;(service as any).leaseFactory = jest.fn().mockReturnValue(lease)
    ;(service as any).maintenance = { pruneMessageIndexBatch: jest.fn().mockResolvedValue({ scanned: 0, removed: 0 }) }
    await service.connect(1)

    await (service as any).handleRuntimeOwnershipLoss('lease_renewal_failed', new Error('redis_down'))

    expect(client.disconnect).toHaveBeenCalledTimes(1)
    expect(sessionStore.setStatus).toHaveBeenLastCalledWith(phone, 'offline')
  })

  test('rejects incoming calls through the official VoIP plugin and sends the configured reply', async () => {
    config.rejectCalls = 'Não atendemos chamadas por aqui.'
    config.messageCallsWebhook = 'Chamada recebida'
    await service.connect(1)

    await handlers.voip_call_incoming({
      callId: 'call-1',
      peerJid: '5511@s.whatsapp.net',
      callerPn: '5522@s.whatsapp.net',
    })

    expect(client.voip.rejectCall).toHaveBeenCalledWith('call-1')
    expect(client.message.send).toHaveBeenCalledWith('5522@s.whatsapp.net', {
      type: 'text', text: 'Não atendemos chamadas por aqui.',
    })
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({ remoteJid: '5522@s.whatsapp.net' }),
      message: { conversation: 'Chamada recebida' },
    })], 'notify')
  })

  test('keeps configured automatic call rejection ahead of the connected VoIP bridge', async () => {
    config.rejectCalls = 'Não atendemos chamadas por aqui.'
    config.rejectCallsWebhook = 'Tentou ligar no WhatsApp'
    await service.connect(1)
    const voiceBridge = { publishIncoming: jest.fn().mockReturnValue(true) }
    ;(service as any).voiceBridge = voiceBridge

    await handlers.voip_call_incoming({
      callId: 'call-auto-reject',
      peerJid: '5511@s.whatsapp.net',
      callerPn: '5522@s.whatsapp.net',
    })

    expect(client.voip.rejectCall).toHaveBeenCalledWith('call-auto-reject')
    expect(client.message.send).toHaveBeenCalledWith('5522@s.whatsapp.net', {
      type: 'text', text: 'Não atendemos chamadas por aqui.',
    })
    expect(voiceBridge.publishIncoming).not.toHaveBeenCalled()
    expect(listener.process).toHaveBeenCalledWith(phone, [expect.objectContaining({
      key: expect.objectContaining({ __unoapiSkipTypebot: true }),
      message: { conversation: 'Tentou ligar no WhatsApp' },
    })], 'notify')
  })

  test('resolves an incoming call LID to its phone number before forwarding the call identity', async () => {
    config.rejectCalls = 'Não atendemos chamadas por aqui.'
    session.contacts.getByJid.mockResolvedValue({
      jid: '11343495192601@lid',
      lid: '11343495192601@lid',
      phoneNumber: '5566996269251',
    } as never)
    await service.connect(1)

    await handlers.voip_call_incoming({
      callId: 'call-lid',
      peerJid: '11343495192601@lid',
    })

    expect(session.contacts.getByJid).toHaveBeenCalledWith('11343495192601@lid')
    expect(client.voip.rejectCall).toHaveBeenCalledWith('call-lid')
    expect(client.message.send).toHaveBeenCalledWith('5566996269251@s.whatsapp.net', {
      type: 'text', text: 'Não atendemos chamadas por aqui.',
    })
  })

  test('publishes the contact name and confirmed number with an incoming bridged call', async () => {
    session.contacts.getByJid.mockResolvedValue({
      jid: '11343495192601@lid',
      lid: '11343495192601@lid',
      phoneNumber: '556699554300',
      displayName: 'Joao da Silva',
      pushName: 'Joao',
    } as never)
    session.contacts.getByPhoneNumber.mockResolvedValue(null)
    await service.connect(1)
    const voiceBridge = { publishIncoming: jest.fn().mockReturnValue(true) }
    ;(service as any).voiceBridge = voiceBridge

    const call = {
      callId: 'call-with-name',
      peerJid: '11343495192601@lid',
      direction: 'incoming',
      mediaType: 'audio',
      canAccept: true,
    }
    await handlers.voip_call_incoming(call)

    expect(voiceBridge.publishIncoming).toHaveBeenCalledWith(call, {
      callerPn: '5566999554300',
      callerName: 'Joao da Silva',
      callerNameSource: 'display_name',
    })
  })

  test('downloads incoming media through the official Zapo coordinator as a raw storage buffer', async () => {
    client.message.downloadBytes.mockResolvedValue(Uint8Array.from([1, 2, 3]))
    let normalized: any
    listener.process.mockImplementation(async (_phone, messages) => {
      normalized = await service.getMessageMetadata(messages[0])
    })
    await service.connect(1)

    await handlers.message({
      key: { id: 'media-1', remoteJid: '111@lid', fromMe: false, isNewsletter: false },
      timestampSeconds: 1,
      message: { imageMessage: { mimetype: 'image/jpeg', directPath: '/media' } },
    })

    expect(client.message.downloadBytes).toHaveBeenCalled()
    expect(normalized.__unoapiMediaBytes).toEqual(Buffer.from([1, 2, 3]))
    expect(normalized.message.imageMessage.url).toBeUndefined()
  })

  test('downloads both objects of an audio sticker through SDK metadata, including nested replay envelopes', async () => {
    client.message.downloadBytes.mockResolvedValueOnce(Buffer.from('WEBP')).mockResolvedValueOnce(Buffer.from('OggS'))
    await service.connect(1)
    const normalized: any = await service.getMessageMetadata({
      key: { id: 'audio-sticker-provider', remoteJid: '111@lid', fromMe: true },
      message: { ephemeralMessage: { message: { audioStickerMessage: { message: { stickerMessage: {
        mimetype: 'image/webp', directPath: '/sticker', mediaKey: Buffer.alloc(32, 1),
        audioMessage: { mimetype: 'audio/ogg', directPath: '/audio', mediaKey: Buffer.alloc(32, 2), seconds: 2 },
      } } } } } },
    })
    expect(client.message.downloadBytes).toHaveBeenCalledTimes(2)
    expect(client.message.downloadBytes).toHaveBeenNthCalledWith(2, { audioMessage: expect.objectContaining({ directPath: '/audio', mediaKey: Buffer.alloc(32, 2) }) }, { maxBytes: 16 * 1024 * 1024 })
    expect(normalized.__unoapiMediaBytes).toEqual(Buffer.from('WEBP'))
    expect(normalized.__unoapiStickerAudioBytes).toEqual(Buffer.from('OggS'))
  })

  test('decrypts every carousel image and replaces the encrypted CDN URL with the S3 URL', async () => {
    client.message.downloadBytes.mockResolvedValue(Uint8Array.from([10, 20, 30]))
    await service.connect(1)
    const message: any = {
      key: { id: 'carousel-zapo-1', remoteJid: '111@lid', fromMe: false },
      message: {
        interactiveMessage: {
          carouselMessage: {
            cards: [{
              header: {
                imageMessage: {
                  url: 'https://mmg.whatsapp.net/card.enc',
                  directPath: '/card.enc',
                  mediaKey: { 1: 2, 0: 1 },
                  mimetype: 'image/jpeg',
                },
              },
            }],
          },
        },
      },
    }

    const normalized: any = await service.getMessageMetadata(message)

    expect(client.message.downloadBytes).toHaveBeenCalledWith({
      imageMessage: expect.objectContaining({
        directPath: '/card.enc',
        mediaKey: Uint8Array.from([1, 2]),
      }),
    })
    expect(mediaStore.saveMediaBuffer).toHaveBeenCalledWith(
      `${phone}/carousel-zapo-1-carousel-0.jpeg`,
      Buffer.from([10, 20, 30]),
      'image/jpeg',
    )
    expect(normalized.message.interactiveMessage.carouselMessage.cards[0].header.imageMessage.url)
      .toBe(`https://s3.example.test/${phone}/carousel-zapo-1-carousel-0.jpeg`)
  })

  test('restores replayed media bytes before using the official Zapo downloader', async () => {
    client.message.downloadBytes.mockResolvedValue(Uint8Array.from([4, 5, 6]))
    await service.connect(1)

    const normalized: any = await service.getMessageMetadata({
      key: { id: 'media-echo-1', remoteJid: '111@lid', fromMe: true },
      messageTimestamp: 123,
      pushName: 'Eu',
      message: {
        imageMessage: {
          mimetype: 'image/jpeg',
          directPath: '/media-echo',
          url: 'https://mmg.whatsapp.net/encrypted',
          mediaKey: { 1: 2, 0: 1 },
        },
      },
    })

    expect(client.message.downloadBytes).toHaveBeenCalledWith(expect.objectContaining({
      imageMessage: expect.objectContaining({
        directPath: '/media-echo',
        mediaKey: Uint8Array.from([1, 2]),
      }),
    }))
    expect(normalized.__unoapiMediaBytes).toEqual(Buffer.from([4, 5, 6]))
  })

  test('downloads a replayed PDF wrapped in documentWithCaptionMessage', async () => {
    client.message.downloadBytes.mockResolvedValue(Uint8Array.from([7, 8, 9]))
    await service.connect(1)

    const normalized: any = await service.getMessageMetadata({
      key: { id: 'pdf-1', remoteJid: '111@lid', fromMe: false },
      message: {
        documentWithCaptionMessage: {
          message: {
            documentMessage: {
              mimetype: 'application/pdf',
              fileName: 'ofertas.pdf',
              directPath: '/document',
              mediaKey: { 1: 2, 0: 1 },
            },
          },
        },
      },
    })

    expect(client.message.downloadBytes).toHaveBeenCalledWith(expect.objectContaining({
      documentMessage: expect.objectContaining({
        fileName: 'ofertas.pdf',
        mediaKey: Uint8Array.from([1, 2]),
      }),
    }))
    expect(normalized.__unoapiMediaBytes).toEqual(Buffer.from([7, 8, 9]))
  })

  test('bridges the official Zapo passkey signer to the existing Uno assertion endpoint', async () => {
    await service.connect(1)
    const options = (service as any).clientFactory.mock?.calls?.[0]?.[0]
      || (client as any)
    const factoryOptions = (service as any).clientFactory.mock.calls[0][0]
    const assertion = factoryOptions.signPasskeyAssertion(Uint8Array.from([7, 8]))
    await new Promise((resolve) => setImmediate(resolve))

    await expect(service.sendPasskeyResponse({
      credentialId: Buffer.from([1, 2]),
      assertionJson: '{"authenticatorData":"x"}',
    })).resolves.toEqual(expect.objectContaining({ ok: expect.objectContaining({ success: true }) }))
    await expect(assertion).resolves.toEqual({
      credentialId: Uint8Array.from([1, 2]),
      webauthnAssertion: Uint8Array.from(Buffer.from('{"authenticatorData":"x"}')),
    })
    await expect(service.sendPasskeyConfirmation()).resolves.toEqual({
      ok: { success: true, provider_managed_confirmation: true },
    })
    expect(options).toBeDefined()
  })
})
