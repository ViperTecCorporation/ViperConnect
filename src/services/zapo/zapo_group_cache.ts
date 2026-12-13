import type { WaClient } from 'zapo-js'
import type { DataStore } from '../data_store'
import { normalizeZapoPhoneJid } from './zapo_contact_resolver'

export const ZAPO_GROUP_CACHE_CONCURRENCY = 4

type GroupCacheSync = {
  client: Pick<WaClient, 'group'>
  dataStore: Pick<DataStore, 'setGroupMetada' | 'setJidMapping'>
  phone: string
  active(): boolean
  groupJid?: string
  yieldControl?(): Promise<void>
}

type CacheParticipant = { lid?: string; jid?: string; id?: string; phoneNumber?: string; phone_number?: string; pn?: string }
type CacheGroup = { id?: string; jid?: string; groupJid?: string; participants?: readonly CacheParticipant[] }

/** Optional cache hydration must not enqueue the entire roster at once. No
 * auth/crypto access or network retry; already-started writes are awaited. */
export async function syncZapoGroupCache(input: GroupCacheSync): Promise<void> {
  if (!input.active()) return
  const groups: readonly CacheGroup[] = input.groupJid
    ? [await input.client.group.queryGroupMetadata(input.groupJid)]
    : await input.client.group.queryAllGroups()
  if (!input.active()) return
  const yieldControl = input.yieldControl || (() => new Promise<void>(resolve => setImmediate(resolve)))
  for (const group of groups) {
    if (!input.active()) return
    const jid = `${group?.id || group?.jid || group?.groupJid || ''}`
    if (jid) await input.dataStore.setGroupMetada(jid, group)
    if (!input.active()) return
    const participants = group?.participants || []
    for (let offset = 0; offset < participants.length; offset += ZAPO_GROUP_CACHE_CONCURRENCY) {
      if (!input.active()) return
      const batch = await Promise.allSettled(participants.slice(offset, offset + ZAPO_GROUP_CACHE_CONCURRENCY).map(async participant => {
        if (!input.active()) return
        const lid = [participant?.lid, participant?.jid, participant?.id]
          .map(value => `${value || ''}`.trim()).find(value => value.endsWith('@lid'))
        const phoneJid = normalizeZapoPhoneJid(`${participant?.phoneNumber || participant?.phone_number || participant?.pn || ''}`)
        if (lid && phoneJid) await input.dataStore.setJidMapping?.(input.phone, phoneJid, lid)
      }))
      const failed = batch.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
      await yieldControl()
      if (!input.active()) return
    }
    // Groups with no roster still yield between metadata writes.
    if (!participants.length) {
      await yieldControl()
      if (!input.active()) return
    }
  }
}
