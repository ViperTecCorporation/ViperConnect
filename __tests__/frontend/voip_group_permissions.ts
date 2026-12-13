import { voipGroupPermissionsPayload } from '../../frontend/domain/voip_group_permissions'

describe('group direction permissions form payload', () => {
  test('unchecked inbound and checked outbound are independent for a selected member', () => {
    const data = new FormData()
    data.set('extensionPermissionFields:1001', '1')
    data.set('extensionOutbound:1001', 'on')
    expect(voipGroupPermissionsPayload(data, ['1001'], 'extension')).toEqual({ '1001': { inbound: false, outbound: true } })
  })
  test('both switches can be disabled without removing membership', () => {
    const data = new FormData()
    data.set('groupPermissionFields:support', '1')
    expect(voipGroupPermissionsPayload(data, ['support'], 'group')).toEqual({ support: { inbound: false, outbound: false } })
  })
  test('unselected and unrendered legacy controls cannot silently reset other memberships', () => {
    const data = new FormData()
    data.set('groupPermissionFields:support', '1')
    data.set('groupInbound:support', 'on')
    expect(voipGroupPermissionsPayload(data, ['sales'], 'group')).toEqual({})
    expect(voipGroupPermissionsPayload(new FormData(), ['sales'], 'group')).toEqual({})
  })
})
