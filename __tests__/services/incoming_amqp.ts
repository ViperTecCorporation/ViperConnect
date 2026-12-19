jest.mock('../../src/amqp', () => ({
  amqpPublish: jest.fn().mockResolvedValue(undefined),
  amqpRpc: jest.fn(),
}))

import { IncomingAmqp } from '../../src/services/incoming_amqp'
import { defaultConfig, getConfig } from '../../src/services/config'
import { amqpPublish, amqpRpc } from '../../src/amqp'
import {
  UNOAPI_EXCHANGE_BRIDGE_NAME,
  UNOAPI_EXCHANGE_BROKER_NAME,
  UNOAPI_QUEUE_INCOMING,
  UNOAPI_QUEUE_VIDEO_STAGE,
  UNOAPI_QUEUE_VIDEO_TRANSCODE,
} from '../../src/defaults'
import { UNOAPI_MEDIA_STORAGE_KEY, UNOAPI_MESSAGE_ID } from '../../src/services/messages/outgoing_media_input'
import { RpcTransportError } from '../../src/services/amqp_rpc_client'

const amqpPublishMock = amqpPublish as jest.MockedFunction<typeof amqpPublish>
const amqpRpcMock = amqpRpc as jest.MockedFunction<typeof amqpRpc>

describe('service incoming amqp', () => {
  test.each(['text', 'audio', 'image', 'video', 'document', 'interactive'])('retains automation and the Uno ID across serialization for %s', async type => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, provider: 'zapo', server: 'synthetic-owner' }))
    const automation = { source: 'vipererp', type: 'payment_reminder', reference_id: 'synthetic-123456' }
    const payload = { to: '14155550102', type, [type]: type === 'text' ? { body: 'Synthetic' } : { link: 'https://example.test/media' }, automation }
    const response = await incoming.send('14155550101', payload)
    const queued = JSON.parse(JSON.stringify(amqpPublishMock.mock.calls[0][3]))
    expect(queued.payload.automation).toEqual(automation)
    expect(queued.id).toBe(response.ok.messages[0].id)
    expect(amqpPublishMock.mock.calls[0][1]).toBe(type === 'video' ? UNOAPI_QUEUE_VIDEO_STAGE : `${UNOAPI_QUEUE_INCOMING}.synthetic-owner.zapo`)
  })
  test('contact crypto recovery runs via owning worker RPC without retries', async () => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, provider: 'zapo', server: 'mobile_lab' }))
    amqpRpcMock.mockResolvedValue({ success: true, resent: false })
    await incoming.recoverContactCrypto('5511999999999', '123@lid')
    expect(amqpRpcMock).toHaveBeenCalledWith(UNOAPI_EXCHANGE_BRIDGE_NAME, expect.stringContaining('mobile_lab.zapo'), '5511999999999',
      { type: 'provider_operation', action: 'recoverContactCrypto', args: ['123@lid'] }, { type: 'direct', priority: 5, maxRetries: 0 })
  })
  test('own profile uses owning provider RPC with no retries', async () => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, provider: 'zapo', server: 'mobile_lab' }))
    amqpRpcMock.mockResolvedValue({ success: true })
    const command = { action: 'set' as const, field: 'name' as const, value: 'Nome' }
    await expect(incoming.ownProfile('5511999999999', command)).resolves.toEqual({ success: true })
    expect(amqpRpcMock).toHaveBeenCalledWith(UNOAPI_EXCHANGE_BRIDGE_NAME, expect.stringContaining('mobile_lab'), '5511999999999',
      { type: 'provider_operation', action: 'ownProfile', args: [command] }, { type: 'direct', priority: 5, maxRetries: 0 })
  })
  beforeEach(() => {
    amqpPublishMock.mockClear()
    amqpRpcMock.mockReset()
  })

  test('send group payload returns Meta-like group contact ids', async () => {
    const phone = '556600000000'
    const getConfigTest: getConfig = async () => ({
      ...defaultConfig,
      server: 'server_1',
      provider: 'zapo',
    })
    const incoming = new IncomingAmqp(getConfigTest)
    const response = await incoming.send(phone, {
      messaging_product: 'whatsapp',
      recipient_type: 'group',
      to: '120363040468224422',
      type: 'text',
      text: {
        body: 'Ola pessoal',
      },
    })

    expect(amqpPublishMock).toHaveBeenCalledTimes(1)
    expect(response.ok).toEqual({
      messaging_product: 'whatsapp',
      contacts: [
        {
          input: '120363040468224422@g.us',
          wa_id: '120363040468224422@g.us',
        },
      ],
      messages: [
        {
          id: expect.any(String),
        },
      ],
    })
  })

  test('routes Zapo videos to isolated preparation without occupying the session queue', async () => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, server: 'server_1', provider: 'zapo' }))

    const response = await incoming.send('556600000000', {
      to: '5566999999999',
      type: 'video',
      video: { link: 'https://chatwoot.example/video', filename: 'camera.mov' },
    })

    expect(amqpPublishMock).toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BROKER_NAME,
      UNOAPI_QUEUE_VIDEO_STAGE,
      '556600000000',
      expect.objectContaining({
        id: response.ok.messages[0].id,
        payload: expect.objectContaining({ type: 'video' }),
      }),
      { type: 'topic', priority: 5, maxRetries: 2 },
    )
    expect(amqpPublishMock).not.toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      expect.stringContaining(UNOAPI_QUEUE_INCOMING),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
  })

  test('sends a staged Base64 video directly to transcoding without carrying Base64 through RabbitMQ', async () => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, server: 'server_1', provider: 'zapo' }))
    const messageId = 'base64-video-id'
    const response = await incoming.send('556600000000', {
      to: '5566999999999',
      type: 'video',
      [UNOAPI_MESSAGE_ID]: messageId,
      video: {
        link: '/data/medias/556600000000/base64-video.mp4',
        mime_type: 'video/mp4',
        [UNOAPI_MEDIA_STORAGE_KEY]: '556600000000/base64-video.mp4',
      },
    })

    expect(response.ok.messages[0].id).toBe(messageId)
    expect(amqpPublishMock).toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BROKER_NAME,
      UNOAPI_QUEUE_VIDEO_TRANSCODE,
      '556600000000',
      expect.objectContaining({
        id: messageId,
        sourceKey: '556600000000/base64-video.mp4',
        payload: expect.not.objectContaining({ [UNOAPI_MESSAGE_ID]: expect.anything() }),
      }),
      { type: 'topic', priority: 5, maxRetries: 2 },
    )
  })

  test('keeps normal messages on the provider session queue', async () => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, server: 'server_1', provider: 'zapo' }))

    await incoming.send('556600000000', {
      to: '5566999999999',
      type: 'text',
      text: { body: 'nao deve aguardar video' },
    })

    expect(amqpPublishMock).toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_1.zapo`,
      '556600000000',
      expect.objectContaining({ payload: expect.objectContaining({ type: 'text' }) }),
      expect.objectContaining({ type: 'direct' }),
    )
  })

  test('group management methods are sent through AMQP RPC to the configured Zapo worker queue', async () => {
    const phone = '556600000000'
    const getConfigTest: getConfig = async () => ({
      ...defaultConfig,
      server: 'server_1',
      provider: 'zapo',
    })
    amqpRpcMock.mockResolvedValueOnce({ id: '120363040468224422@g.us', subject: 'Equipe Comercial' })
    amqpRpcMock.mockResolvedValueOnce('abc123')
    amqpRpcMock.mockResolvedValueOnce({ url: 'https://cdn.example/group.jpg' })
    const incoming = new IncomingAmqp(getConfigTest)

    await expect(incoming.groupCreate(phone, 'Equipe Comercial', ['556699999999@s.whatsapp.net'])).resolves.toEqual({
      id: '120363040468224422@g.us',
      subject: 'Equipe Comercial',
    })
    await expect(incoming.groupInviteCode(phone, '120363040468224422@g.us')).resolves.toEqual('abc123')
    await expect(incoming.groupProfilePicture(phone, '120363040468224422@g.us')).resolves.toEqual({
      url: 'https://cdn.example/group.jpg',
    })

    expect(amqpRpcMock).toHaveBeenNthCalledWith(
      1,
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_1.zapo`,
      phone,
      {
        type: 'group_management',
        action: 'groupCreate',
        args: ['Equipe Comercial', ['556699999999@s.whatsapp.net']],
      },
      {
        type: 'direct',
        priority: 5,
        maxRetries: 0,
      },
    )
    expect(amqpRpcMock).toHaveBeenNthCalledWith(
      2,
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_1.zapo`,
      phone,
      {
        type: 'group_management',
        action: 'groupInviteCode',
        args: ['120363040468224422@g.us'],
      },
      {
        type: 'direct',
        priority: 5,
        maxRetries: 0,
      },
    )
    expect(amqpRpcMock).toHaveBeenNthCalledWith(
      3,
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_1.zapo`,
      phone,
      {
        type: 'group_management',
        action: 'groupProfilePicture',
        args: ['120363040468224422@g.us', false],
      },
      {
        type: 'direct',
        priority: 5,
        maxRetries: 0,
        timeoutMs: expect.any(Number),
      },
    )
  })

  test('non-forced group picture includes config/admission time in its original 15s caller deadline', async () => {
    const start = 1800000000000
    const clock = jest.spyOn(Date, 'now').mockReturnValue(start + 7).mockReturnValueOnce(start)
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, provider: 'zapo', server: 'synthetic-photo-owner' }))
    amqpRpcMock.mockResolvedValue({ url: 'https://example.invalid/picture' })
    try {
      await incoming.groupProfilePicture('999123456789', '12036300000001@g.us')
      expect(amqpRpcMock).toHaveBeenCalledTimes(1)
      expect(amqpRpcMock.mock.calls[0][4]).toEqual({ type: 'direct', priority: 5, maxRetries: 0, timeoutMs: 14993 })
    } finally { clock.mockRestore() }
  })

  test('forced group picture refresh keeps original mutation semantics and fences shared reads', async () => {
    const releases: Array<(value: any) => void> = []
    amqpRpcMock.mockImplementation(() => new Promise(resolve => releases.push(resolve)))
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, provider: 'zapo', server: 'synthetic-photo-owner' }))
    const first = incoming.groupProfilePicture('999123456789', '12036300000002@g.us')
    const shared = incoming.groupProfilePicture('999123456789', '12036300000002@g.us')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(amqpRpcMock).toHaveBeenCalledTimes(1)
    const force = incoming.groupProfilePicture('999123456789', '12036300000002@g.us', true)
    const fresh = incoming.groupProfilePicture('999123456789', '12036300000002@g.us')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(amqpRpcMock).toHaveBeenCalledTimes(3)
    expect(amqpRpcMock.mock.calls[1][4]).toEqual({ type: 'direct', priority: 5, maxRetries: 0 })
    expect((amqpRpcMock.mock.calls[1][3] as any).args).toEqual(['12036300000002@g.us', true])
    releases.forEach(release => release({ url: 'https://example.invalid/refreshed' }))
    await Promise.all([first, shared, force, fresh])
  })

  test('group picture sharing cannot cross phone, owner or storage generation', async () => {
    const releases: Array<(value: any) => void> = []
    amqpRpcMock.mockImplementation(() => new Promise(resolve => releases.push(resolve)))
    let selected = { ...defaultConfig, provider: 'zapo', server: 'synthetic-a', sessionStorage: {
      backend: 'sqlite', owner: 'synthetic-a', generation: 1, storageId: '00000000-0000-4000-8000-000000000001', state: 'active',
    } } as any
    const incoming = new IncomingAmqp(async () => selected)
    const first = incoming.groupProfilePicture('999123456789', '12036300000003@g.us')
    const shared = incoming.groupProfilePicture('999123456789', '12036300000003@g.us')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    selected = { ...selected, sessionStorage: { ...selected.sessionStorage, generation: 2 } }
    const generation = incoming.groupProfilePicture('999123456789', '12036300000003@g.us')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    selected = { ...selected, server: 'synthetic-b', sessionStorage: { ...selected.sessionStorage, owner: 'synthetic-b' } }
    const owner = incoming.groupProfilePicture('999123456789', '12036300000003@g.us')
    const phone = incoming.groupProfilePicture('999987654321', '12036300000003@g.us')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(amqpRpcMock).toHaveBeenCalledTimes(4)
    releases.forEach(release => release({ url: 'https://example.invalid/isolated' }))
    await Promise.all([first, shared, generation, owner, phone])
  })

  test('a published group picture failure is neither retried nor disguised as a successful empty result', async () => {
    const failure = new RpcTransportError('timeout', true)
    amqpRpcMock.mockRejectedValue(failure)
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, provider: 'zapo', server: 'synthetic-photo-owner' }))
    await expect(incoming.groupProfilePicture('999123456789', '12036300000004@g.us')).rejects.toBe(failure)
    expect(amqpRpcMock).toHaveBeenCalledTimes(1)
  })

  test('routes contact verification to the Zapo worker selected by the session', async () => {
    const phone = '556600000000'
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, server: 'server_2', provider: 'zapo' }))
    amqpRpcMock.mockResolvedValue([{ input: '5566111', wa_id: '111@lid', status: 'valid' }])

    await expect(incoming.contacts(phone, ['5566111'])).resolves.toHaveLength(1)
    expect(amqpRpcMock).toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_2.zapo`,
      phone,
      { type: 'provider_operation', action: 'contacts', args: [['5566111']] },
      { type: 'direct', priority: 5, maxRetries: 0 },
    )
  })

  test('routes address-book contact creation to the Zapo worker', async () => {
    const phone = '556600000000'
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, server: 'server_2', provider: 'zapo' }))
    const input = { phone_number: '5511988887777', full_name: 'Maria Silva' }
    amqpRpcMock.mockResolvedValue({ success: true, contact: input })

    await incoming.saveContact(phone, input)

    expect(amqpRpcMock).toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_2.zapo`,
      phone,
      { type: 'provider_operation', action: 'saveContact', args: [input] },
      { type: 'direct', priority: 5, maxRetries: 0 },
    )
  })

  test('rejects Baileys operations without publishing to an inactive queue', async () => {
    const incoming = new IncomingAmqp(async () => ({
      ...defaultConfig,
      server: 'server_1',
      provider: 'baileys',
    }))

    await expect(
      incoming.send('5566', {
        type: 'text',
        to: '5577',
        text: { body: 'teste' },
      }),
    ).rejects.toThrow('baileys_provider_disabled_deregister_required')
    expect(amqpPublishMock).not.toHaveBeenCalled()
  })

  test('requests a pairing code from the selected provider worker', async () => {
    const incoming = new IncomingAmqp(async () => ({ ...defaultConfig, server: 'server_2', provider: 'zapo' }))
    amqpRpcMock.mockResolvedValue('1234-5678')
    await expect(incoming.requestPairingCode('5566')).resolves.toBe('1234-5678')
    expect(amqpRpcMock).toHaveBeenCalledWith(
      UNOAPI_EXCHANGE_BRIDGE_NAME,
      `${UNOAPI_QUEUE_INCOMING}.server_2.zapo`,
      '5566',
      { type: 'provider_operation', action: 'requestPairingCode', args: [] },
      { type: 'direct', priority: 5, maxRetries: 0 },
    )
  })
})
