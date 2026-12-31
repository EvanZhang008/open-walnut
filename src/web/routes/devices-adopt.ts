/**
 * POST /api/devices/adopt and /api/devices/unadopt: the HTTP side of device
 * adoption (core/device-adoption.ts), on both boxes. The Mac calls them on its
 * cloud companion with its own cloud credential, the same one it mints and
 * lists the companion's devices with.
 *
 *   adopt   { name, token_hash, id?, platform?, info? } → { name, instance, adopted }
 *   unadopt { token_hash }                              → { name, instance, revoked, refused }
 *
 * Who may: the same rule as pairing a new device (deviceChangeDecision
 * 'create'): a phone may not (403 phone_cannot_pair), nor an API key (403
 * api_key_cannot_pair); the Mac's token, any other paired non-phone device or
 * this machine itself may.
 * Adopting the same hash again changes nothing; unadopting a hash that is not
 * here answers revoked:false, so both are safe to repeat. refused:true with it
 * means not done, ask again: this box keeps the pairing (a machine credential,
 * the one with the owner's rights), or it could not remove it, or could not
 * record the hash as revoked. refused:false: nothing has the hash, and a copy
 * that arrives later is refused.
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { isCompanion } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { getInstanceId, readDeviceRegistry } from '../../core/device-auth.js'
import { deviceChangeDecision } from '../../core/device-actor.js'
import { AdoptionError, adoptDeviceRecord, revokeAdopted } from '../../core/device-adoption.js'
import { actorOf, sendRefusal } from './devices.js'

export const deviceAdoptionRouter = Router()

function sendAdoptionError(res: Response, err: unknown): boolean {
  if (sendRefusal(res, err)) return true
  if (err instanceof AdoptionError) {
    res.status(err.status).json({ error: err.message, code: err.code })
    return true
  }
  return false
}

deviceAdoptionRouter.post('/adopt', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const out = await adoptDeviceRecord({
      name: body.name,
      tokenHash: body.token_hash,
      id: body.id,
      platform: body.platform,
      info: body.info,
      // On the companion the pairing comes from the primary, and the other way round.
      adoptedFrom: isCompanion() ? 'primary' : 'cloud',
    }, { by: actorOf(req) })
    res.json({ name: out.name, instance: await getInstanceId(), adopted: out.adopted })
  } catch (err) {
    if (sendAdoptionError(res, err)) return
    next(err)
  }
})

deviceAdoptionRouter.post('/unadopt', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const decision = deviceChangeDecision(await readDeviceRegistry(), actorOf(req), 'create', '', isCompanion())
    if (!decision.ok) throw decision.refusal
    // Same as any revoke: the pushes stop too (they may live on the primary).
    const { name, refused, push } = await revokeAdopted((req.body as Record<string, unknown> | undefined)?.token_hash)
    if (name) log.web.info('devices: pairing removed by hash', { name, ...(push?.pending ? { pushRevokePending: push.pending } : {}) })
    res.json({ name, instance: await getInstanceId(), revoked: name !== null, refused, ...(push?.pending ? { pushRevokePending: true } : {}) })
  } catch (err) {
    if (sendAdoptionError(res, err)) return
    next(err)
  }
})
