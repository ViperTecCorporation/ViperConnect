import fetch from 'node-fetch'
import type { Readable } from 'stream'
import mime from 'mime-types'
import type { DataStore } from '../data_store'
import type { MediaStore } from '../media_store'
import { UNOAPI_MEDIA_PUBLIC_URL, UNOAPI_MEDIA_SOURCE, UNOAPI_MEDIA_STORAGE_KEY } from './outgoing_media_input'

// This is auxiliary work AFTER a provider ACK. Never share its failure with a
// fresh network send, or retain the entire document again with arrayBuffer().
export const OUTGOING_MEDIA_COMPLETION_TIMEOUT_MS = 60_000

export async function completeOutgoingMedia(
  phone: string, id: string, media: any, mimetype: string, dataStore: DataStore, mediaStore: MediaStore,
): Promise<any> {
  const mediaKey = `${phone}/${id}`
  const cached = await dataStore.loadMediaPayload(id)
  if (cached?.id === mediaKey && cached.mime_type === mimetype) return cached
  const link = `${media?.link || ''}`.trim()
  const payload = { filename: media?.filename, caption: media?.caption, id: mediaKey, mime_type: mimetype }
  if (`${media?.[UNOAPI_MEDIA_STORAGE_KEY] || ''}`.trim()) {
    const staged = { ...payload, url: `${media?.[UNOAPI_MEDIA_PUBLIC_URL] || link}`.trim() }
    await dataStore.setMediaPayload(id, staged)
    return staged
  }
  // Existing media IDs need no second download. Preserve that public contract,
  // but never leak the internal Base64 staging fields into an echo.
  if (!link) {
    const existing = { ...media }
    delete existing[UNOAPI_MEDIA_STORAGE_KEY]
    delete existing[UNOAPI_MEDIA_SOURCE]
    delete existing[UNOAPI_MEDIA_PUBLIC_URL]
    delete existing.base64
    return existing
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), OUTGOING_MEDIA_COMPLETION_TIMEOUT_MS)
  let body: Readable | undefined
  try {
    const response = await fetch(link, { signal: controller.signal, method: 'GET' })
    body = response.body as Readable | undefined // node-fetch v2 exposes a Node stream, not a Web ReadableStream.
    if (!response.ok) throw new Error(`outgoing_media_completion_http_${response.status}`)
    if (!body) throw new Error('outgoing_media_completion_body_missing')
    const saved = await mediaStore.saveMediaStream(`${mediaKey}.${mime.extension(mimetype)}`, body,
      mimetype, true, OUTGOING_MEDIA_COMPLETION_TIMEOUT_MS)
    if (!saved) throw new Error('outgoing_media_completion_write_failed')
    await dataStore.setMediaPayload(id, payload)
    return payload
  } finally {
    clearTimeout(timer)
    controller.abort()
    body?.destroy()
  }
}
