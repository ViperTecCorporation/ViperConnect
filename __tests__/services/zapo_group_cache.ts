import { syncZapoGroupCache, ZAPO_GROUP_CACHE_CONCURRENCY } from '../../src/services/zapo/zapo_group_cache'

const participant = (n: number) => ({ jid: `member-${n}@lid`, phoneNumber: `155500${n}` })
const create = (groups: unknown[] = []) => {
  const queryAllGroups = jest.fn().mockResolvedValue(groups), queryGroupMetadata = jest.fn().mockResolvedValue(groups[0])
  const setGroupMetada = jest.fn().mockResolvedValue(undefined), setJidMapping = jest.fn().mockResolvedValue(undefined)
  const input = {
    client: { group: { queryAllGroups, queryGroupMetadata } }, dataStore: { setGroupMetada, setJidMapping },
    phone: '15550000001', active: () => true, yieldControl: jest.fn(async () => undefined),
  } as unknown as Parameters<typeof syncZapoGroupCache>[0]
  return { input, queryAllGroups, queryGroupMetadata, setGroupMetada, setJidMapping }
}

test('writes one group at a time with at most four roster writes and yields between batches', async () => {
  const groups = Array.from({ length: 6 }, (_, i) => ({ id: `group-${i}@g.us`, participants: Array.from({ length: 80 }, (_p, n) => participant(i * 80 + n)) }))
  const { input, setGroupMetada, setJidMapping } = create(groups)
  let active = 0, peak = 0
  const write = async () => { active++; peak = Math.max(peak, active); await new Promise<void>(resolve => setImmediate(resolve)); active-- }
  setGroupMetada.mockImplementation(write); setJidMapping.mockImplementation(write)
  await syncZapoGroupCache(input)
  expect(ZAPO_GROUP_CACHE_CONCURRENCY).toBe(4)
  expect(peak).toBe(4)
  expect(setGroupMetada.mock.calls.map(([jid]) => jid)).toEqual(groups.map(g => g.id))
  expect(setJidMapping).toHaveBeenCalledTimes(480)
  expect(input.yieldControl).toHaveBeenCalledTimes(120)
})

test('preserves complete metadata and exact PN/LID mappings without mutating provider objects', async () => {
  const group = { groupJid: 'group@g.us', subject: 'Synthetic group', participants: [
    { lid: 'canonical@lid', jid: 'other@lid', phoneNumber: '556696328386@s.whatsapp.net' },
    { id: 'alias@lid', phone_number: '1555111' },
    { jid: 'invalid@s.whatsapp.net', pn: '1555222' },
    { lid: 'missing-phone@lid' },
  ] }
  const before = JSON.stringify(group), { input, setGroupMetada, setJidMapping } = create([group])
  await syncZapoGroupCache(input)
  expect(setGroupMetada).toHaveBeenCalledWith('group@g.us', group)
  expect(setJidMapping.mock.calls).toEqual([
    ['15550000001', '556696328386@s.whatsapp.net', 'canonical@lid'],
    ['15550000001', '1555111@s.whatsapp.net', 'alias@lid'],
  ])
  expect(JSON.stringify(group)).toBe(before)
})

test('does not query or persist when the invocation is already obsolete', async () => {
  const { input, queryAllGroups, setGroupMetada } = create([{ id: 'g@g.us' }])
  input.active = () => false
  await syncZapoGroupCache(input)
  expect(queryAllGroups).not.toHaveBeenCalled(); expect(setGroupMetada).not.toHaveBeenCalled()
})

test('rechecks current generation after a delayed group-list result', async () => {
  const { input, queryAllGroups, setGroupMetada } = create()
  let active = true
  input.active = () => active
  queryAllGroups.mockImplementation(async () => { active = false; return [{ id: 'g@g.us' }] })
  await syncZapoGroupCache(input)
  expect(setGroupMetada).not.toHaveBeenCalled()
})

test('manual cancellation after yielding stops future mappings and groups', async () => {
  const { input, setGroupMetada, setJidMapping } = create([
    { id: 'first@g.us', participants: Array.from({ length: 20 }, (_p, n) => participant(n)) }, { id: 'second@g.us' },
  ])
  let active = true
  input.active = () => active
  input.yieldControl = jest.fn(async () => { active = false })
  await syncZapoGroupCache(input)
  expect(setGroupMetada).toHaveBeenCalledTimes(1); expect(setJidMapping).toHaveBeenCalledTimes(4)
})

test('cancellation during the metadata write prevents starting its roster', async () => {
  const { input, setGroupMetada, setJidMapping } = create([{ id: 'g@g.us', participants: [participant(1)] }])
  let active = true
  input.active = () => active
  setGroupMetada.mockImplementation(async () => { active = false })
  await syncZapoGroupCache(input)
  expect(setJidMapping).not.toHaveBeenCalled()
})

test('awaits already-started writes before propagating an unchanged storage error and starts no later batch', async () => {
  const { input, setJidMapping } = create([{ id: 'g@g.us', participants: Array.from({ length: 9 }, (_p, n) => participant(n)) }])
  const failure = new Error('synthetic write failed'); let complete = 0
  setJidMapping.mockImplementation(async (_phone, _pn, lid) => {
    if (lid === 'member-0@lid') throw failure
    await new Promise<void>(resolve => setImmediate(resolve)); complete++
  })
  await expect(syncZapoGroupCache(input)).rejects.toBe(failure)
  expect(complete).toBe(3); expect(setJidMapping).toHaveBeenCalledTimes(4)
})

test('a targeted provider 403 remains an error, with no retry or cache mutation', async () => {
  const { input, queryAllGroups, queryGroupMetadata, setGroupMetada } = create()
  const forbidden = Object.assign(new Error('group metadata forbidden'), { statusCode: 403 })
  input.groupJid = 'g@g.us'; queryGroupMetadata.mockRejectedValue(forbidden)
  await expect(syncZapoGroupCache(input)).rejects.toBe(forbidden)
  expect(queryGroupMetadata).toHaveBeenCalledTimes(1); expect(queryAllGroups).not.toHaveBeenCalled(); expect(setGroupMetada).not.toHaveBeenCalled()
})

test('groups with no participants yield instead of forming a metadata-only microtask storm', async () => {
  const { input, setGroupMetada, setJidMapping } = create([{ id: 'first@g.us' }, { jid: 'second@g.us', participants: [] }])
  await syncZapoGroupCache(input)
  expect(setGroupMetada).toHaveBeenCalledTimes(2); expect(setJidMapping).not.toHaveBeenCalled()
  expect(input.yieldControl).toHaveBeenCalledTimes(2)
})

test('the default yield lets socket work run before a large synchronous roster has finished', async () => {
  const { input, setJidMapping } = create([{ id: 'g@g.us', participants: Array.from({ length: 1000 }, (_p, n) => participant(n)) }])
  delete input.yieldControl
  let heartbeat = false, writesAfterHeartbeat = 0
  const pending = setImmediate(() => { heartbeat = true })
  setJidMapping.mockImplementation(async () => { if (heartbeat) writesAfterHeartbeat++ })
  try {
    await syncZapoGroupCache(input)
    expect(heartbeat).toBe(true)
    expect(writesAfterHeartbeat).toBeGreaterThan(0)
    expect(setJidMapping).toHaveBeenCalledTimes(1000)
  } finally { clearImmediate(pending) }
})
