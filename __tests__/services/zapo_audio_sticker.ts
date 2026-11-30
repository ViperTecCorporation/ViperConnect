import { mock } from 'jest-mock-extended'
import { resolveMediaPayload, proto } from 'zapo-js'
import type { WaClient } from 'zapo-js'
import type { Store } from '../../src/services/store'
import type { DataStore } from '../../src/services/data_store'
import type { MediaStore } from '../../src/services/media_store'
import { downloadZapoStickerAudio, persistZapoStickerAudio } from '../../src/services/zapo/zapo_audio_sticker'
import { normalizeMessageContent, getBinMessage, isSaveMedia } from '../../src/services/transformer/message_type'
import { fromBaileysMessageContent } from '../../src/services/transformer'
import { packWaMessage, unpackWaMessage } from '../../src/services/wa_message_envelope'
import { dirname, join } from 'node:path'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { mediaStoreFile } from '../../src/services/media_store_file'
import { defaultConfig } from '../../src/services/config'
import { BASE_URL } from '../../src/defaults'

const phone = '999123456789'
const audio = () => ({ mimetype: 'audio/ogg; codecs=opus', directPath: '/audio', mediaKey: Buffer.alloc(32, 2), seconds: 3 })
const sticker = () => ({ mimetype: 'image/webp', directPath: '/sticker', mediaKey: Buffer.alloc(32, 1), isAnimated: true, audioMessage: audio(),
  contextInfo: { stanzaId: 'quoted', participant: '123@lid', expiration: 3600 } })
const source = () => ({ key: { id: 'uno-sticker', remoteJid: '123@lid', remoteJidAlt: `${phone}@s.whatsapp.net`, fromMe: false }, messageTimestamp: 1795000000,
  message: { ephemeralMessage: { message: { audioStickerMessage: { message: { stickerMessage: sticker() } } } } } })

test.each(['audioStickerMessage', 'lottieStickerMessage'])('SDK and Uno unwrap %s through AMQP and arbitrary supported nesting, preserving quote/audio', wrapper => {
  const original = source()
  original.message = { ephemeralMessage: { message: { [wrapper]: { message: { stickerMessage: sticker() } } } } } as any
  const message = unpackWaMessage(JSON.parse(JSON.stringify(packWaMessage(original))))
  expect(resolveMediaPayload(message.message)).toMatchObject({ mediaType: 'sticker', directPath: '/sticker' })
  expect(getBinMessage(message)).toMatchObject({ messageType: 'stickerMessage', message: { audioMessage: { directPath: '/audio' }, contextInfo: { stanzaId: 'quoted', expiration: 3600 } } })
  expect(isSaveMedia(message)).toBe(true)
  const encoded = proto.Message.encode(original.message as any).finish()
  expect(proto.Message.decode(encoded)).toMatchObject({ ephemeralMessage: { message: { [wrapper]: expect.any(Object) } } })
})

test('normalization handles empty and circular synthetic inputs without looping', () => {
  expect(normalizeMessageContent(undefined)).toBeUndefined()
  const circular: any = {}; circular.audioStickerMessage = { message: circular }
  expect(normalizeMessageContent(circular)).toBe(circular)
})

test('the installed SDK classifies raw audio wrappers as sticker and applies quote/TTL without mutating the caller', () => {
  const root = dirname(require.resolve('zapo-js'))
  const sdkContext = require(join(root, 'message/context-info.js'))
  const sdkContent = require(join(root, 'message/encode/content.js'))
  const original = source().message
  const before = proto.Message.encode(original).finish()
  const changed = sdkContext.applyContextInfo(original, { quotedMessageId: 'new-quote', expirationSeconds: 86400 })
  expect(sdkContent.resolveEncMediaType(changed)).toBe('sticker')
  expect(sdkContext.getContextInfo(changed)).toMatchObject({ stanzaId: 'new-quote', expiration: 86400 })
  expect(sdkContext.pickIncomingExpirationSeconds(changed)).toBe(86400)
  expect(proto.Message.encode(original).finish()).toEqual(before)
  expect(sdkContext.getContextInfo(original)).toMatchObject({ stanzaId: 'quoted', expiration: 3600 })
})

test('downloads nested audio separately with a 16 MiB limit, not the sticker encryption key', async () => {
  const message: any = source()
  const downloadBytes = jest.fn().mockResolvedValue(Buffer.from('OggS'))
  await downloadZapoStickerAudio(phone, message, { downloadBytes } as any)
  expect(downloadBytes).toHaveBeenCalledWith({ audioMessage: audio() }, { maxBytes: 16 * 1024 * 1024 })
  expect(message.__unoapiStickerAudioBytes).toEqual(Buffer.from('OggS'))
})

test.each([
  { name: 'HTTP error', result: new Error('403 sensitive-url') },
  { name: 'empty data', result: Buffer.alloc(0) },
  { name: 'oversized data', result: { byteLength: 16 * 1024 * 1024 + 1 } },
])('audio download $name is explicit and does not suppress the sticker', async ({ result }) => {
  const message: any = source()
  const downloadBytes = result instanceof Error ? jest.fn().mockRejectedValue(result) : jest.fn().mockResolvedValue(result)
  await downloadZapoStickerAudio(phone, message, { downloadBytes } as any)
  expect(message.__unoapiStickerAudioError).toBe('download_failed')
  expect(message.__unoapiStickerAudioBytes).toBeUndefined()
})

const stores = () => {
  const mediaStore = mock<MediaStore>(), dataStore = mock<DataStore>()
  ;(mediaStore.getFilePath as jest.Mock).mockImplementation((p, id) => `${p}/${id}.ogg`)
  ;(mediaStore.getFileUrl as jest.Mock).mockImplementation(async path => `https://media.example.test/${path}`)
  ;(mediaStore.saveMediaBuffer as jest.Mock).mockResolvedValue(true)
  return { mediaStore, dataStore } as Store
}

test('persists audio under a distinct ID and emits one sticker webhook with safe metadata and quote', async () => {
  const message: any = source(), store = stores()
  message.__unoapiStickerAudioBytes = Buffer.from('OggS')
  await persistZapoStickerAudio(phone, message, store)
  expect(store.mediaStore.saveMediaBuffer).toHaveBeenCalledWith(`${phone}/uno-sticker-sticker-audio.ogg`, Buffer.from('OggS'), 'audio/ogg')
  expect(store.dataStore.setMediaPayload).toHaveBeenCalledWith('uno-sticker-sticker-audio', expect.objectContaining({ id: `${phone}/uno-sticker-sticker-audio`, file_size: 4 }))
  const [body] = fromBaileysMessageContent(phone, message)
  const messages = body.entry[0].changes[0].value.messages
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({ id: 'uno-sticker', type: 'sticker', context: { message_id: 'quoted' }, sticker: { animated: true,
    audio: { available: true, id: `${phone}/uno-sticker-sticker-audio`, mime_type: 'audio/ogg', seconds: 3, url: `https://media.example.test/${phone}/uno-sticker-sticker-audio.ogg` } } })
  expect(JSON.stringify(body)).not.toMatch(/mediaKey|directPath|__unoapi|\/audio"/)
  expect(message.__unoapiStickerAudioBytes).toBeUndefined()
})

test.each(['download', 'save', 'false', 'metadata'])('handles %s failure without raw URLs, extra messages or retained buffers', async stage => {
  const message: any = source(), store = stores()
  if (stage !== 'download') message.__unoapiStickerAudioBytes = Buffer.from('OggS')
  if (stage === 'save') (store.mediaStore.saveMediaBuffer as jest.Mock).mockRejectedValue(new Error('storage'))
  if (stage === 'false') (store.mediaStore.saveMediaBuffer as jest.Mock).mockResolvedValue(false)
  if (stage === 'metadata') (store.dataStore.setMediaPayload as jest.Mock).mockRejectedValue(new Error('metadata'))
  await persistZapoStickerAudio(phone, message, store)
  const [body] = fromBaileysMessageContent(phone, message)
  expect(body.entry[0].changes[0].value.messages[0].sticker.audio).toEqual({ available: false, error: stage === 'download' ? 'download_failed' : 'storage_failed' })
  expect(message.__unoapiStickerAudioBytes).toBeUndefined()
})

test('ordinary stickers and text do not trigger audio downloads or persistence', async () => {
  const downloadBytes = jest.fn(), store = stores()
  for (const content of [{ conversation: 'hello' }, { stickerMessage: { mimetype: 'image/webp' } }]) {
    const message = { ...source(), message: content }
    await downloadZapoStickerAudio(phone, message, { downloadBytes } as Pick<WaClient['message'], 'downloadBytes'>)
    await persistZapoStickerAudio(phone, message, store)
    expect(message).not.toHaveProperty('__unoapiStickerAudio')
  }
  expect(downloadBytes).not.toHaveBeenCalled()
  expect(store.mediaStore.saveMediaBuffer).not.toHaveBeenCalled()
})

test('real local storage preserves audio bytes, exposes an HTTP download URL and never leaks the filesystem path', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'viperconnect-audio-sticker-'))
  try {
    await mkdir(join(directory, 'medias'), { recursive: true })
    const dataStore = mock<DataStore>(), saved = new Map<string, any>()
    ;(dataStore.setMediaPayload as jest.Mock).mockImplementation(async (id, value) => { saved.set(id, value) })
    ;(dataStore.loadMediaPayload as jest.Mock).mockImplementation(async id => saved.get(id))
    const mediaStore = mediaStoreFile(phone, { ...defaultConfig, baseStore: directory }, async () => dataStore)
    const imageKey = mediaStore.getFilePath(phone, 'uno-sticker', 'image/webp')
    await mediaStore.saveMediaBuffer(imageKey, Buffer.from('WEBP'))
    const message: any = source()
    message.__unoapiStickerAudioBytes = Buffer.from('OggS-fixture')
    await persistZapoStickerAudio(phone, message, { dataStore, mediaStore })
    expect(message.__unoapiStickerAudio.available).toBe(true)
    const audioKey = mediaStore.getFilePath(phone, 'uno-sticker-sticker-audio', 'audio/ogg')
    expect(await readFile(join(directory, 'medias', audioKey))).toEqual(Buffer.from('OggS-fixture'))
    expect(await readFile(join(directory, 'medias', imageKey))).toEqual(Buffer.from('WEBP'))
    expect(message.__unoapiStickerAudio.url).toBe(`${BASE_URL}/v15.0/download/${audioKey}`)
    expect(JSON.stringify(message.__unoapiStickerAudio)).not.toContain(directory)
    expect(await mediaStore.getMedia(BASE_URL, 'uno-sticker-sticker-audio')).toMatchObject({ id: `${phone}/uno-sticker-sticker-audio`, mime_type: 'audio/ogg' })
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('a missing or non-public storage URL is not reported as available audio', async () => {
  const message: any = source(), store = stores()
  message.__unoapiStickerAudioBytes = Buffer.from('OggS')
  ;(store.mediaStore.getFileUrl as jest.Mock).mockResolvedValue('/data/private/audio.ogg')
  await persistZapoStickerAudio(phone, message, store)
  expect(message.__unoapiStickerAudio).toEqual({ available: false, error: 'storage_failed' })
  expect(store.dataStore.setMediaPayload).not.toHaveBeenCalled()
})
