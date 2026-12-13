import fs from 'node:fs'
import { resolve } from 'node:path'
import { DEFAULT_SESSION_STORAGE_ROOT, LEGACY_SESSION_STORAGE_ROOT, storageCapability, storageRoot } from '../../src/services/session_storage/capability'

// These fixtures emulate Linux Docker paths even when Jest runs on Windows.
jest.mock('node:path', () => {
  const actual = jest.requireActual('node:path')
  return { ...actual, resolve: actual.posix.resolve, parse: actual.posix.parse }
})

const names = ['SESSION_STORAGE_ROOT', 'SESSION_STORAGE_DEFAULT', 'SESSION_STORAGE_PERSISTENT', 'UNOAPI_BASE_STORE', 'UNOAPI_SERVER_NAME', 'UNOAPI_STORAGE_WORKER_ID'] as const
const previous = Object.fromEntries(names.map(key => [key, process.env[key]]))
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const engine = () => ({ available: true, version: '3.53.4' })
let mounts: string
beforeEach(() => {
  for (const key of names) delete process.env[key]
  process.env.UNOAPI_SERVER_NAME = 'synthetic_worker'
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
  mounts = `25 1 8:1 / / rw - ext4 /dev/root rw\n26 25 8:1 /volumes/sessions ${storageRoot()} rw - ext4 /dev/root rw`
  jest.spyOn(fs, 'existsSync').mockReturnValue(true)
  jest.spyOn(fs, 'readFileSync').mockImplementation(() => mounts)
  jest.spyOn(fs, 'openSync').mockReturnValue(42)
  jest.spyOn(fs, 'closeSync').mockImplementation(() => undefined)
  jest.spyOn(fs, 'unlinkSync').mockImplementation(() => undefined)
})
afterEach(() => {
  jest.restoreAllMocks()
  Object.defineProperty(process, 'platform', platform)
  for (const key of names) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]
})

test('new sessions default to SQLite and its dedicated path with a verified volume, without storage ENVs', () => {
  process.env.UNOAPI_BASE_STORE = '/legacy-data'
  expect(storageRoot()).toBe(resolve(DEFAULT_SESSION_STORAGE_ROOT))
  expect(DEFAULT_SESSION_STORAGE_ROOT).toBe('/home/u/app/session-data')
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: true, defaultBackend: 'sqlite', reason: undefined, root: DEFAULT_SESSION_STORAGE_ROOT })
  expect(fs.openSync).toHaveBeenCalledWith(expect.stringContaining('.storage-write-probe-'), 'wx', 0o600)
})

test.each([undefined, ''])('a verified Linux worker mount supports the default server identity without naming ENVs (server=%s)', server => {
  delete process.env.UNOAPI_SERVER_NAME
  if (server !== undefined) process.env.UNOAPI_SERVER_NAME = server
  const value = storageCapability(engine)
  expect(value).toMatchObject({ sqliteAvailable: true, defaultBackend: 'sqlite',
    workerIdentity: { valid: true, server: 'server_1', worker: 'server_1' } })
  expect(value.configurationExample.env).toContain('UNOAPI_SERVER_NAME=server_1')
  expect(value.configurationExample.env).not.toContain('worker_1')
  expect(fs.openSync).toHaveBeenCalledWith(expect.stringContaining('.storage-write-probe-'), 'wx', 0o600)
})

test('a missing server name never adopts a different storage alias or probes its volume', () => {
  delete process.env.UNOAPI_SERVER_NAME
  process.env.UNOAPI_STORAGE_WORKER_ID = 'worker_1'
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis',
    reason: 'session_storage_worker_identity_ambiguous', workerIdentity: { server: 'server_1', worker: 'worker_1' } })
  expect(fs.openSync).not.toHaveBeenCalled()
})

test('whitespace identity is invalid rather than being trimmed into a different routing default', () => {
  process.env.UNOAPI_SERVER_NAME = ' '
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis', reason: 'session_storage_server_name_required' })
  expect(fs.openSync).not.toHaveBeenCalled()
})

test('legacy mounted volumes retain their root during upgrades, including when a new volume is also present', () => {
  mounts += `\n27 25 8:1 /volumes/legacy ${LEGACY_SESSION_STORAGE_ROOT} rw - ext4 /dev/root rw`
  expect(storageRoot()).toBe(LEGACY_SESSION_STORAGE_ROOT)
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: true, root: LEGACY_SESSION_STORAGE_ROOT })
  expect(storageCapability(engine).configurationExample.compose).toContain(`zapo-sessions:${LEGACY_SESSION_STORAGE_ROOT}`)
  // Moving the SAME volume to the new mount is explicit, never an automatic copy.
  process.env.SESSION_STORAGE_ROOT = DEFAULT_SESSION_STORAGE_ROOT
  expect(storageRoot()).toBe(DEFAULT_SESSION_STORAGE_ROOT)
  expect(storageCapability(engine).sqliteAvailable).toBe(true)
})

test('a legacy directory without a persistent mount does not override the new default', () => {
  mounts += `\n27 25 0:1 / ${LEGACY_SESSION_STORAGE_ROOT} rw - tmpfs tmpfs rw`
  expect(storageRoot()).toBe(DEFAULT_SESSION_STORAGE_ROOT)
  jest.mocked(fs.readFileSync).mockImplementation(() => { throw Error('mountinfo unavailable') })
  expect(storageRoot()).toBe(DEFAULT_SESSION_STORAGE_ROOT)
  expect(storageCapability(engine).sqliteAvailable).toBe(false)
})

test('configuration examples use the actual worker identity and explicitly configured root', () => {
  process.env.UNOAPI_SERVER_NAME = 'server_1'
  process.env.SESSION_STORAGE_ROOT = DEFAULT_SESSION_STORAGE_ROOT
  const value = storageCapability(engine)
  expect(value.configurationExample.env).toContain('UNOAPI_SERVER_NAME=server_1')
  expect(value.configurationExample.env).not.toContain('worker_1')
  expect(value.configurationExample.env).toContain(`SESSION_STORAGE_ROOT=${DEFAULT_SESSION_STORAGE_ROOT}`)
})

test('a missing mount falls back to Redis without writing files, including when ENVs assert persistence', () => {
  mounts = '25 1 8:1 / / rw - ext4 /dev/root rw'
  for (const asserted of [false, true]) {
    if (asserted) process.env.SESSION_STORAGE_PERSISTENT = 'true'
    expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis', reason: 'session_storage_persistent_mount_not_detected' })
  }
  expect(fs.openSync).not.toHaveBeenCalled()
})

test.each(['tmpfs', 'ramfs', 'overlay'])('a %s mount is not accepted as persistent SQLite storage', filesystem => {
  mounts = `26 25 0:1 / ${storageRoot()} rw - ${filesystem} memory rw`
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis' })
  expect(fs.openSync).not.toHaveBeenCalled()
})

test('a volatile nested mount cannot inherit persistence from an enclosing disk mount', () => {
  process.env.SESSION_STORAGE_ROOT = '/app/session-data'
  mounts = '26 25 8:1 /volumes/app /app rw - ext4 /dev/root rw'
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: true, defaultBackend: 'sqlite' })
  jest.mocked(fs.openSync).mockClear()
  mounts += '\n27 26 0:1 / /app/session-data rw - tmpfs tmpfs rw'
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis' })
  expect(fs.openSync).not.toHaveBeenCalled()
})

test('an explicitly configured root remains supported and must be mounted', () => {
  process.env.SESSION_STORAGE_ROOT = '/custom-sessions'
  expect(storageCapability(engine).sqliteAvailable).toBe(false)
  mounts = `26 25 8:1 /volumes/sessions ${storageRoot()} rw - ext4 /dev/root rw`
  expect(storageRoot()).toBe(resolve('/custom-sessions'))
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: true, defaultBackend: 'sqlite' })
})

test('an explicit Redis default remains Redis without disabling migration capability', () => {
  process.env.SESSION_STORAGE_DEFAULT = 'redis'
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: true, defaultBackend: 'redis' })
})

test('an explicit persistence opt-out disables SQLite even with a valid mount', () => {
  process.env.SESSION_STORAGE_PERSISTENT = 'false'
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis' })
  expect(fs.openSync).not.toHaveBeenCalled()
})

test('a missing directory or read-only volume cannot become the SQLite default', () => {
  jest.mocked(fs.existsSync).mockReturnValue(false)
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis' })
  expect(fs.openSync).not.toHaveBeenCalled()
  jest.mocked(fs.existsSync).mockReturnValue(true)
  jest.mocked(fs.openSync).mockImplementation(() => { throw new Error('read-only filesystem') })
  expect(storageCapability(engine)).toMatchObject({ sqliteAvailable: false, defaultBackend: 'redis', reason: 'session_storage_volume_not_writable' })
})
