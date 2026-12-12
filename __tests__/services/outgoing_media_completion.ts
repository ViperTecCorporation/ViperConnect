jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }))

import { Readable } from 'stream'
import fetch from 'node-fetch'
import { mock } from 'jest-mock-extended'
import type { DataStore } from '../../src/services/data_store'
import type { MediaStore } from '../../src/services/media_store'
import { completeOutgoingMedia, OUTGOING_MEDIA_COMPLETION_TIMEOUT_MS } from '../../src/services/messages/outgoing_media_completion'
import { UNOAPI_MEDIA_PUBLIC_URL, UNOAPI_MEDIA_SOURCE, UNOAPI_MEDIA_STORAGE_KEY } from '../../src/services/messages/outgoing_media_input'

const phone = '14155550101', id = 'synthetic-media', mime = 'application/vnd.android.package-archive'
const media = { link: 'http://media.invalid/synthetic.apk', filename: 'synthetic.apk', caption: 'Synthetic document' }
const fetchMock = fetch as unknown as jest.Mock

function fixture() {
  const dataStore = mock<DataStore>(), mediaStore = mock<MediaStore>()
  mediaStore.saveMediaStream.mockImplementation(async (_key, stream) => {
    for await (const _chunk of stream) { /* consume without retaining the document */ }
    return true
  })
  const response = { ok: true, status: 200, body: Readable.from([Buffer.alloc(64)]), arrayBuffer: jest.fn(() => { throw new Error('whole-buffer download forbidden') }) }
  fetchMock.mockResolvedValue(response)
  return { dataStore, mediaStore, response, run: (input = media, type = mime) => completeOutgoingMedia(phone, id, input, type, dataStore, mediaStore) }
}

beforeEach(() => jest.resetAllMocks())
afterEach(() => jest.useRealTimers())

test('streams a production-sized synthetic document with bounded chunks, preserves metadata and never calls arrayBuffer', async () => {
  const f = fixture(), size = 17_935_382
  let read = 0, largestChunk = 0, chunks = 0
  f.response.body = Readable.from((function* () {
    for (let offset = 0; offset < size; offset += 65536) yield Buffer.alloc(Math.min(65536, size - offset))
  })())
  f.mediaStore.saveMediaStream.mockImplementation(async (_key, stream) => {
    for await (const chunk of stream) { read += chunk.length; chunks++; largestChunk = Math.max(largestChunk, chunk.length) }
    return true
  })
  await expect(f.run()).resolves.toEqual({ filename: media.filename, caption: media.caption, id: `${phone}/${id}`, mime_type: mime })
  expect(read).toBe(size)
  expect(chunks).toBeGreaterThan(200)
  expect(largestChunk).toBeLessThanOrEqual(65536)
  expect(f.response.arrayBuffer).not.toHaveBeenCalled()
  expect(f.mediaStore.saveMediaBuffer).not.toHaveBeenCalled()
  expect(f.mediaStore.saveMediaStream).toHaveBeenCalledWith(`${phone}/${id}.apk`, f.response.body, mime, true, OUTGOING_MEDIA_COMPLETION_TIMEOUT_MS)
  expect(f.dataStore.setMediaPayload).toHaveBeenCalledWith(id, expect.objectContaining({ id: `${phone}/${id}`, mime_type: mime }))
  expect(f.response.body.destroyed).toBe(true)
})

test('reuses only matching session/message/MIME metadata, without opening HTTP again', async () => {
  const f = fixture(), cached = { id: `${phone}/${id}`, mime_type: mime, filename: 'cached.apk' }
  f.dataStore.loadMediaPayload.mockResolvedValue(cached)
  await expect(f.run()).resolves.toBe(cached)
  expect(fetchMock).not.toHaveBeenCalled()
  expect(f.mediaStore.saveMediaStream).not.toHaveBeenCalled()
})

test.each([
  { id: `14155550102/${id}`, mime_type: mime },
  { id: `${phone}/another-message`, mime_type: mime },
  { id: `${phone}/${id}`, mime_type: 'audio/ogg' },
  { id: `${phone}/${id}` },
])('does not reuse unrelated or incomplete metadata %#', async cached => {
  const f = fixture()
  f.dataStore.loadMediaPayload.mockResolvedValue(cached)
  await f.run()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(f.mediaStore.saveMediaStream).toHaveBeenCalledTimes(1)
})

test('Base64 staged media uses its existing public URL, never repeats upload or exposes internal fields', async () => {
  const f = fixture()
  const result = await f.run({ ...media, [UNOAPI_MEDIA_STORAGE_KEY]: `${phone}/${id}.apk`, [UNOAPI_MEDIA_SOURCE]: 'base64',
    [UNOAPI_MEDIA_PUBLIC_URL]: 'https://media.invalid/public.apk', base64: 'not-echoed' } as any)
  expect(result).toEqual({ filename: media.filename, caption: media.caption, id: `${phone}/${id}`, mime_type: mime, url: 'https://media.invalid/public.apk' })
  expect(fetchMock).not.toHaveBeenCalled()
  expect(f.mediaStore.saveMediaStream).not.toHaveBeenCalled()
})

test('media-ID sources keep the existing echo contract and strip private staging data', async () => {
  const f = fixture()
  const result = await f.run({ id: 'existing-media-id', filename: media.filename, [UNOAPI_MEDIA_SOURCE]: 'base64',
    [UNOAPI_MEDIA_PUBLIC_URL]: 'private-url', base64: 'not-echoed' } as any)
  expect(result).toEqual({ id: 'existing-media-id', filename: media.filename })
  expect(fetchMock).not.toHaveBeenCalled()
  expect(f.dataStore.setMediaPayload).not.toHaveBeenCalled()
})

test.each([403, 404, 500])('HTTP %s never persists successful cache metadata and closes the response', async status => {
  const f = fixture()
  fetchMock.mockResolvedValue({ ...f.response, ok: false, status })
  await expect(f.run()).rejects.toThrow(`outgoing_media_completion_http_${status}`)
  expect(f.dataStore.setMediaPayload).not.toHaveBeenCalled()
  expect(f.mediaStore.saveMediaStream).not.toHaveBeenCalled()
  expect(f.response.body.destroyed).toBe(true)
})

test('a missing HTTP body never produces successful metadata', async () => {
  const f = fixture()
  fetchMock.mockResolvedValue({ ok: true, body: null })
  await expect(f.run()).rejects.toThrow('outgoing_media_completion_body_missing')
  expect(f.dataStore.setMediaPayload).not.toHaveBeenCalled()
})

test.each(['false', 'throw'])('upload failure (%s) releases the stream and never persists metadata', async mode => {
  const f = fixture()
  if (mode === 'false') f.mediaStore.saveMediaStream.mockResolvedValue(false)
  else f.mediaStore.saveMediaStream.mockRejectedValue(new Error('synthetic upload failure'))
  await expect(f.run()).rejects.toThrow(mode === 'false' ? 'outgoing_media_completion_write_failed' : 'synthetic upload failure')
  expect(f.response.body.destroyed).toBe(true)
  expect(f.dataStore.setMediaPayload).not.toHaveBeenCalled()
})

test('metadata failure is observable and closes HTTP; the provider send is outside this service', async () => {
  const f = fixture()
  f.dataStore.setMediaPayload.mockRejectedValue(new Error('synthetic metadata unavailable'))
  await expect(f.run()).rejects.toThrow('synthetic metadata unavailable')
  expect(f.response.body.destroyed).toBe(true)
})

test('cache lookup failure does not silently overwrite another cache entry', async () => {
  const f = fixture()
  f.dataStore.loadMediaPayload.mockRejectedValue(new Error('synthetic storage unavailable'))
  await expect(f.run()).rejects.toThrow('synthetic storage unavailable')
  expect(fetchMock).not.toHaveBeenCalled()
})

test('a pending GET has a separate 60-second deadline; aborts and leaves no timer or metadata', async () => {
  jest.useFakeTimers()
  const f = fixture()
  fetchMock.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('synthetic deadline'), { name: 'AbortError' })))
  }))
  const pending = expect(f.run()).rejects.toMatchObject({ name: 'AbortError' })
  await jest.advanceTimersByTimeAsync(OUTGOING_MEDIA_COMPLETION_TIMEOUT_MS - 1)
  const signal = fetchMock.mock.calls[0][1].signal
  expect(signal.aborted).toBe(false)
  await jest.advanceTimersByTimeAsync(1)
  await pending
  expect(signal.aborted).toBe(true)
  expect(jest.getTimerCount()).toBe(0)
  expect(f.dataStore.setMediaPayload).not.toHaveBeenCalled()
})

test('an interrupted response body aborts the streaming upload and releases the connection', async () => {
  const f = fixture()
  f.response.body = Readable.from((async function* () { yield Buffer.alloc(32); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) })())
  await expect(f.run()).rejects.toMatchObject({ code: 'ECONNRESET' })
  expect(f.response.body.destroyed).toBe(true)
  expect(f.dataStore.setMediaPayload).not.toHaveBeenCalled()
})
