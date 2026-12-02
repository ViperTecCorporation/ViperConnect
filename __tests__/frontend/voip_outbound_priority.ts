import { ViperConnectApp } from '../../frontend/app'
import { orderedOutboundLineIds, outboundPriorityPayload, renderOutboundPriority } from '../../frontend/features/voip_outbound_priority'
import { renderVoipResourceModal } from '../../frontend/pages/voip'

const state = {
  companies: [{ id: 'company', label: 'Empresa' }],
  accounts: [
    { id: 'reserve', label: 'Reserva', companyId: 'company' },
    { id: 'primary', label: 'Principal', companyId: 'company' },
    { id: 'other', label: 'Outra empresa', companyId: 'other-company' },
  ],
  lineGroups: [{ id: 'group', companyId: 'company', inboundSessionIds: ['reserve', 'primary'], outboundPrioritySessionIds: ['primary', 'reserve'] }],
}

test('preserves the saved outbound priority instead of the account registration order', () => {
  const html = renderVoipResourceModal(state, 'lineGroups', 'group')
  const priority = html.split('data-voip-outbound-priority-list')[1]
  expect(priority.indexOf('Principal')).toBeLessThan(priority.indexOf('Reserva'))
  expect(html).toContain('Prioridade de saída (sem prefixo)')
  expect(html).toContain('data-line-id="primary" data-direction="up" aria-label="Subir Principal na prioridade" disabled')
  expect(html).toContain('data-line-id="reserve" data-direction="down" aria-label="Descer Reserva na prioridade" disabled')
  expect(html).toContain('Com prefixo, usa somente a linha solicitada')
  expect(priority).not.toContain('Outra empresa')
})

test('serializes only selected lines in explicit priority and leaves inbound order alone', () => {
  const data = new FormData()
  data.append('inboundSessionIds', 'reserve'); data.append('inboundSessionIds', 'primary')
  data.append('outboundPrioritySessionIds', 'reserve'); data.append('outboundPrioritySessionIds', 'primary')
  data.set('outboundPriorityOrder', JSON.stringify(['foreign', 'primary', 'primary', 'reserve']))
  const app = Object.create(ViperConnectApp.prototype) as any
  const payload = app.voipResourcePayload('lineGroups', data)
  expect(payload.outboundPrioritySessionIds).toEqual(['primary', 'reserve'])
  expect(payload.inboundSessionIds).toEqual(['reserve', 'primary'])
  const reopened = renderVoipResourceModal({ ...state, lineGroups: [{ ...state.lineGroups[0], ...payload, id: 'group' }] }, 'lineGroups', 'group')
  const priority = reopened.split('data-voip-outbound-priority-list')[1]
  expect(priority.indexOf('Principal')).toBeLessThan(priority.indexOf('Reserva'))
})

test('adds newly selected lines last, drops unchecked lines and tolerates invalid form metadata', () => {
  expect(orderedOutboundLineIds(['reserve', 'primary', 'new'], ['primary', 'reserve'])).toEqual(['primary', 'reserve', 'new'])
  expect(orderedOutboundLineIds(['reserve', 'new'], ['primary', 'reserve'])).toEqual(['reserve', 'new'])
  const data = new FormData()
  data.append('outboundPrioritySessionIds', 'reserve'); data.append('outboundPrioritySessionIds', 'primary')
  for (const order of ['invalid', '{}', 'null', '[1, null]', '']) {
    data.set('outboundPriorityOrder', order)
    expect(outboundPriorityPayload(data)).toEqual(['reserve', 'primary'])
  }
  expect(outboundPriorityPayload(new FormData())).toEqual([])
})

test('filters company changes and escapes labels and IDs in priority controls', () => {
  const html = renderOutboundPriority([
    { id: 'unsafe"', label: '<img src=x onerror=alert(1)>', companyId: 'company' },
    { id: 'foreign', label: 'Foreign', companyId: 'other' },
  ], ['foreign', 'unsafe"', 'missing'], 'company')
  expect(html).not.toContain('<img')
  expect(html).toContain('&lt;img')
  expect(html).not.toContain('Foreign')
  expect(html).not.toContain('missing')
  expect(renderOutboundPriority(state.accounts, [], 'company')).toContain('Selecione as linhas de saída')
})
