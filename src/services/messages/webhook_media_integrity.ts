import { SendError } from '../send_error'

const mediaTypes = new Set(['image', 'audio', 'video', 'document', 'sticker'])

/** Chatwoot resolves the file through its provider ID, not a caption or URL.
 * Reject incomplete events before HTTP acknowledgement; keep original retries
 * and identifiers rather than inventing text or a second audio message.
 */
export const assertChatwootMediaIntegrity = (payload: any): void => {
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const value = change?.value
      for (const message of [...(value?.messages || []), ...(value?.message_echoes || [])]) {
        if (!mediaTypes.has(message?.type) || message?.message_type === 'view_once') continue
        const media = message[message.type]
        if (!media || typeof media !== 'object' || typeof media.id !== 'string' || !media.id.trim()) {
          throw new SendError(503, 'webhook_media_payload_incomplete')
        }
      }
    }
  }
}
