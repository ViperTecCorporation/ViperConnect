import { SendError } from '../send_error'
import type { DataStore } from '../data_store'

export type MessageAutomation = { source: string; type: string; reference_id: string }

/** Application metadata, never WhatsApp content or an authorization claim. */
export function parseMessageAutomation(value: unknown): MessageAutomation | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).length !== 3) throw new SendError(400, 'automation_invalid')
  const input = value as Record<string, unknown>
  for (const name of ['source', 'type', 'reference_id']) {
    const field = input[name]
    const max = name === 'reference_id' ? 128 : 64
    if (!Object.prototype.hasOwnProperty.call(input, name) || typeof field !== 'string'
      || !field.length || field.length > max || field !== field.trim()
      || /[\u0000-\u001f\u007f]/.test(field)) throw new SendError(400, 'automation_invalid')
    if (name !== 'reference_id' && !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(field)) throw new SendError(400, 'automation_invalid')
  }
  return { source: input.source as string, type: input.type as string, reference_id: input.reference_id as string }
}

export function validateMessageAutomation(payload: any): void {
  const automation = parseMessageAutomation(payload?.automation)
  if (!automation) return
  if (payload.status || !payload.type) throw new SendError(400, 'automation_requires_message')
  payload.automation = automation
}

export function withoutMessageAutomation<T extends object>(payload: T): T {
  if (!Object.prototype.hasOwnProperty.call(payload, 'automation')) return payload
  const copy = { ...payload }
  delete (copy as any).automation
  return copy
}

export function automationMessageIds(id: string, aliases: string[] = []): string[] {
  const ids = [...new Set([id, ...aliases])]
  if (!ids.length || ids.length > 8 || ids.some(value => typeof value !== 'string' || !value.length
    || value.length > 512 || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value))) {
    throw new SendError(400, 'automation_message_id_invalid')
  }
  return ids
}

/** Only call on a destination-specific copy. IDs and partner aliases stay intact. */
export async function prepareAutomationEchoes(payload: any, chatwoot: boolean, store?: DataStore): Promise<void> {
  for (const entry of payload?.entry || []) for (const change of entry?.changes || []) {
    const value = change?.value || {}
    for (const item of [...(value.messages || []), ...(value.statuses || [])]) delete item.automation
    for (const echo of value.message_echoes || []) {
      const inline = chatwoot ? parseMessageAutomation(echo.automation) : undefined
      delete echo.automation
      if (!chatwoot) continue
      let persisted = echo.id ? await store?.loadMessageAutomation?.(echo.id) : undefined
      if (!persisted && echo.provider_message_id) persisted = await store?.loadMessageAutomation?.(echo.provider_message_id)
      if (persisted && inline && JSON.stringify(persisted) !== JSON.stringify(inline)) throw new SendError(409, 'automation_conflict')
      const automation = persisted ? parseMessageAutomation(persisted) : inline
      if (automation) echo.automation = automation
    }
  }
}
