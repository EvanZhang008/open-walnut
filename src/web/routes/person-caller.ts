/**
 * Who is a person on a request: no session id (`x-walnut-caller-sid`), no automation mark from the
 * CLI (`x-walnut-caller-kind`), and an origin that is this computer or a paired device (the phone,
 * through the companion too), never a session on another host. The one rule the person-only routes
 * share (approvals-v1.ts, browser-v1.ts, topics-v1.ts).
 *
 * A request from this computer needs more: what only the person's own clients send, a browser's
 * fetch metadata or the person's `walnut` CLI (local-person-proof.ts), so a bare local process (a
 * session's own `curl localhost`) is not the person. A process that forges those headers on purpose
 * still passes: this guards against an agent's plain request, not against a hostile program here.
 *
 * A browser under automation is never the person on the user's own install, in every proof mode
 * (core/sessions/automated-client.ts; the middleware scopes it only there, so a throwaway server's
 * fixtures still stand in for the person): every form of the rule below reads it so, and a new form
 * must too (tests/web/routes/automated-client-never-person.test.ts; 2026-12-15: an automated
 * browser's answer on a thread card was recorded `by: 'human'` because the writer rule read
 * automation only when a route asked for it).
 *
 * A test run (core/test-run.ts) reaches what the person does and never writes as him, so there are two
 * readings. REACH, what a caller may do: `isPersonCaller` and `noSessionReaches`, which a test run on
 * his own client passes (each such route has its own test-run handling). WORDS, whose words or acts a
 * record names: `isPersonWriting` and `noSessionIsPerson`, which it never passes (2026-12-25: a labelled
 * script's questions were recorded as the user's own typing). A route that records `person`, `human`
 * or `byPerson` reads WORDS. `isPersonInOwnWindow` is WORDS and no call another Walnut forwards here (the cloud companion's
 * forward keeps none of the caller's session headers, so every call it forwards would read as the
 * person): the one rule for what reads or writes a hidden note's text, hides or unhides one, and
 * moves, copies or deletes a hidden or locked note (docs/reference/locked-notes.md).
 */
import type { IncomingHttpHeaders } from 'node:http'
import type { Request } from 'express'
import { LOCAL_ORIGIN, REMOTE_HTTP_ORIGIN } from '../../lib/caller-origin.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { ambientAutomatedClient } from '../../core/sessions/automated-client.js'
import { ambientStandIn } from '../../core/sessions/stand-in-client.js'
import { isOnBehalfOfRemote, requestOrigin } from '../middleware/request-origin.js'
import { claimedRemoteStands, loopbackPersonStands, noSessionStands } from './local-person-proof.js'
import { classifyLocalRequest } from '../middleware/local-trust.js'

/** What the rule reads of a request: its headers and its socket (an HTTP request, or a WebSocket upgrade). */
type CallerRequest = { headers: IncomingHttpHeaders; socket?: { remoteAddress?: string; localPort?: number }; url?: string; method?: string }

function header(req: CallerRequest, name: string): string | undefined {
  const raw = req.headers[name]
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** A person's own request (see the file comment); a `/ws` upgrade reads the same (ws/handler.ts). */
export function isPersonCaller(req: CallerRequest, opts: { quiet?: boolean } = {}): boolean {
  if (ambientAutomatedClient()) return false
  const origin = requestOrigin(req)
  if (header(req, 'x-walnut-caller-sid') || header(req, CALLER_KIND_HEADER)) return false
  if (origin === REMOTE_HTTP_ORIGIN) {
    // A paired device's own socket, or this server's forward for one; never a loopback claim alone.
    return !classifyLocalRequest(req).trusted || claimedRemoteStands(req, opts)
  }
  // This computer: only with what the person's own clients send (local-person-proof.ts).
  return origin === LOCAL_ORIGIN && loopbackPersonStands(req, opts)
}

/** isPersonCaller for a record that says the words or the act are his: a test run's never are (see the file comment). */
export function isPersonWriting(req: CallerRequest, opts: { quiet?: boolean } = {}): boolean {
  return !ambientStandIn() && isPersonCaller(req, opts)
}

/**
 * The caller says itself that it is not the person: it names a session (`x-walnut-caller-sid`), or
 * the CLI marked it an automation (`x-walnut-caller-kind`, lib/cli-sender.ts: a script, a
 * LaunchAgent, cron). True in every proof mode: observe and off keep the old reading for a caller
 * that names nothing, and the old reading never took a marked caller for the person (2026-11-28: in
 * observe, a deep-test notice a script sent with the automation mark was stored as the user's words).
 */
export function callerMarkedNotPerson(req: CallerRequest): boolean {
  // Any caller kind, as isPersonCaller reads it: only `automation` is ever sent, and a forged
  // `person` kind is no proof of the person.
  return !!(header(req, 'x-walnut-caller-sid') || header(req, CALLER_KIND_HEADER))
}

/**
 * For a gate that read "no session id" as the person before 2026-11-28 (changed-by.ts
 * callerSidOrOutside): isPersonCaller in enforce, the old reading outside it (local-person-proof.ts noSessionStands).
 * A browser under automation is no person in every mode: the old reading never took it for him
 * either (send-sent-by.ts routeSource read it before this rule).
 */
export function noSessionReaches(req: CallerRequest): boolean {
  if (ambientAutomatedClient()) return false
  return noSessionStands(req, isPersonCaller(req, { quiet: true }))
}

/**
 * The same for words or acts recorded as his (send-sent-by.ts routeSource, a close or change kept as
 * `byPerson`, an action card's or inbox item's run): a test run's never are.
 */
export function noSessionIsPerson(req: CallerRequest): boolean {
  return !ambientStandIn() && noSessionReaches(req)
}

/** The person in their own window: no session, no automation, no test run, no forwarded call (see the file comment). */
export function isPersonInOwnWindow(req: Request): boolean {
  return isPersonWriting(req) && !isOnBehalfOfRemote(req)
}
