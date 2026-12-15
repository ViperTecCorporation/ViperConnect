/** Only replace display regions: active editors must stay connected during live updates. */
export const patchMessagePanel = (node: HTMLElement, html: string, conversation: string, composing = false) => {
  const template = document.createElement('template')
  template.innerHTML = html
  const next = template.content
  if (!node.firstElementChild || node.dataset.chatConversation !== conversation) {
    node.replaceChildren(next)
    node.dataset.chatConversation = conversation
    return
  }
  const replaceContents = (selector: string) => {
    const current = node.querySelector<HTMLElement>(selector)
    const incoming = next.querySelector<HTMLElement>(selector)
    if (current && incoming && current.innerHTML !== incoming.innerHTML) current.replaceChildren(...Array.from(incoming.childNodes))
  }
  const currentNew = node.querySelector('.message-new')
  const incomingNew = next.querySelector('.message-new')
  if (!incomingNew) currentNew?.remove()
  else if (!currentNew) node.querySelector('.message-conversations')?.before(incomingNew)
  for (const selector of ['.message-contact-results', '.message-conversations', '.message-live',
    '.message-thread > header', '.message-error', '.message-history', '.message-composer__details']) replaceContents(selector)
  for (const field of Array.from(node.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-chat-input]'))) {
    const incoming = next.querySelector<typeof field>(`[data-chat-input="${field.dataset.chatInput}"]`)
    if (!incoming) continue
    field.disabled = incoming.disabled
    if (field instanceof HTMLInputElement && field.type === 'file') continue
    if (!(composing && field === document.activeElement) && field.value !== incoming.value) field.value = incoming.value
  }
  const send = node.querySelector<HTMLButtonElement>('[data-chat="send"]')
  const incomingSend = next.querySelector<HTMLButtonElement>('[data-chat="send"]')
  if (send && incomingSend) send.disabled = incomingSend.disabled
}

export interface MessageFocus {
  element: HTMLElement
  start?: number | null
  end?: number | null
  direction?: 'forward' | 'backward' | 'none' | null
  scrollTop: number
  scrollLeft: number
}

export const captureMessageFocus = (node?: HTMLElement): MessageFocus | undefined => {
  const element = document.activeElement
  if (!(element instanceof HTMLElement) || !node?.contains(element)) return
  const text = element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element : undefined
  return { element, start: text?.selectionStart, end: text?.selectionEnd, direction: text?.selectionDirection,
    scrollTop: element.scrollTop, scrollLeft: element.scrollLeft }
}

export const restoreMessageFocus = (focus?: MessageFocus) => {
  if (!focus?.element.isConnected) return
  const { element, start, end, direction } = focus
  element.focus({ preventScroll: true })
  if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && start != null && end != null) {
    element.setSelectionRange(start, end, direction || 'none')
  }
  element.scrollTop = focus.scrollTop; element.scrollLeft = focus.scrollLeft
}
