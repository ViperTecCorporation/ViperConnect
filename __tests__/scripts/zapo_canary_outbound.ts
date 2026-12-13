import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const { canaryOutboundPlan } = require('../../scripts/lib/zapo-canary-outbound.cjs')

describe('explicit DEV canary outbound plan', () => {
  const approved = { ZAPO_CANARY_SEND_TO: '5511999999999', ZAPO_CANARY_ALLOW_SEND: 'I_AUTHORIZE_ONE_DEV_TEXT' }
  test('never sends by default', () => expect(canaryOutboundPlan({}, '1.13.0')).toEqual([]))
  test('requires separate recipient and text authorization', () => {
    expect(() => canaryOutboundPlan({ ZAPO_CANARY_SEND_TO: approved.ZAPO_CANARY_SEND_TO }, '1.13.0')).toThrow()
    expect(() => canaryOutboundPlan({ ...approved, ZAPO_CANARY_SEND_TO: 'group@g.us' }, '1.13.0')).toThrow('one numeric recipient')
  })
  test('one text does not imply media authorization', () => {
    const messages = canaryOutboundPlan(approved, '1.13.0')
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ type: 'text', to: approved.ZAPO_CANARY_SEND_TO })
  })
  test('unknown SDK metadata and media flags fail closed', () => {
    expect(() => canaryOutboundPlan(approved, 'unexpected-content')).toThrow('known SDK')
    expect(() => canaryOutboundPlan({ ...approved, ZAPO_CANARY_SEND_DOCUMENT: 'true' }, '1.13.0')).toThrow('document authorization')
    expect(() => canaryOutboundPlan({ ZAPO_CANARY_SEND_DOCUMENT: 'I_AUTHORIZE_ONE_DEV_DOCUMENT' }, '1.13.0')).toThrow('one explicit recipient')
  })
  test('one separately authorized document uses only a fixed synthetic fixture', () => {
    const messages = canaryOutboundPlan({ ...approved, ZAPO_CANARY_SEND_DOCUMENT: 'I_AUTHORIZE_ONE_DEV_DOCUMENT',
      ZAPO_CANARY_MEDIA_PATH: '/private/credentials', ZAPO_CANARY_CONTENT: 'must-not-be-used' }, '1.13.0')
    expect(messages).toHaveLength(2)
    const media = messages[1]
    expect(media).toMatchObject({ type: 'document', document: { mime_type: 'text/plain', filename: 'viperconnect-dev-test.txt' } })
    expect(media.document.link).toBe(path.resolve(__dirname, '../../scripts/fixtures/connection-canary.txt'))
    expect(existsSync(media.document.link)).toBe(true)
    expect(readFileSync(media.document.link, 'utf8')).toContain('no customer data')
    expect(JSON.stringify(messages)).not.toContain('credentials')
    expect(JSON.stringify(messages)).not.toContain('must-not-be-used')
  })
})
