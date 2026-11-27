import type { Request, Response } from 'express'
import type { ContactSync } from '../services/contacts/contact_sync_types'
import { SendError } from '../services/send_error'
import logger from '../services/logger'

const validId = (value: unknown) => typeof value === 'string' && /^\d{1,30}@lid$/.test(value)

export class ContactSyncController {
  constructor(private readonly sync: ContactSync) {}

  private async respond(res: Response, work: () => Promise<unknown>) {
    res.setHeader('Cache-Control', 'no-store')
    try { return res.status(200).send(await work()) }
    catch (error) {
      if (error instanceof SendError && error.code >= 400 && error.code <= 599) return res.status(error.code).send({ error: error.title })
      logger.warn({ code: 'contact_sync_unavailable' }, 'Contact sync read unavailable')
      return res.status(503).send({ error: 'contact_sync_unavailable' })
    }
  }

  capabilities(req: Request, res: Response) { return this.respond(res, () => this.sync.capabilities(req.params.phone)) }

  changes(req: Request, res: Response) {
    return this.respond(res, async () => {
      if (Object.keys(req.query).some(key => !['cursor', 'limit'].includes(key))
        || (req.query.cursor !== undefined && (typeof req.query.cursor !== 'string' || !req.query.cursor || req.query.cursor.length > 2048))
        || (req.query.limit !== undefined && (typeof req.query.limit !== 'string' || !/^\d{1,3}$/.test(req.query.limit)))) throw new SendError(400, 'contact_sync_query_invalid')
      const limit = req.query.limit === undefined ? 100 : Number(req.query.limit)
      if (limit < 1 || limit > 200) throw new SendError(400, 'contact_sync_limit_invalid')
      return this.sync.changes(req.params.phone, { limit, ...(req.query.cursor ? { cursor: req.query.cursor as string } : {}) })
    })
  }

  read(req: Request, res: Response) {
    return this.respond(res, () => {
      if (!validId(req.params.user_id)) throw new SendError(400, 'contact_sync_user_id_invalid')
      return this.sync.read(req.params.phone, req.params.user_id)
    })
  }

  patch(req: Request, res: Response) {
    return this.respond(res, () => {
      const body = req.body
      if (!validId(req.params.user_id) || !body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !['expected_version', 'full_name', 'phone_number'].includes(key))
        || typeof body.expected_version !== 'string' || !body.expected_version.trim() || body.expected_version.length > 2048
        || (body.full_name === undefined && body.phone_number === undefined)
        || (body.full_name !== undefined && (typeof body.full_name !== 'string' || !body.full_name.trim() || body.full_name.length > 256))
        || (body.phone_number !== undefined && (typeof body.phone_number !== 'string' || !/^\d{7,15}$/.test(body.phone_number)))) throw new SendError(400, 'contact_sync_patch_invalid')
      return this.sync.patch(req.params.phone)
    })
  }
}
