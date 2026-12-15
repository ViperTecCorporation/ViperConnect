import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { Config } from '../config'
import { closeSessionDatabase, getSessionSqlitePath, readSessionDatabase } from './database'
import { SessionStorageError } from './types'
import { syncStorageDirectory } from './migration'

const names = ['session.sqlite-wal', 'session.sqlite-shm', 'session.sqlite']
const invalid = (): never => { throw new SessionStorageError(409, 'session_storage_delete_files_invalid') }
const exists = async (path: string) => lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })

/** Resolve exact UUID-derived files; no user paths, recursive removal or symlink traversal. */
async function inspectPath(phone: string, config: Config) {
  const file = getSessionSqlitePath(phone, config), directory = dirname(file), root = resolve(config.baseStore)
  if (!relative(root, directory) || isAbsolute(relative(root, directory)) || relative(root, directory).split(sep).includes('..')) invalid()
  let current = root
  const rootInfo = await exists(root)
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) invalid()
  const realRoot = await realpath(root)
  for (const part of relative(root, directory).split(sep)) {
    current = resolve(current, part)
    const info = await exists(current)
    if (!info) return { directory, present: false }
    if (!info.isDirectory() || info.isSymbolicLink()) invalid()
    const rel = relative(realRoot, await realpath(current))
    if (isAbsolute(rel) || rel.split(sep).includes('..')) invalid()
  }
  const entries = await readdir(directory)
  if (entries.some(entry => !names.includes(entry))) invalid()
  for (const entry of entries) {
    const info = await lstat(resolve(directory, entry))
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) invalid()
  }
  return { directory, present: true }
}

export async function inspectDeletionFiles(phone: string, config: Config, resuming: boolean) {
  const location = await inspectPath(phone, config), file = getSessionSqlitePath(phone, config)
  if (!location.present || !await exists(file)) {
    if (!resuming) invalid()
    return
  }
  try { readSessionDatabase(phone, config, () => undefined) } // verifies identity without schema changes
  catch { invalid() }
}

export async function eraseDeletionFiles(phone: string, config: Config, check: () => Promise<void>) {
  closeSessionDatabase(getSessionSqlitePath(phone, config))
  const location = await inspectPath(phone, config)
  if (!location.present) { await check(); return }
  for (const name of names) {
    await check(); await inspectPath(phone, config)
    await unlink(resolve(location.directory, name)).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  await check()
  await rmdir(location.directory) // refuses unexpected concurrent files; never recursive
  await syncStorageDirectory(dirname(location.directory))
}
