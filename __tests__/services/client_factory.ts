jest.mock('../../src/services/client_baileys', () => ({ getClientBaileys: jest.fn() }))
jest.mock('../../src/services/client_zapo', () => ({
  ClientZapo: jest.fn().mockImplementation(() => ({ connect: jest.fn().mockResolvedValue(undefined) })),
}))

import { mockDeep } from 'jest-mock-extended'
import { clients } from '../../src/services/client'
import { getClientBaileys } from '../../src/services/client_baileys'
import { ClientZapo } from '../../src/services/client_zapo'
import { defaultConfig } from '../../src/services/config'
import { SendError } from '../../src/services/send_error'
import type { Listener } from '../../src/services/listener'
import { getClientProvider } from '../../src/services/providers/client_factory'

describe('provider client factory', () => {
  beforeEach(() => {
    clients.clear()
    jest.clearAllMocks()
  })

  test('creates Zapo as the default engine for a new session', async () => {
    const args = {
      phone: '5566',
      listener: mockDeep<Listener>(),
      getConfig: async () => ({ ...defaultConfig, provider: undefined }),
      onNewLogin: jest.fn(),
    }

    const client = await getClientProvider(args)

    expect(client).toBeDefined()
    expect(ClientZapo).toHaveBeenCalledTimes(1)
    expect(getClientBaileys).not.toHaveBeenCalled()
  })

  test('creates and caches a Zapo client for a Zapo session', async () => {
    const args = {
      phone: '5577',
      listener: mockDeep<Listener>(),
      getConfig: async () => ({ ...defaultConfig, provider: 'zapo' as const, autoConnect: true }),
      onNewLogin: jest.fn(),
    }

    const first = await getClientProvider(args)
    const second = await getClientProvider(args)

    expect(first).toBe(second)
    expect(ClientZapo).toHaveBeenCalledTimes(1)
    expect(first.connect).toHaveBeenCalledWith(1)
  })

  test('rejects a legacy Baileys session while its runtime is suppressed', async () => {
    const args = {
      phone: '5511',
      listener: mockDeep<Listener>(),
      getConfig: async () => ({ ...defaultConfig, provider: 'baileys' as const }),
      onNewLogin: jest.fn(),
    }

    await expect(getClientProvider(args)).rejects.toThrow(
      'baileys_provider_disabled_deregister_required',
    )
    expect(getClientBaileys).not.toHaveBeenCalled()
  })

  test('keeps one managed Zapo client while another worker owns the session', async () => {
    const conflict = new SendError(409, 'zapo_session_owned_by_another_worker: 5588')
    ;(ClientZapo as unknown as jest.Mock).mockImplementationOnce(() => ({
      connect: jest.fn().mockRejectedValue(conflict),
      disconnect: jest.fn(),
    }))
    const args = {
      phone: '5588',
      listener: mockDeep<Listener>(),
      getConfig: async () => ({ ...defaultConfig, provider: 'zapo' as const, autoConnect: true }),
      onNewLogin: jest.fn(),
    }

    await expect(getClientProvider(args)).rejects.toBe(conflict)
    const managed = clients.get(args.phone)
    await expect(getClientProvider(args)).resolves.toBe(managed)
    expect(ClientZapo).toHaveBeenCalledTimes(1)
  })

  test('ten simultaneous sessions do not expose clients whose first connection is still pending', async () => {
    const gates = Array.from({ length: 10 }, () => {
      let resolve!: () => void
      const promise = new Promise<void>(done => { resolve = done })
      return { promise, resolve }
    })
    for (const gate of gates) {
      ;(ClientZapo as unknown as jest.Mock).mockImplementationOnce(() => ({
        connect: jest.fn(() => gate.promise), disconnect: jest.fn(),
      }))
    }
    const argumentsByPhone = gates.map((_gate, index) => ({
      phone: `99900000000${index}`,
      listener: mockDeep<Listener>(),
      getConfig: async () => ({ ...defaultConfig, provider: 'zapo' as const, autoConnect: true }),
      onNewLogin: jest.fn(),
    }))
    const first = argumentsByPhone.map(args => getClientProvider(args))
    for (let turn = 0; turn < 20; turn++) await Promise.resolve()
    expect(ClientZapo).toHaveBeenCalledTimes(10)
    let premature = 0
    const duplicate = argumentsByPhone.map(args => getClientProvider(args).then(value => { premature++; return value }))
    try {
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      expect(premature).toBe(0)
    } finally {
      gates.forEach(gate => gate.resolve())
      const originals = await Promise.all(first), copies = await Promise.all(duplicate)
      expect(copies.every((client, index) => client === originals[index])).toBe(true)
      expect(ClientZapo).toHaveBeenCalledTimes(10)
    }
  })

  test('overlapping callers share the first connection failure rather than receiving an unusable client', async () => {
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_resolve, fail) => { reject = fail })
    const failedClient = { connect: jest.fn(() => pending), disconnect: jest.fn().mockResolvedValue(undefined) }
    ;(ClientZapo as unknown as jest.Mock).mockImplementationOnce(() => failedClient)
    const args = {
      phone: '9990000000999', listener: mockDeep<Listener>(),
      getConfig: async () => ({ ...defaultConfig, provider: 'zapo' as const, autoConnect: true }), onNewLogin: jest.fn(),
    }
    const first = getClientProvider(args).then(value => ({ value }), error => ({ error }))
    for (let turn = 0; turn < 20; turn++) await Promise.resolve()
    const duplicate = getClientProvider(args).then(value => ({ value }), error => ({ error }))
    for (let turn = 0; turn < 20; turn++) await Promise.resolve()
    const error = new Error('synthetic first connection failed')
    reject(error)
    const results = await Promise.all([first, duplicate])
    expect(results).toEqual([{ error }, { error }])
    expect(failedClient.disconnect).toHaveBeenCalledTimes(1)
    expect(clients.has(args.phone)).toBe(false)
    // Failure must also release the pending entry for a later controlled retry.
    await expect(getClientProvider(args)).resolves.toBeDefined()
    expect(ClientZapo).toHaveBeenCalledTimes(2)
  })
})
