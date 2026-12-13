import { escapeHtml } from '../core/html.js'

const parseOrder = (value: unknown): string[] => {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && Boolean(id)) : []
  } catch { return [] }
}

export const orderedOutboundLineIds = (selected: string[], previous: string[]): string[] => {
  const allowed = new Set(selected)
  return [...new Set([...previous, ...selected])].filter(id => allowed.has(id))
}

export const outboundPriorityPayload = (data: FormData): string[] => orderedOutboundLineIds(
  data.getAll('outboundPrioritySessionIds').map(String).filter(Boolean),
  parseOrder(data.get('outboundPriorityOrder')),
)

const renderPriorityList = (ids: string[], labels: Map<string, string>): string => ids.length
  ? `<ol class="voip-outbound-priority__list" aria-label="Ordem de prioridade de saída">${ids.map((id, index) => {
    const label = labels.get(id) || id
    return `<li class="voip-outbound-priority__row"><span class="voip-outbound-priority__number">${index + 1}</span><span class="voip-outbound-priority__label">${escapeHtml(label)}${index === 0 ? '<small>Primeira opção</small>' : ''}</span><div class="voip-outbound-priority__actions"><button class="btn btn--icon btn--ghost" type="button" data-action="move-voip-outbound-line" data-line-id="${escapeHtml(id)}" data-direction="up" aria-label="Subir ${escapeHtml(label)} na prioridade" ${index === 0 ? 'disabled' : ''}>↑</button><button class="btn btn--icon btn--ghost" type="button" data-action="move-voip-outbound-line" data-line-id="${escapeHtml(id)}" data-direction="down" aria-label="Descer ${escapeHtml(label)} na prioridade" ${index === ids.length - 1 ? 'disabled' : ''}>↓</button></div></li>`
  }).join('')}</ol>`
  : '<p class="muted">Selecione as linhas de saída para definir a prioridade.</p>'

export const renderOutboundPriority = (items: Array<{ id: string; label?: string; companyId?: string }>, current: unknown, companyId: string): string => {
  const eligible = items.filter(item => !companyId || item.companyId === companyId)
  const saved = parseOrder(current)
  const ids = orderedOutboundLineIds(eligible.filter(item => saved.includes(item.id)).map(item => item.id), saved)
  const labels = new Map(eligible.map(item => [item.id, item.label || item.id]))
  return `<input type="hidden" name="outboundPriorityOrder" value="${escapeHtml(JSON.stringify(ids))}"><div data-voip-outbound-priority-list aria-live="polite">${renderPriorityList(ids, labels)}</div>`
}

export const refreshOutboundPriority = (container: Element): void => {
  const picker = container.closest<HTMLElement>('[data-voip-outbound-priority]')
  const order = picker?.querySelector<HTMLInputElement>('[name="outboundPriorityOrder"]')
  const list = picker?.querySelector<HTMLElement>('[data-voip-outbound-priority-list]')
  if (!picker || !order || !list) return
  const checked = Array.from(picker.querySelectorAll<HTMLInputElement>('[name="outboundPrioritySessionIds"]:checked'))
  const ids = orderedOutboundLineIds(checked.map(input => input.value), parseOrder(order.value))
  const labels = new Map(checked.map(input => [input.value, input.closest('label')?.querySelector('span')?.textContent || input.value]))
  order.value = JSON.stringify(ids)
  list.innerHTML = renderPriorityList(ids, labels)
}

export const moveOutboundPriority = (button: HTMLElement): void => {
  const picker = button.closest<HTMLElement>('[data-voip-outbound-priority]')
  const order = picker?.querySelector<HTMLInputElement>('[name="outboundPriorityOrder"]')
  if (!picker || !order) return
  refreshOutboundPriority(picker)
  const ids = parseOrder(order.value)
  const index = ids.indexOf(button.dataset.lineId || '')
  const direction = button.dataset.direction
  if (index < 0 || (direction !== 'up' && direction !== 'down')) return
  const next = index + (direction === 'up' ? -1 : 1)
  if (next < 0 || next >= ids.length) return
  ;[ids[index], ids[next]] = [ids[next], ids[index]]
  order.value = JSON.stringify(ids)
  refreshOutboundPriority(picker)
  const buttons = Array.from(picker.querySelectorAll<HTMLButtonElement>('[data-action="move-voip-outbound-line"]'))
    .filter(item => item.dataset.lineId === button.dataset.lineId && !item.disabled)
  ;(buttons.find(item => item.dataset.direction === direction) || buttons[0])?.focus()
}
