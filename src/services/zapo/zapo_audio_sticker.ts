import { createHash } from 'node:crypto'
import type { WaClient } from 'zapo-js'
import type { Store } from '../store'
import logger from '../logger'
import { normalizeMessageContent } from '../transformer/message_type'
import { BASE_URL } from '../../defaults'

const MAX_AUDIO_BYTES = 16 * 1024 * 1024
const audioOf = (message: any) => (normalizeMessageContent(message?.message) as any)?.stickerMessage?.audioMessage

/** The SDK resolves the sticker image only. Its nested audio is a separate encrypted object. */
export async function downloadZapoStickerAudio(phone: string, message: any, coordinator: Pick<WaClient['message'], 'downloadBytes'>): Promise<void> {
  const audio = audioOf(message)
  if (!audio) return
  try {
    const bytes = await coordinator.downloadBytes({ audioMessage: audio }, { maxBytes: MAX_AUDIO_BYTES })
    if (!bytes?.byteLength || bytes.byteLength > MAX_AUDIO_BYTES) throw new Error('invalid_sticker_audio_size')
    message.__unoapiStickerAudioBytes = bytes
  } catch {
    message.__unoapiStickerAudioError = 'download_failed'
    logger.warn('ZAPO_STICKER_AUDIO_UNAVAILABLE phone=%s id=%s stage=download', phone, message?.key?.id)
  }
}

/** Use a distinct media ID, preserving a single sticker message and the normal media TTL/routes. */
export async function persistZapoStickerAudio(phone: string, message: any, store: Pick<Store, 'mediaStore' | 'dataStore'>): Promise<void> {
  const audio = audioOf(message)
  if (!audio) return
  const bytes: Uint8Array | undefined = message.__unoapiStickerAudioBytes
  delete message.__unoapiStickerAudioBytes
  const error = message.__unoapiStickerAudioError
  delete message.__unoapiStickerAudioError
  message.__unoapiStickerAudio = { available: false, error: error || 'download_failed' }
  if (!bytes?.byteLength || error) return
  try {
    const id = `${message.key.id}-sticker-audio`
    const mimeType = /^audio\/[\w.+-]+(?:\s*;.*)?$/i.test(audio.mimetype || '') ? audio.mimetype.split(';')[0] : 'audio/ogg'
    const filePath = store.mediaStore.getFilePath(phone, id, mimeType)
    const saved = await store.mediaStore.saveMediaBuffer(filePath, Buffer.from(bytes), mimeType)
    if (!saved) throw new Error('sticker_audio_not_saved')
    // File-store getFileUrl is a filesystem path, not a URL consumable by a webhook client.
    const url = store.mediaStore.type === 'file'
      ? await store.mediaStore.getDownloadUrl(BASE_URL, filePath)
      : await store.mediaStore.getFileUrl(filePath, 7 * 24 * 60 * 60)
    if (!/^https?:\/\//i.test(url || '')) throw new Error('sticker_audio_url_unavailable')
    const media = { id: `${phone}/${id}`, mime_type: mimeType, filename: filePath.split('/').pop(),
      url, sha256: createHash('sha256').update(bytes).digest('base64'), file_size: bytes.byteLength }
    await store.dataStore.setMediaPayload(id, { messaging_product: 'whatsapp', ...media })
    message.__unoapiStickerAudio = { available: true, ...media,
      ...(Number.isFinite(audio.seconds) && audio.seconds >= 0 ? { seconds: audio.seconds } : {}) }
  } catch {
    message.__unoapiStickerAudio = { available: false, error: 'storage_failed' }
    logger.warn('ZAPO_STICKER_AUDIO_UNAVAILABLE phone=%s id=%s stage=storage', phone, message?.key?.id)
  }
}
