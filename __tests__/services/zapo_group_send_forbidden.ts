jest.mock('../../src/amqp', () => ({ amqpPublish: jest.fn().mockResolvedValue(undefined) }))

import { dirname, join } from 'node:path'
import { mockDeep } from 'jest-mock-extended'
import type { WaClient } from 'zapo-js'
import type { DataStore } from '../../src/services/data_store'
import type { Incoming } from '../../src/services/incoming'
import type { Outgoing } from '../../src/services/outgoing'
import { ZapoMessages } from '../../src/services/zapo/zapo_messages'
import { IncomingJob } from '../../src/jobs/incoming'
import { defaultConfig } from '../../src/services/config'
import { SendError } from '../../src/services/send_error'
import { amqpPublish } from '../../src/amqp'

const forbiddenMessage = 'group.metadata iq failed (403: forbidden)'
const group = '120363000000001@g.us'
const payload = { to: group, type: 'text', text: { body: 'Synthetic permission test' } }
const subject = (composingMessage = false) => {
  const client = mockDeep<WaClient>(), dataStore = mockDeep<DataStore>()
  return { client, dataStore, messages: new ZapoMessages(client, dataStore, { composingMessage, phone: '15550000001' }) }
}

beforeEach(() => jest.clearAllMocks())

test.each([false, true])('preserves the original ambiguous group forbidden error (composing=%s)', async composing => {
  const { client, dataStore, messages } = subject(composing), cause = new Error(forbiddenMessage)
  client.message.send.mockRejectedValue(cause)
  await expect(messages.send(payload)).rejects.toBe(cause)
  expect(cause).not.toBeInstanceOf(SendError)
  expect(client.message.send).toHaveBeenCalledTimes(1)
  expect(dataStore.setKey).not.toHaveBeenCalled(); expect(dataStore.setUnoId).not.toHaveBeenCalled()
  if (composing) expect(client.presence.sendChatstate).toHaveBeenLastCalledWith(group, { state: 'paused' })
})

test.each([
  ['123@lid', new Error(forbiddenMessage)],
  [group, new Error('HTTP 403')],
  [group, new Error('image_download_failed: HTTP 403')],
  [group, new Error('group.metadata iq failed (403: not-authorized)')],
  [group, new Error('group.metadata iq failed (500: forbidden)')],
  [group, new Error(`${forbiddenMessage} additional-context`)],
  [group, new Error('socket temporarily unavailable')],
  [group, Object.assign(new Error('reset after publish'), { code: 'ECONNRESET' })],
  [group, new Error('message ack timeout')],
  [group, { message: forbiddenMessage }],
] as const)('preserves unproven or non-group send failures %s / %s', async (to, failure) => {
  const { client, messages } = subject()
  client.message.send.mockRejectedValue(failure)
  await expect(messages.send({ ...payload, to })).rejects.toBe(failure)
  expect(client.message.send).toHaveBeenCalledTimes(1)
})

test('does not reclassify a persistence failure after a provider ACK, even when its text matches', async () => {
  const { client, dataStore, messages } = subject(), failure = new Error(forbiddenMessage)
  client.message.send.mockResolvedValue({ id: 'provider-acknowledged' } as never)
  dataStore.setUnoId.mockRejectedValue(failure)
  await expect(messages.send(payload)).rejects.toBe(failure)
  expect(client.message.send).toHaveBeenCalledTimes(1)
})

test('actual SDK ephemeral preflight can fail before publication, but the facade and first job attempt preserve its original error', async () => {
  const sdk = join(dirname(require.resolve('zapo-js/package.json')), 'dist')
  const { assertIqResult } = require(join(sdk, 'transport/node/query.js'))
  const { createGroupMetadataCache } = require(join(sdk, 'client/messaging/group-metadata.js'))
  const { WaMessageDispatchCoordinator } = require(join(sdk, 'client/coordinators/WaMessageDispatchCoordinator.js'))
  let original: unknown
  const queryGroupMetadata = jest.fn(async () => {
    try { assertIqResult({ tag: 'iq', attrs: { type: 'error' }, content: [{ tag: 'error', attrs: { code: '403', text: 'forbidden' } }] }, 'group.metadata') }
    catch (error) { original = error; throw error }
  })
  const publishNode = jest.fn(), emitMessageSend = jest.fn()
  const cache = createGroupMetadataCache({ groupMetadataStore: { getGroupMetadata: async () => null }, queryGroupMetadata, logger: {} })
  const dispatch = new WaMessageDispatchCoordinator({ groupMetadataCache: cache,
    buildMessageContent: async () => ({ message: { conversation: 'Synthetic permission test' } }),
    messageClient: { publishNode }, emitMessageSend })
  const { client, dataStore, messages } = subject()
  client.message.send.mockImplementation((to, content, options) => dispatch.sendMessage(to, content, { ...options, id: 'synthetic-message-id' }))
  const incoming = mockDeep<Incoming>(), outgoing = mockDeep<Outgoing>()
  incoming.send.mockImplementation((_phone, value, options) => messages.send(value, options))
  const job = new IncomingJob(incoming, outgoing, async () => ({ ...defaultConfig, provider: 'zapo', server: 'server_1',
    outgoingIdempotency: false, webhooks: [{ ...defaultConfig.webhooks[0] }], getStore: async () => ({ dataStore }) as never }))
  const thrown = await job.consume('15550000001', { id: 'uno-group-forbidden', payload }, { countRetries: 1, maxRetries: 5 }).catch(error => error)
  expect(thrown).toBe(original)
  expect(thrown).toMatchObject({ message: forbiddenMessage })
  expect(thrown).not.toBeInstanceOf(SendError)
  expect(client.message.send).toHaveBeenCalledTimes(1); expect(queryGroupMetadata).toHaveBeenCalledTimes(1)
  expect(publishNode).not.toHaveBeenCalled(); expect(emitMessageSend).not.toHaveBeenCalled()
  expect(outgoing.sendHttp).not.toHaveBeenCalled(); expect(amqpPublish).not.toHaveBeenCalled()
})

test('actual SDK can throw the identical forbidden error after publish and an ACK; facade and job do not invent a terminal error', async () => {
  const sdk = join(dirname(require.resolve('zapo-js/package.json')), 'dist')
  const { WaMessageDispatchCoordinator } = require(join(sdk, 'client/coordinators/WaMessageDispatchCoordinator.js'))
  const failure = new Error(forbiddenMessage)
  const refreshParticipantUsers = jest.fn(async () => { throw failure })
  const publishNode = jest.fn(async (_node, options) => ({ id: options.id, ack: { phash: 'synthetic-mismatched-phash' } }))
  const dispatch = new WaMessageDispatchCoordinator({
    getCurrentCredentials: () => ({ meJid: '15550000001@s.whatsapp.net' }),
    groupMetadataCache: { resolveParticipantUsers: async () => [], refreshParticipantUsers },
    senderKeyManager: {
      prepareGroupEncryption: async () => ({ distributionMessage: new Uint8Array([1]), ciphertext: { ciphertext: new Uint8Array([2]) }, keyId: 1 }),
      markSenderKeyDistributed: async () => undefined,
    },
    retryTracker: { track: async (_input, send) => send() }, messageClient: { publishNode }, logger: { warn() {}, trace() {} },
  })
  dispatch.encryptGroupDistributionParticipants = async () => ({ fanoutDeviceJids: [], distributionParticipants: [] })
  dispatch.tryBuildReportingTokenArtifacts = () => undefined
  dispatch.buildBotSidecarParticipant = async () => null
  const { client, dataStore, messages } = subject()
  client.message.send.mockImplementation(() => dispatch.publishGroupSenderKeyMessage(group, {
    message: { conversation: 'Synthetic permission test' }, plaintext: new Uint8Array([65, 1]), type: 'text',
    sendOptions: { id: 'synthetic-after-publish' },
  }))
  const incoming = mockDeep<Incoming>(), outgoing = mockDeep<Outgoing>()
  incoming.send.mockImplementation((_phone, value, options) => messages.send(value, options))
  const job = new IncomingJob(incoming, outgoing, async () => ({ ...defaultConfig, provider: 'zapo', server: 'server_1',
    outgoingIdempotency: false, webhooks: [{ ...defaultConfig.webhooks[0] }], getStore: async () => ({ dataStore }) as never }))

  await expect(job.consume('15550000001', { id: 'uno-after-publish', payload }, { countRetries: 1, maxRetries: 5 })).rejects.toBe(failure)

  expect(publishNode).toHaveBeenCalledTimes(1); expect(refreshParticipantUsers).toHaveBeenCalledTimes(1)
  expect(client.message.send).toHaveBeenCalledTimes(1)
  expect(failure).not.toBeInstanceOf(SendError)
  expect(outgoing.sendHttp).not.toHaveBeenCalled(); expect(amqpPublish).not.toHaveBeenCalled()
})
