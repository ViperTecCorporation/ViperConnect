import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, symlinkSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { defaultConfig } from '../../src/services/config'
import { openSessionDatabase, closeAllSessionDatabases, getSessionSqlitePath } from '../../src/services/session_storage/database'
import { inspectDeletionFiles, eraseDeletionFiles } from '../../src/services/session_storage/deletion_files'

const phone = '9990100000200'
let root: string
const config = () => ({ ...defaultConfig, baseStore: root, sessionStorage: { backend: 'sqlite' as const, storageId: randomUUID(), owner: 'server_1', generation: 1, state: 'offline' as const, fixture: true } })
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'viper-storage-delete-')) })
afterEach(() => { closeAllSessionDatabases(); if (!resolve(root).startsWith(resolve(tmpdir(), 'viper-storage-delete-'))) throw new Error('unsafe test cleanup'); rmSync(root, { recursive: true, force: true }) })

test('deletes only the selected DB/WAL/SHM and directory, preserving another session and backup', async () => {
  const selected = config(), other = config()
  openSessionDatabase(phone, selected, { create: true }).putValue('history', 'synthetic')
  openSessionDatabase('9990100000201', other, { create: true }).putValue('untouched', 'other')
  const backup = join(root, 'backup.viperstorage'); writeFileSync(backup, 'synthetic-backup')
  closeAllSessionDatabases()
  await inspectDeletionFiles(phone, selected, false)
  const check = jest.fn(async () => {})
  await eraseDeletionFiles(phone, selected, check)
  expect(existsSync(dirname(getSessionSqlitePath(phone, selected)))).toBe(false)
  expect(existsSync(getSessionSqlitePath('9990100000201', other))).toBe(true); expect(existsSync(backup)).toBe(true)
  expect(check).toHaveBeenCalled()
})

test('missing DB is accepted only on a previously fenced retry', async () => {
  const selected = config()
  await expect(inspectDeletionFiles(phone, selected, false)).rejects.toThrow('files_invalid')
  await expect(inspectDeletionFiles(phone, selected, true)).resolves.toBeUndefined()
  await expect(eraseDeletionFiles(phone, selected, async () => {})).resolves.toBeUndefined()
})

test('refuses a foreign phone identity before deletion', async () => {
  const selected = config(); openSessionDatabase('9990100000201', selected, { create: true }); closeAllSessionDatabases()
  await expect(inspectDeletionFiles(phone, selected, false)).rejects.toThrow('files_invalid')
  expect(existsSync(getSessionSqlitePath(phone, selected))).toBe(true)
})

test('refuses unexpected artifacts instead of recursively erasing them', async () => {
  const selected = config(); openSessionDatabase(phone, selected, { create: true }); closeAllSessionDatabases()
  const artifact = join(dirname(getSessionSqlitePath(phone, selected)), 'recovery.sqlite'); writeFileSync(artifact, 'preserve')
  await expect(inspectDeletionFiles(phone, selected, false)).rejects.toThrow('files_invalid')
  await expect(eraseDeletionFiles(phone, selected, async () => {})).rejects.toThrow('files_invalid')
  expect(existsSync(artifact)).toBe(true)
})

test('refuses a symlink/junction to another session directory', async () => {
  const selected = config(), target = join(root, 'other'); mkdirSync(target)
  const directory = dirname(getSessionSqlitePath(phone, selected)); mkdirSync(dirname(directory))
  symlinkSync(target, directory, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(eraseDeletionFiles(phone, selected, async () => {})).rejects.toThrow('files_invalid')
  expect(existsSync(target)).toBe(true)
})

test('lost fence prevents unlinking the database', async () => {
  const selected = config(); openSessionDatabase(phone, selected, { create: true }); closeAllSessionDatabases()
  await expect(eraseDeletionFiles(phone, selected, async () => { throw new Error('lease lost') })).rejects.toThrow('lease lost')
  expect(existsSync(getSessionSqlitePath(phone, selected))).toBe(true)
})
