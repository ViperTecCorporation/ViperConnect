import { assertChatwootMediaIntegrity } from '../../src/services/messages/webhook_media_integrity'

const envelope = (message: any, echo = false) => ({entry:[{changes:[{value:{[echo ? 'message_echoes' : 'messages']:[message]}}]}]})

describe('Chatwoot media integrity', () => {
  test.each(['audio','video','image','document','sticker'])('rejects empty %s payloads without exposing data', type => {
    expect(() => assertChatwootMediaIntegrity(envelope({id:'event',type,[type]:{caption:'not a file'}})))
      .toThrow('503: webhook_media_payload_incomplete')
    expect(() => assertChatwootMediaIntegrity(envelope({id:'event',type}))).toThrow('webhook_media_payload_incomplete')
  })

  test.each([false,true])('preserves complete messages and echoes (echo=%s)', echo => {
    const payload=envelope({id:'event',type:'audio',audio:{id:'session/file',mime_type:'audio/ogg'}},echo)
    const before=JSON.stringify(payload)
    expect(() => assertChatwootMediaIntegrity(payload)).not.toThrow()
    expect(JSON.stringify(payload)).toBe(before)
  })

  test('does not infer media from text or interfere with receipts', () => {
    expect(() => assertChatwootMediaIntegrity(envelope({id:'event',type:'text',text:{body:'audio'}}))).not.toThrow()
    expect(() => assertChatwootMediaIntegrity({entry:[{changes:[{value:{statuses:[{id:'event',status:'read'}]}}]}]})).not.toThrow()
  })

  test('retains visual stickers whose optional audio failed independently', () => {
    expect(() => assertChatwootMediaIntegrity(envelope({id:'event',type:'sticker',sticker:{id:'session/visual',audio:{available:false,error:'download_failed'}}})))
      .not.toThrow()
  })

  test('does not request media for view-once placeholders', () => {
    expect(() => assertChatwootMediaIntegrity(envelope({id:'event',type:'audio',message_type:'view_once'}))).not.toThrow()
  })
})
