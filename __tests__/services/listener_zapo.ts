import { mock } from 'jest-mock-extended'
import type { Broadcast } from '../../src/services/broadcast'
import { defaultConfig, type Config } from '../../src/services/config'
import type { DataStore } from '../../src/services/data_store'
import { ListenerZapo } from '../../src/services/listener_zapo'
import type { MediaStore } from '../../src/services/media_store'
import type { Outgoing } from '../../src/services/outgoing'
import type { Store } from '../../src/services/store'
import type { ZapoMessageMetadataResolver } from '../../src/services/zapo/zapo_message_metadata'
import { MessageFilter } from '../../src/services/message_filter'
import { getPollState, setPollState } from '../../src/services/redis'
import { zapoStoreRegistry } from '../../src/services/zapo/zapo_store_registry'
import { toUnoReceiptUpdates } from '../../src/services/zapo/zapo_events'
import { getBinMessage } from '../../src/services/transformer/message_type'

jest.mock('../../src/services/redis', () => ({
  ...jest.requireActual('../../src/services/redis'),
  getPollState: jest.fn(),
  setPollState: jest.fn(),
}))

describe('ListenerZapo', () => {
  let config: Config
  let store: Store
  let outgoing: Outgoing
  let service: ListenerZapo
  let messageMetadata: ZapoMessageMetadataResolver
  let pollStates: Map<string, any>

  beforeEach(() => {
    store = mock<Store>()
    store.dataStore = mock<DataStore>()
    store.mediaStore = mock<MediaStore>()
    ;(store.dataStore.setUnoId as jest.Mock).mockImplementation(async (_providerId: string, unoId: string) => unoId)
    outgoing = mock<Outgoing>()
    config = { ...defaultConfig, provider: 'zapo', getStore: jest.fn().mockResolvedValue(store) }
    messageMetadata = {
      resolve: jest.fn(async (_phone: string, message: any) => message),
    }
    pollStates = new Map()
    ;(getPollState as jest.Mock).mockImplementation(async (phone: string, jid: string, id: string) => pollStates.get(`${phone}|${jid}|${id}`))
    ;(setPollState as jest.Mock).mockImplementation(async (phone: string, jid: string, id: string, state: any) => {
      pollStates.set(`${phone}|${jid}|${id}`, state)
    })
    service = new ListenerZapo(outgoing, mock<Broadcast>(), async () => config, messageMetadata)
  })

  test.each(['notify', 'append'] as const)('preserves forwarded context through %s webhook delivery and reply ID mapping', async type => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-quoted-id')
    await service.process('5511888888888', [{ key: { id: 'provider-forward', remoteJid: '123@lid', remoteJidAlt: '5511999999999@s.whatsapp.net', fromMe: false },
      message: { extendedTextMessage: { text: 'Mensagem recebida', contextInfo: { isForwarded: true, stanzaId: 'provider-quoted-id' } } },
      messageTimestamp: 1790000000 }], type)
    const body = (outgoing.send as jest.Mock).mock.calls[0][1]
    const message = body.entry[0].changes[0].value.messages[0]
    expect(message.context).toEqual(expect.objectContaining({ id: 'uno-quoted-id', message_id: 'uno-quoted-id', forwarded: true }))
    expect(message.text.body).toBe('Mensagem recebida')
    expect(message.id).not.toBe('provider-forward')
  })

  test.each(['556696269251@s.whatsapp.net', '94047083475061@lid'])('enriches own status reply with participant %s before outgoing', async participant => {
    const getByJid = jest.fn().mockResolvedValue({ phoneNumber: '556696269251@s.whatsapp.net' })
    const session = jest.fn().mockReturnValue({ contacts: { getByJid } })
    const registry = jest.spyOn(zapoStoreRegistry, 'get').mockReturnValue({ session } as any)
    ;(store.mediaStore.getMedia as jest.Mock).mockResolvedValue({ url: 'https://storage.test/status.mp4', mime_type: 'video/mp4' })
    await service.process('5566996269251', [{ key: { id: 'reply-status', remoteJid: '123@lid', remoteJidAlt: '5566999838791@s.whatsapp.net', fromMe: false },
      message: { extendedTextMessage: { text: '😂', contextInfo: { stanzaId: 'own-status', remoteJid: 'status@broadcast', participant,
        quotedMessage: { videoMessage: { mimetype: 'video/mp4', mediaKey: Buffer.alloc(32), directPath: '/media' } } } } }, messageTimestamp: 1793849677 }], 'notify')
    const value = (outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value
    expect(value.messages).toHaveLength(1)
    expect(value.messages[0]).toMatchObject({ text: { body: '😂' }, provider_message_id: 'reply-status',
      context: { status: { id: 'own-status', available: true, type: 'videoMessage', media: { url: 'https://storage.test/status.mp4' } } } })
    expect(value.messages[0].id).not.toBe('reply-status')
    if (participant.endsWith('@lid')) {
      expect(session).toHaveBeenCalledWith('5566996269251')
      expect(getByJid).toHaveBeenCalledWith(participant)
    } else expect(getByJid).not.toHaveBeenCalled()
    registry.mockRestore()
  })

  test('maps the official Zapo id to an external Uno id and forwards the webhook', async () => {
    await service.process('5566999999999', [{
      key: {
        id: '3EB0ZAPO',
        remoteJid: '123@lid',
        remoteJidAlt: '5566998888888@s.whatsapp.net',
        senderUsername: 'maria',
        fromMe: false,
      },
      message: { conversation: 'oi' },
      messageTimestamp: 1,
      pushName: 'Maria',
    }], 'notify')

    expect(store.dataStore.setUnoId).toHaveBeenCalledWith('3EB0ZAPO', expect.any(String))
    expect(store.dataStore.setKey).toHaveBeenCalledWith('3EB0ZAPO', expect.objectContaining({ id: '3EB0ZAPO' }))
    expect(store.dataStore.setLastIncomingKey).toHaveBeenCalledWith(
      '5566998888888@s.whatsapp.net',
      expect.objectContaining({ id: '3EB0ZAPO' }),
    )
    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    expect(payload.entry[0].changes[0].value.messages[0].id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-1[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(payload.entry[0].changes[0].value.messages[0].id).not.toBe('3EB0ZAPO')
    expect(payload.entry[0].changes[0].value.messages[0].provider_message_id).toBe('3EB0ZAPO')
  })

  test.each([false, true])('audio sticker pipeline keeps one ID/message (fromMe=%s), including replay and duplicate events', async fromMe => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockImplementation(async id => id === 'audio-sticker-provider' ? 'uno-audio-sticker' : undefined)
    ;(store.mediaStore.saveDownloadedMedia as jest.Mock).mockImplementation(async message => {
      getBinMessage(message)!.message.url = 'https://media.example.test/sticker.webp'
      return message
    })
    ;(store.mediaStore.getFilePath as jest.Mock).mockImplementation((p, id) => `${p}/${id}.ogg`)
    ;(store.mediaStore.getFileUrl as jest.Mock).mockImplementation(async path => `https://media.example.test/${path}`)
    ;(store.mediaStore.saveMediaBuffer as jest.Mock).mockResolvedValue(true)
    const original = { key: { id: 'audio-sticker-provider', remoteJid: '123@lid', remoteJidAlt: '5511999999999@s.whatsapp.net', fromMe },
      message: { audioStickerMessage: { message: { stickerMessage: { mimetype: 'image/webp', audioMessage: { mimetype: 'audio/ogg', seconds: 2 }, contextInfo: { stanzaId: 'quoted' } } } } },
      __unoapiMediaBytes: Buffer.from('WEBP'), __unoapiStickerAudioBytes: Buffer.from('OggS'), messageTimestamp: 1795000000 }
    await service.process('5511888888888', [original], 'append')
    await service.process('5511888888888', [original], 'notify')
    expect(outgoing.send).toHaveBeenCalledTimes(1)
    const messages = (outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value.messages
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ id: 'uno-audio-sticker', provider_message_id: 'audio-sticker-provider', type: 'sticker',
      sticker: { url: 'https://media.example.test/sticker.webp', audio: { available: true, id: '5511888888888/uno-audio-sticker-sticker-audio' } } })
    const persisted = (store.dataStore.setMessage as jest.Mock).mock.calls[0][1]
    expect(persisted).not.toHaveProperty('__unoapiStickerAudioBytes')
    expect(persisted).not.toHaveProperty('__unoapiMediaBytes')
    expect(original.key.id).toBe('audio-sticker-provider')
  })

  test('preserves location labels and existing UnoID, suppressing repeated delivery', async () => {
    const unoId = 'b85f5910-b9bd-11f1-9eb5-d9bee238f01e'
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue(unoId)
    const source = { key: { id: 'provider-location', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false },
      message: { locationMessage: { degreesLatitude: -11.499317, degreesLongitude: -54.873917, name: 'Viper Tec', address: 'Cláudia, MT' } }, messageTimestamp: 1790435992 }
    await service.process('5511888888888', [source, source], 'notify')
    expect(outgoing.send).toHaveBeenCalledTimes(1)
    const messages = (outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value.messages
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ id: unoId, type: 'location', location: { latitude: -11.499317, longitude: -54.873917, name: 'Viper Tec', address: 'Cláudia, MT' } })
    expect(source.key.id).toBe('provider-location')
  })

  test('preserves view-once after media storage, maps the original ID once and deduplicates', async () => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-view-once')
    ;(store.mediaStore.saveDownloadedMedia as jest.Mock).mockImplementation(async message => {
      message.message.imageMessage.url = 'https://example.test/stored.jpg'
      return message
    })
    const source = { key: { id: 'provider-view-once', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false },
      message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
      __unoapiMediaBytes: Buffer.from([1, 2, 3]), messageTimestamp: 1790672409 }
    await service.process('5511888888888', [source, source], 'notify')
    expect(store.mediaStore.saveDownloadedMedia).toHaveBeenCalledTimes(1)
    expect(outgoing.send).toHaveBeenCalledTimes(1)
    expect((outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value.messages).toEqual([
      expect.objectContaining({ id: 'uno-view-once', type: 'image', message_type: 'view_once',
        image: expect.objectContaining({ url: 'https://example.test/stored.jpg' }) }),
    ])
  })

  test.each(['image', 'video', 'audio', 'document', 'contact'])('retains protocol identity on %s received from the phone', async type => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockImplementation(async id => id === 'protocol-media' ? 'uno-media' : undefined)
    const field = `${type}Message`
    ;(store.mediaStore.saveDownloadedMedia as jest.Mock).mockImplementation(async message => {
      message.message[field].url = 'https://example.test/uno-media'
      return message
    })
    const content = type === 'contact'
      ? { displayName: 'Test', vcard: 'BEGIN:VCARD\nVERSION:3.0\nFN:Test\nTEL;type=CELL;waid=5511999999999:+5511999999999\nEND:VCARD' }
      : { mimetype: { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/ogg', document: 'application/pdf' }[type], fileName: 'test' }
    await service.process('5511888888888', [{ key: { id: 'protocol-media', remoteJid: '5511999999999@s.whatsapp.net', fromMe: true },
      message: { [field]: content }, __unoapiMediaBytes: Buffer.from([1, 2]), messageTimestamp: 1790672409 }], 'notify')
    const message = (outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value.messages[0]
    expect(message).toMatchObject({ id: 'uno-media', provider_message_id: 'protocol-media', type: type === 'contact' ? 'contacts' : type })
    if (type !== 'contact') expect(message[type].id).toBe('5511888888888/uno-media')
  })

  test.each(['quote', 'reaction', 'edit', 'wrapped-edit', 'delete'])('preserves event and target identity for %s', async kind => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockImplementation(async id => ({
      'protocol-event': 'uno-event', 'protocol-target': 'uno-target',
    }[id]))
    const target = { id: 'protocol-target', remoteJid: '5511999999999@s.whatsapp.net', fromMe: true }
    const protocol = { key: target, type: kind === 'delete' ? 0 : 'MESSAGE_EDIT',
      ...(kind !== 'delete' ? { editedMessage: { conversation: 'edited' }, timestampMs: '1790672409000' } : {}) }
    const message = kind === 'quote'
      ? { extendedTextMessage: { text: 'reply', contextInfo: { stanzaId: target.id, quotedMessage: { conversation: 'original' } } } }
      : kind === 'reaction' ? { reactionMessage: { key: target, text: '👍' } }
      : kind === 'wrapped-edit' ? { editedMessage: { message: { protocolMessage: protocol } } }
      : { protocolMessage: protocol }
    await service.process('5511888888888', [{ key: { id: 'protocol-event', remoteJid: target.remoteJid, fromMe: true },
      message, messageTimestamp: 1790672409 }], 'notify')
    const value = (outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value
    if (kind === 'delete') {
      expect(value.statuses[0]).toMatchObject({ id: 'uno-target', status: 'deleted', provider_message_id: 'protocol-target' })
    } else {
      expect(value.messages[0]).toMatchObject({ id: 'uno-event', provider_message_id: 'protocol-event' })
      const reference = kind === 'reaction' ? value.messages[0].reaction : value.messages[0].context
      expect(reference).toMatchObject({ provider_message_id: 'protocol-target',
        ...(kind === 'wrapped-edit' ? { id: 'protocol-target' } : { message_id: 'uno-target' }) })
    }
  })

  test('marks synthetic call webhooks for Typebot exclusion', async () => {
    await service.process('5566999999999', [{
      key: {
        id: 'call-webhook-provider-id',
        remoteJid: '5566998888888@s.whatsapp.net',
        fromMe: false,
        __unoapiSkipTypebot: true,
      },
      message: { conversation: 'Tentou ligar no WhatsApp' },
      messageTimestamp: 1,
    }], 'notify')

    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    expect(payload.__unoapiSkipTypebot).toBe(true)
    expect(payload.entry[0].changes[0].value.messages[0]).not.toHaveProperty('provider_message_id')
    expect(payload.entry[0].changes[0].value.messages[0].text.body).toBe('Tentou ligar no WhatsApp')
  })

  test.each([
    ['direct', {
      remoteJid: '123@lid',
      remoteJidAlt: '5566998888888@s.whatsapp.net',
      fromMe: false,
    }],
    ['group', {
      remoteJid: '120363427999345040@g.us',
      participant: '123@lid',
      participantAlt: '5566998888888@s.whatsapp.net',
      fromMe: false,
      isGroup: true,
    }],
  ])('forwards an unavailable view-once placeholder for %s messages with ignore-own filtering enabled', async (_kind, key) => {
    config.ignoreOwnMessages = true
    config.ignoreGroupMessages = false
    const filter = new MessageFilter('5566999999999', config)
    config.shouldIgnoreJid = filter.isIgnoreJid.bind(filter)
    config.shouldIgnoreKey = filter.isIgnoreKey.bind(filter)

    await service.process('5566999999999', [{
      key: { id: 'view-once-unavailable', ...key },
      messageTimestamp: 1,
      pushName: 'Contato',
      messageStubType: 'FUTUREPROOF',
      messageStubParameters: ['view_once_unavailable'],
    }], 'notify')

    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    const value = payload.entry[0].changes[0].value
    expect(value.messages[0]).toEqual(expect.objectContaining({
      type: 'text',
      text: expect.objectContaining({
        body: 'Mídia de visualização única indisponível neste dispositivo.',
      }),
    }))
  })

  test.each([
    ['direct', { remoteJid: '123@lid', remoteJidAlt: '5566998888888@s.whatsapp.net' }],
    ['group', {
      remoteJid: '120363427999345040@g.us',
      participant: '123@lid',
      participantAlt: '5566998888888@s.whatsapp.net',
      isGroup: true,
    }],
  ])('uses the Uno id for %s media storage and webhook references', async (_kind, key) => {
    ;(messageMetadata.resolve as jest.Mock).mockImplementation(async (_phone: string, message: any) => ({
      ...message,
      __unoapiMediaBytes: Buffer.from([1, 2, 3]),
    }))
    ;(store.mediaStore.saveDownloadedMedia as jest.Mock).mockImplementation(async (message: any) => ({
      ...message,
      message: {
        ...message.message,
        imageMessage: {
          ...message.message.imageMessage,
          url: `https://files.example/${message.key.id}.jpg`,
        },
      },
    }))

    await service.process('5566999999999', [{
      key: { id: '3EB0MEDIA', fromMe: false, ...key },
      message: { imageMessage: { mimetype: 'image/jpeg' } },
      messageTimestamp: 1,
    }], 'notify')

    const storedMessage = (store.mediaStore.saveDownloadedMedia as jest.Mock).mock.calls[0][0]
    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    const webhookMessage = payload.entry[0].changes[0].value.messages[0]

    expect(storedMessage.key.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-1[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(webhookMessage.id).toBe(storedMessage.key.id)
    expect(webhookMessage.provider_message_id).toBe('3EB0MEDIA')
    expect(webhookMessage.image.id).toBe(`5566999999999/${storedMessage.key.id}`)
    expect(webhookMessage.image.url).toContain(storedMessage.key.id)
  })

  test('downloads forwarded audio through the active client after AMQP config reload', async () => {
    const unoId = '32f75c70-89af-11f1-bad7-835d7d7a6fda'
    let providerIdAtResolve = ''
    ;(store.dataStore.setUnoId as jest.Mock).mockResolvedValue(unoId)
    config.getMessageMetadata = jest.fn(async (message: any) => message)
    ;(messageMetadata.resolve as jest.Mock).mockImplementation(async (_phone: string, message: any) => {
      providerIdAtResolve = message.key.id
      return {
        ...message,
        __unoapiMediaBytes: Buffer.from([7, 8, 9]),
      }
    })
    ;(store.mediaStore.saveDownloadedMedia as jest.Mock).mockImplementation(async (message: any) => ({
      ...message,
      message: {
        ...message.message,
        audioMessage: {
          ...message.message.audioMessage,
          url: `https://files.example/${message.key.id}.oga`,
        },
      },
    }))

    await service.process('5566999554300', [{
      key: {
        id: '3A941DE965A8027E92DE',
        remoteJid: '136026060279961@lid',
        remoteJidAlt: '556699658737@s.whatsapp.net',
        fromMe: false,
      },
      message: {
        audioMessage: {
          mimetype: 'audio/ogg; codecs=opus',
          directPath: '/audio',
          mediaKey: Uint8Array.from([1, 2, 3]),
          fileSha256: Uint8Array.from([4, 5, 6]),
          fileEncSha256: Uint8Array.from([7, 8, 9]),
        },
      },
      messageTimestamp: 1,
    }], 'notify')

    expect(config.getMessageMetadata).not.toHaveBeenCalled()
    expect(messageMetadata.resolve).toHaveBeenCalledWith('5566999554300', expect.any(Object))
    expect(providerIdAtResolve).toBe('3A941DE965A8027E92DE')
    expect(store.mediaStore.saveDownloadedMedia).toHaveBeenCalledWith(
      expect.objectContaining({ key: expect.objectContaining({ id: unoId }) }),
      Buffer.from([7, 8, 9]),
    )
    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    expect(payload.entry[0].changes[0].value.messages[0]).toEqual(expect.objectContaining({
      id: unoId,
      type: 'audio',
      audio: expect.objectContaining({
        id: `5566999554300/${unoId}`,
        url: expect.stringContaining(unoId),
      }),
    }))
  })

  test('does not expose temporary WhatsApp media when Zapo bytes are unavailable', async () => {
    await expect(service.process('5566999999999', [{
      key: {
        id: '3EB0MEDIAFALLBACK',
        remoteJid: '123@lid',
        remoteJidAlt: '5566998888888@s.whatsapp.net',
        fromMe: true,
      },
      message: { imageMessage: { mimetype: 'image/jpeg', directPath: '/media' } },
      messageTimestamp: 1,
    }], 'notify')).rejects.toThrow('zapo_media_bytes_unavailable')
    expect(store.mediaStore.saveMedia).not.toHaveBeenCalled()
    expect(outgoing.send).not.toHaveBeenCalled()
  })

  test('normalizes a legacy Brazilian mobile PN only at the Zapo webhook boundary', async () => {
    await service.process('5566999999999', [{
      key: {
        id: 'legacy-mobile',
        remoteJid: '123@lid',
        remoteJidAlt: '556699554300@s.whatsapp.net',
        fromMe: false,
      },
      message: { conversation: 'oi' },
      messageTimestamp: 1,
    }], 'notify')

    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    const value = payload.entry[0].changes[0].value
    expect(value.contacts[0]).toEqual(expect.objectContaining({
      wa_id: '5566999554300',
      user_id: '123@lid',
    }))
    expect(value.messages[0]).toEqual(expect.objectContaining({
      from: '5566999554300',
      from_user_id: '123@lid',
    }))
  })

  test('normalizes a legacy Brazilian mobile group sender without replacing its LID', async () => {
    await service.process('5566999999999', [{
      key: {
        id: 'legacy-group-mobile',
        remoteJid: '120363427999345040@g.us',
        participant: '456@lid',
        participantAlt: '556699554300@s.whatsapp.net',
        fromMe: false,
        isGroup: true,
      },
      message: { conversation: 'grupo' },
      messageTimestamp: 1,
    }], 'notify')

    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    const value = payload.entry[0].changes[0].value
    expect(value.contacts[0]).toEqual(expect.objectContaining({
      wa_id: '5566999554300',
      user_id: '456@lid',
      group_id: '120363427999345040@g.us',
    }))
    expect(value.messages[0]).toEqual(expect.objectContaining({
      from: '5566999554300',
      from_user_id: '456@lid',
    }))
  })

  test('keeps a Brazilian landline unchanged in the Zapo webhook', async () => {
    await service.process('5566999999999', [{
      key: {
        id: 'landline',
        remoteJid: '789@lid',
        remoteJidAlt: '556635211234@s.whatsapp.net',
        fromMe: false,
      },
      message: { conversation: 'fixo' },
      messageTimestamp: 1,
    }], 'notify')

    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    const value = payload.entry[0].changes[0].value
    expect(value.contacts[0].wa_id).toBe('556635211234')
    expect(value.messages[0].from).toBe('556635211234')
  })

  test('deduplicates repeated provider events', async () => {
    const event = {
      key: { id: 'same', remoteJid: '123@lid', fromMe: false },
      message: { conversation: 'oi' },
      messageTimestamp: 1,
    }
    await service.process('5566999999999', [event], 'notify')
    await service.process('5566999999999', [event], 'notify')
    expect(outgoing.send).toHaveBeenCalledTimes(1)
  })

  test('does not deduplicate the same group event across different sessions', async () => {
    const event = {
      key: {
        id: 'shared-group-message',
        remoteJid: '120363427999345040@g.us',
        participant: '86110369755163@lid',
        fromMe: true,
        isGroup: true,
      },
      message: { conversation: 'eco enviado pelo aparelho' },
      messageTimestamp: 1,
    }

    await service.process('5566996269251', [event], 'notify')
    await service.process('5566996328386', [event], 'notify')

    expect(outgoing.send).toHaveBeenCalledTimes(2)
    expect(outgoing.send).toHaveBeenNthCalledWith(1, '5566996269251', expect.any(Object))
    expect(outgoing.send).toHaveBeenNthCalledWith(2, '5566996328386', expect.any(Object))
  })

  test('does not let a group sender-key event suppress the message with the same provider id', async () => {
    const key = {
      id: 'same-group-id',
      remoteJid: '120363427999345040@g.us',
      participant: '86110369755163@lid',
      participantAlt: '5566996328386@s.whatsapp.net',
      fromMe: true,
      isGroup: true,
    }

    await service.process('5566996328386', [{
      key,
      message: { senderKeyDistributionMessage: { groupId: key.remoteJid } },
      messageTimestamp: 1,
    }], 'notify')
    await service.process('5566996328386', [{
      key,
      message: { conversation: 'grupo aparelho depois patch' },
      messageTimestamp: 1,
    }], 'notify')

    expect(outgoing.send).toHaveBeenCalledTimes(1)
    expect(outgoing.send).toHaveBeenCalledWith('5566996328386', expect.objectContaining({
      entry: [expect.objectContaining({
        changes: [expect.objectContaining({
          value: expect.objectContaining({
            messages: [expect.objectContaining({
              text: { body: 'grupo aparelho depois patch' },
              group_id: key.remoteJid,
            })],
          }),
        })],
      })],
    }))
  })

  test('maps an incoming poll vote context from the Zapo id to the parent Uno id', async () => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockImplementation(async (id: string) => (
      id === 'poll-provider-id' ? 'poll-uno-id' : undefined
    ))

    await service.process('5566996328386', [{
      key: {
        id: 'vote-provider-id',
        remoteJid: '120363427999345040@g.us',
        participant: '86110369755163@lid',
        fromMe: false,
      },
      message: {
        pollUpdateMessage: {
          pollCreationMessageKey: {
            id: 'poll-provider-id',
            remoteJid: '120363427999345040@g.us',
            fromMe: false,
          },
          vote: { selectedOptionNames: ['Pizza'] },
        },
      },
      messageTimestamp: 1,
    }], 'notify')

    expect(outgoing.send).toHaveBeenCalledWith('5566996328386', expect.objectContaining({
      entry: [expect.objectContaining({
        changes: [expect.objectContaining({
          value: expect.objectContaining({
            messages: [expect.objectContaining({
              text: { body: '*Resultado de enquete*\nTotal de votos: 1\n- Pizza: 1' },
              context: { message_id: 'poll-uno-id', id: 'poll-uno-id', provider_message_id: 'poll-provider-id' },
            })],
          }),
        })],
      })],
    }))
  })

  test('maps an order request reference and forwards structured catalog metadata', async () => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockImplementation(async (id: string) => (
      id === 'request-provider-id' ? 'request-uno-id' : undefined
    ))
    ;(messageMetadata.resolve as jest.Mock).mockImplementation(async (_phone: string, message: any) => ({
      ...message,
      __unoapiCatalog: {
        orderResolution: {
          resolution_status: 'resolved',
          currency: 'BRL',
          total_amount_1000: 129900,
          items: [{
            product_id: 'product-1',
            title: 'Óculos Solar',
            quantity: 1,
            currency: 'BRL',
            unit_price_amount_1000: 129900,
            subtotal_amount_1000: 129900,
          }],
        },
      },
    }))

    await service.process('5566996328386', [{
      key: {
        id: 'order-provider-id',
        remoteJid: 'contact@lid',
        remoteJidAlt: '5566998888888@s.whatsapp.net',
        fromMe: false,
      },
      message: {
        orderMessage: {
          orderId: 'order-1',
          itemCount: 1,
          status: 1,
          orderRequestMessageId: { id: 'request-provider-id' },
        },
      },
      messageTimestamp: 1,
    }], 'notify')

    const payload: any = (outgoing.send as jest.Mock).mock.calls[0][1]
    const webhookMessage = payload.entry[0].changes[0].value.messages[0]
    expect(webhookMessage).toEqual(expect.objectContaining({
      type: 'order',
      order: expect.objectContaining({
        order_id: 'order-1',
        resolution_status: 'resolved',
        items: [expect.objectContaining({ product_id: 'product-1' })],
      }),
      context: { message_id: 'request-uno-id', id: 'request-uno-id', provider_message_id: 'request-provider-id' },
    }))
    expect(messageMetadata.resolve).toHaveBeenCalledWith(
      '5566996328386',
      expect.objectContaining({
        message: {
          orderMessage: expect.objectContaining({
            orderRequestMessageId: expect.objectContaining({ id: 'request-uno-id' }),
          }),
        },
      }),
    )
    expect(webhookMessage.fallback_text).toContain('Óculos Solar')
  })

  test('maps receipt ids and suppresses status regression', async () => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-1')
    ;(store.dataStore.loadStatus as jest.Mock).mockResolvedValue('read')
    await service.process('5566999999999', [{
      key: { id: 'provider-1', remoteJid: '123@lid', fromMe: true },
      update: { status: 'DELIVERY_ACK' },
    }], 'update')
    expect(outgoing.send).not.toHaveBeenCalled()
  })

  test('forwards real timestamped read, late delivered and repeated read receipts without regressing provider state', async () => {
    const readAt = Math.floor(Date.now() / 1000) - 10
    let latest: string | undefined
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-receipt')
    ;(store.dataStore.loadStatus as jest.Mock).mockImplementation(async () => latest)
    ;(store.dataStore.setStatus as jest.Mock).mockImplementation(async (_id: string, status: string) => { latest = status })

    for (const [status, timestamp] of [['read', readAt], ['delivered', readAt - 10], ['read', readAt]] as const) {
      const updates = toUnoReceiptUpdates({
        chatJid: '123@lid', messageIds: ['provider-receipt'], status,
        rawNode: { tag: 'receipt', attrs: { id: 'provider-receipt', from: '123@lid', t: `${timestamp}` } },
      } as never)
      await service.process('5511888888888', updates, 'update')
    }

    const statuses = (outgoing.send as jest.Mock).mock.calls.map(([, payload]) => payload.entry[0].changes[0].value.statuses[0])
    expect(statuses).toMatchObject([
      { id: 'uno-receipt', provider_message_id: 'provider-receipt', status: 'read', timestamp: `${readAt}` },
      { id: 'uno-receipt', provider_message_id: 'provider-receipt', status: 'delivered', timestamp: `${readAt - 10}` },
      { id: 'uno-receipt', provider_message_id: 'provider-receipt', status: 'read', timestamp: `${readAt}` },
    ])
    expect(latest).toBe('read')
    expect(store.dataStore.setStatus).toHaveBeenCalledTimes(1)
    expect(store.dataStore.setStatus).toHaveBeenCalledWith('uno-receipt', 'read')
  })

  test('forwards the actual read time after a timestamp-less read update already advanced the provider state', async () => {
    const readAt = Math.floor(Date.now() / 1000) - 10
    let latest: string | undefined
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-read')
    ;(store.dataStore.loadStatus as jest.Mock).mockImplementation(async () => latest)
    ;(store.dataStore.setStatus as jest.Mock).mockImplementation(async (_id: string, status: string) => { latest = status })
    await service.process('5511888888888', [{
      key: { id: 'provider-read', remoteJid: '123@lid', fromMe: true }, update: { status: 'READ' },
    }], 'update')
    const updates = toUnoReceiptUpdates({
      chatJid: '123@lid', messageIds: ['provider-read'], status: 'read',
      rawNode: { tag: 'receipt', attrs: { id: 'provider-read', from: '123@lid', t: `${readAt}` } },
    } as never)
    await service.process('5511888888888', updates, 'update')

    const statuses = (outgoing.send as jest.Mock).mock.calls.map(([, payload]) => payload.entry[0].changes[0].value.statuses[0])
    expect(statuses).toHaveLength(2)
    expect(statuses[0]).not.toHaveProperty('timestamp')
    expect(statuses[1]).toMatchObject({ id: 'uno-read', provider_message_id: 'provider-read', status: 'read', timestamp: `${readAt}` })
    expect(store.dataStore.setStatus).toHaveBeenCalledTimes(1)
    expect(latest).toBe('read')
  })

  test.each([undefined, '', 'invalid', '0', '-1', '123.5', '1e9', `${Date.now()}`, `${Math.floor(Date.now() / 1000) + 600}`])(
    'keeps duplicate/regression suppression for an absent or invalid occurrence timestamp: %s', async timestamp => {
      ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-read')
      ;(store.dataStore.loadStatus as jest.Mock).mockResolvedValue('read')
      await service.process('5511888888888', [{
        key: { id: 'provider-read', remoteJid: '123@lid', fromMe: true },
        update: { status: 'DELIVERY_ACK' }, messageTimestamp: timestamp,
      }], 'update')

      expect(outgoing.send).not.toHaveBeenCalled()
      expect(store.dataStore.setStatus).not.toHaveBeenCalled()
    },
  )

  test('forwards a timestamped sent receipt after read without regressing provider state', async () => {
    const timestamp = Math.floor(Date.now() / 1000) - 10
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-read')
    ;(store.dataStore.loadStatus as jest.Mock).mockResolvedValue('read')
    await service.process('5511888888888', [{
      key: { id: 'provider-read', remoteJid: '123@lid', fromMe: true },
      update: { status: 'SERVER_ACK' }, messageTimestamp: timestamp,
    }], 'update')

    const status = (outgoing.send as jest.Mock).mock.calls[0][1].entry[0].changes[0].value.statuses[0]
    expect(status).toMatchObject({ id: 'uno-read', status: 'sent', timestamp: `${timestamp}` })
    expect(store.dataStore.setStatus).not.toHaveBeenCalled()
  })

  test('does not replay timestamped duplicate deletion events as delivery occurrence evidence', async () => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-deleted')
    ;(store.dataStore.loadStatus as jest.Mock).mockResolvedValue('deleted')
    await service.process('5511888888888', [{
      key: { id: 'provider-deleted', remoteJid: '123@lid', fromMe: true },
      update: { status: 'DELETED' }, messageTimestamp: Math.floor(Date.now() / 1000) - 10,
    }], 'update')

    expect(outgoing.send).not.toHaveBeenCalled()
    expect(store.dataStore.setStatus).not.toHaveBeenCalled()
  })

  test('forwards receipt and persists progression with the associated Uno id', async () => {
    ;(store.dataStore.loadUnoId as jest.Mock).mockResolvedValue('uno-1')
    ;(store.dataStore.loadStatus as jest.Mock).mockResolvedValue(undefined)
    await service.process('5566999999999', [{
      key: { id: '3EB0PROVIDER', remoteJid: '123@lid', fromMe: true },
      update: { status: 'READ' },
    }], 'update')

    expect(outgoing.send).toHaveBeenCalledWith(
      '5566999999999',
      expect.objectContaining({
        entry: [expect.objectContaining({
          changes: [expect.objectContaining({
            value: expect.objectContaining({
              statuses: [expect.objectContaining({ id: 'uno-1', status: 'read', provider_message_id: '3EB0PROVIDER' })],
            }),
          })],
        })],
      }),
    )
    expect(store.dataStore.setStatus).toHaveBeenCalledWith('uno-1', 'read')
  })
})
