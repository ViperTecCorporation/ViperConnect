import { SessionStoragePanel } from '../../frontend/features/session_storage'

const phone = '9990100000200', storageId = '93b7b52a-64a9-4b56-b871-76adcdfac120'
const status = { backend: 'sqlite', state: 'offline', storageId, generation: 1, unlinked: true, autoConnect: false, deletion: { available: true } }
const form = () => {
  const data = new FormData()
  for (const [key, value] of Object.entries({ phone, storageId, generation: '1', confirm: 'on', deleteHistory: 'on' })) data.set(key, value)
  return data
}

test('renders an explicit destructive modal with exact phone, two confirmations, and S3 scope', async () => {
  const api = { request: jest.fn(async () => status) }, panel = new SessionStoragePanel(api as any, jest.fn())
  await panel.action('storage-delete-open', phone)
  const html = panel.dialog()
  expect(html).toContain('data-form="storage-delete"'); expect(html).toContain('name="phone"'); expect(html).toContain('name="deleteHistory"'); expect(html).toContain('name="confirm"')
  expect(html).toContain('Não há desfazer'); expect(html).toContain('Backups e mídias no S3 permanecem')
  expect(html).toContain('storage-actions--end'); expect(html).not.toContain('data-form="storage-backup"')
})

test.each(['phone', 'storageId', 'generation', 'confirm', 'deleteHistory'])('refuses missing or stale %s without requesting deletion', async key => {
  const api = { request: jest.fn(async () => status) }, panel = new SessionStoragePanel(api as any, jest.fn())
  await panel.load(phone); api.request.mockClear()
  const data = form(); data.delete(key)
  await panel.submit('storage-delete', data)
  expect(api.request).not.toHaveBeenCalled(); expect(panel.error).toBeTruthy()
})

test('submits once, does not claim success from acceptance, and refreshes list only after a confirmed result', async () => {
  const task = { id: 'task', phone, operation: 'delete', status: 'running' }
  const api = { request: jest.fn().mockResolvedValueOnce(status).mockResolvedValueOnce(task) }, deleted = jest.fn(async () => {})
  const panel = new SessionStoragePanel(api as any, jest.fn(), 0, () => false, deleted)
  await panel.load(phone); await panel.submit('storage-delete', form())
  expect(api.request).toHaveBeenLastCalledWith(`/v15.0/${phone}/storage/deletions`, { method: 'POST', body: JSON.stringify({ phone, storageId, generation: 1, confirm: true, deleteHistory: true }) })
  expect(deleted).not.toHaveBeenCalled(); expect(panel.notice).toContain('pendente')
  api.request.mockResolvedValueOnce({ ...task, status: 'ready', result: { deleted: true } })
  await panel.checkTask()
  expect(deleted).toHaveBeenCalledWith(phone); expect(panel.status).toBeUndefined()
  panel.reset()
})

test('timeout does not automatically retry or hide the uncertain result', async () => {
  const api = { request: jest.fn().mockResolvedValueOnce(status).mockRejectedValueOnce(new Error('timeout')) }, deleted = jest.fn(async () => {})
  const panel = new SessionStoragePanel(api as any, jest.fn(), 0, () => false, deleted)
  await panel.load(phone); await panel.submit('storage-delete', form())
  expect(api.request).toHaveBeenCalledTimes(2); expect(deleted).not.toHaveBeenCalled(); expect(panel.error).toContain('Não houve repetição automática')
  panel.reset()
})

test('permits explicit recovery while deleting, but not a backup or active primary deletion', async () => {
  const api = { request: jest.fn().mockResolvedValue({ ...status, state: 'deleting' }) }, panel = new SessionStoragePanel(api as any, jest.fn(), 0)
  await panel.load(phone); api.request.mockClear()
  await panel.submit('storage-backup', form()); expect(api.request).not.toHaveBeenCalled()
  expect(panel.html(phone)).toContain('Retomar exclusão permanente')
  panel.status!.deletion = { available: false }
  await panel.submit('storage-delete', form()); expect(api.request).not.toHaveBeenCalled()
  panel.reset()
})
