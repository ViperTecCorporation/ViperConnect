import type { Webhook } from './config'
import { SendError } from './send_error'

/** Legacy Lua JSON writers can persist an empty list as {}. Only that empty
 * shape is recoverable without guessing or dropping an existing destination. */
export const webhookList = (value: unknown, source: 'stored' | 'patch'): Webhook[] => {
  if (Array.isArray(value)) return value as Webhook[]
  // Preserve the old setter's value || [] contract for existing clients.
  if (!value) return []
  if (source === 'stored' && value && typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === 0) return []
  throw new SendError(source === 'stored' ? 409 : 400,
    source === 'stored' ? 'session_webhooks_invalid' : 'webhooks_invalid')
}

export const LEGACY_FAKE_WEBHOOK_URL = 'http://localhost:9876/webhooks/fake'

export const normalizeWebhookConfig = (
  value: Partial<Webhook>,
  fallback: Partial<Webhook> = {},
): Webhook => {
  const webhook = { ...fallback, ...value } as Webhook
  if (`${webhook.urlAbsolute || ''}`.trim() && webhook.url === LEGACY_FAKE_WEBHOOK_URL) {
    webhook.url = ''
  }
  return webhook
}

export const webhookHasTarget = (webhook: Partial<Webhook> | undefined): boolean => {
  if (!webhook) return false
  return !!`${webhook.urlAbsolute || webhook.url || ''}`.trim()
}

export const isChatwootWebhook = (webhook: Partial<Webhook> | undefined): boolean => {
  if (!webhook) return false
  const targets = [webhook.url, webhook.urlAbsolute]
    .map((value) => `${value || ''}`.toLowerCase())
  return targets.some((target) => (
    target.includes('chatwoot') || target.includes('/webhooks/whatsapp')
  ))
}

export const resolveWebhookUrl = (webhook: Partial<Webhook>, phone: string): string | undefined => {
  const absolute = `${webhook.urlAbsolute || ''}`.trim()
  if (absolute) return absolute
  const base = `${webhook.url || ''}`.trim().replace(/\/$/, '')
  return base ? `${base}/${phone}` : undefined
}
