/**
 * Whose a credential is: a person's own device, or a program's.
 *
 * A request from off this machine reads as the person once its credential is accepted
 * (routes/person-caller.ts). Two accepted credentials are not a person's device: an API key, made
 * for scripts, and on a companion the token of the leader's own server, which that server keeps in a
 * file to sync with. Whatever runs as the same user can read either, so a call made with one is a
 * program's: it reaches the same routes, answers or decides nothing in the person's name, and starts
 * work at most as loose as any other script may (core/sessions/delegated-mode.ts).
 *
 * The mark is the one a script puts on its own calls (lib/cli-sender.ts), so every rule that reads
 * the person reads it, here and past the companion's forward (v1-forward/policy.ts). It is written
 * over whatever the client sent, and it only ever lowers trust.
 *
 * Known limit: only the companion's recorded owner (or, with none recorded, the device that made its
 * machine credentials) is known to be a server. The token of a second computer's server looks like that
 * computer's own pairing, so it still reads as the person's.
 *
 * A new credential kind does not compile until it is classed here, and a new place that accepts a
 * credential fails tests/web/middleware/credential-class.test.ts until it stamps or says why not.
 */
import type { IncomingHttpHeaders } from 'node:http'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'

/** What `validateBearerCredential` accepts. `ownerServer`: the device record of the leader's own server (core/device-actor.ts hasOwnerRights). */
export interface Credential {
  name: string
  kind: 'device' | 'api_key' | 'machine'
  bridgeScope?: 'status-only'
  console?: string
  ownerServer?: true
}

const WHOSE: Record<Credential['kind'], (cred: Credential) => 'personal' | 'program'> = {
  device: (cred) => (cred.ownerServer ? 'program' : 'personal'),
  api_key: () => 'program',
  // A host's bridge token: refused on every page and API route, a program's wherever else it is read.
  machine: () => 'program',
}

export const credentialIs = (cred: Credential): 'personal' | 'program' => WHOSE[cred.kind](cred)

/** Mark a request whose accepted credential is a program's, before any route or socket reads who asks. */
export function stampCredential(req: { headers: IncomingHttpHeaders }, cred: Credential): void {
  if (credentialIs(cred) === 'program') req.headers[CALLER_KIND_HEADER] = 'automation'
}
