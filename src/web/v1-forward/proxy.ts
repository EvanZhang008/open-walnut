/**
 * The companion's half of the forward (policy.ts): while the Mac answers, a
 * phone's /api/v1 call is carried to it (`server.http` over the bridge) and its
 * answer is sent back as it is; otherwise the companion's own route answers.
 *
 * "The Mac answers" is the leader's view, not one request's luck: the Mac's
 * bridge is up, its heartbeat is fresh, the companion does not lead any host,
 * and the user lets the companion stand in for the Mac (the heartbeat carries
 * `cloud_bridge.backup_leader`). A forward the Mac never saw (no bridge, a
 * refusal before the route ran, an old Mac) is answered here instead. A forward
 * that went out and got no answer is answered here only for a read; a write may
 * have been applied, so the phone is told that, never given a second copy.
 *
 * The carrier (replica plan WP13): a byte stream through the Mac's own daemon
 * (stream-forward.ts, the Mac's door is stream-door.ts) when its bridge hello
 * says `bridge-stream-v1`, with no size cap; else the `server.http` frame as
 * before. A stream refused at once was never sent and goes as that frame; one
 * the daemon or the Mac never answers counts as an unanswered call.
 *
 * The web console's task-store writes take the same ladder (consoleMiddleware,
 * mounted on /api/tasks and /api/focus by server.ts on the companion only): one
 * writer while the Mac answers, the companion's own route while it is away.
 */

import type { NextFunction, Request, Response } from 'express'
import type { Duplex } from 'node:stream'
import { log } from '../../logging/index.js'
import { isSelfCallToken } from '../../lib/self-api-root.js'
import { setLeaderPresence } from '../../core/server-role.js'
import { LEADER_HEARTBEAT_MS } from '../../core/leader/protocol.js'
import { picturesGoInline } from './inline-pictures.js'
import type { RelayFailure } from '../routes/v1-control-relay.js'
import { MAX_FORWARD_REQUEST_BYTES, companionAnswers, forwardRequestHeaders, heldCallOf, isSpokenNowCall, isTaskCopyWrite, macAskAnswerOf, onlyLeaderAnswers, ownAskIdOf, parseConsoleCopyCall, parseConsoleTaskWrite, parseForwardUrl, sessionCallOf, phoneCopyReadOf, voiceCutCallOf } from './policy.js'
import { VOICE_CUT_HEARD_MAX, noteVoiceCut } from '../../core/sessions/voice-cut.js'
import { HELD_WHY, companionHeldFor, type HeldCall } from './held.js'
import { refuseWhenDiskFull } from '../middleware/disk-guard.js'
import { forwardOnStream, passLeaderHeaders } from './stream-forward.js'
import { parseActivityRef } from '../../core/activity-detail.js'
import { markCountedOnMac } from './counted-on-mac.js'
import { notePrimaryAnswered } from '../../core/leader/primary-answers.js'

/** What the companion knows of the Mac right now. */
export interface PrimarySnapshot {
  bridge: boolean
  heard: boolean
  lastSeenAt: number
  leading: number
  backupAllowed: boolean | null
  takeoverMs: number
  /** When the bridge now up connected; absent with none. */
  bridgeSince?: number | null
  /** When the bridge was lost; absent while one is up. */
  bridgeLostAt?: number | null
}

export type CallOutcome =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; failure: RelayFailure }

export interface ForwardDeps {
  now: () => number
  primary: () => Promise<PrimarySnapshot | null>
  call: (params: Record<string, unknown>, timeoutMs: number) => Promise<CallOutcome>
  /** WALNUT_COMPANION_FORWARD=0 turns the forward off. */
  enabled: () => boolean
  /**
   * This server's own op call (its Personal AI, its gateway): the companion
   * answering itself, so it keeps its own path and never reaches the Mac as a phone.
   */
  ownCall?: (req: Request) => boolean
  /**
   * The forward on a stream ('bridge-stream-v1', stream-forward.ts): taken when
   * `capable()` (the Mac's daemon said it can), else `call` (server.http) as before.
   */
  stream?: { capable: () => boolean | Promise<boolean>; open: () => Promise<Duplex> }
  /**
   * This box still holds changes of the call's family for the Mac (policy.ts HELD_FOR_MAC): a
   * record in its journal, or a queued or live op. The call then runs here, whose route keeps
   * the order (a task write joins the task queue, a letter turn is held behind the held ones, a
   * session patch is kept behind its session's) and shows what is held (a letter read relays and
   * puts the held turns on top), rather than reach the Mac past them on the forward.
   * 2026-11-22: a letter opened on the phone lost the reply it showed as held for 15 s after the
   * Mac woke (back once the Mac drained), and a reply sent then would have reached the session first.
   */
  heldFor?: (call: HeldCall) => boolean | Promise<boolean>
  /**
   * This box serves the led ask `id` (core/approvals/led-asks.ts servesLedAsk: the switch on, or
   * the ask still in its store): a read or an answer of an approval it made itself (policy.ts
   * ownAskIdOf) is then answered here whoever leads, never carried to the Mac, which holds no such
   * ask. Absent or false: forwarded as before.
   */
  servesLedAsk?: (id: string) => boolean | Promise<boolean>
  /**
   * This box runs the session itself (core/cloud-owned-session.ts): every call about it is answered
   * here, the Mac up or not, for only this box has its record, its process and its transcript.
   */
  ownSession?: (sessionId: string) => boolean | Promise<boolean>
  /** This box holds a copy of the Mac's ask `id` and can keep the person's answer to it for the Mac (core/approvals/mac-asks-away.ts). */
  holdsMacAsk?: (id: string) => Promise<boolean>
  /** Whether the Mac answers a ping now (core/leader/mac-heard.ts), asked before a call about what is said aloud (policy.ts isSpokenNowCall). */
  answersNow?: () => Promise<boolean>
  /** Resolves true once the Mac's bridge is up (at once when it is), false after `timeoutMs`. */
  bridgeBack?: (timeoutMs: number) => Promise<boolean>
  /** A short rest between two asks. */
  rest?: (ms: number) => Promise<void>
}


/** A read waits this long for the Mac before the companion answers it from its copy. */
export const FORWARD_READ_TIMEOUT_MS = 8_000
/** A write waits this long: the Mac may be slow, and a second copy of a write is worse. */
export const FORWARD_WRITE_TIMEOUT_MS = 25_000
/** A Mac that does not know `server.http` is asked again after this. */
const UNSUPPORTED_REST_MS = 10 * 60_000
/**
 * A bridge that dropped is soon back: in 1 to 1.5 s when the line broke, in 4 to 15 s (half within 5.3)
 * when the Mac's server restarts for a deploy; after a restart its daemon dials
 * in a moment before its server can take a call ("no primary server connected"). A call only the Mac can
 * answer (policy.ts onlyLeaderAnswers) waits this long in all for both when the drop is this fresh, rather
 * than be refused by a box that holds nothing to answer it from. A Mac gone longer is not waited for.
 * Without the wait, every such call (an Acknowledge on the phone) is refused until the bridge is back.
 */
const MAC_BACK_MS = 15_000
const FRESH_DROP_MS = 20_000
/** Between two asks of a Mac whose server is not up yet. */
const ASK_AGAIN_MS = 500
/** The phone gives up on a call after 30 s: every wait of one call together stays under this. */
const CALL_MS = 28_000
/** At most this many reads are in flight to the Mac; more are answered here. */
const MAX_INFLIGHT_READS = 16

type Why =
  | 'turned-off' | 'no-bridge' | 'no-leader' | 'primary-unheard' | 'primary-silent' | 'primary-suspect'
  | 'companion-leads' | 'not-allowed' | 'primary-too-old'

/**
 * Whether the Mac answers, from the snapshot. `suspectAt`: a forward went out
 * and got no answer then; until the Mac is heard again after it, by a heartbeat or by
 * dialing a new bridge, it is not asked. `suspectAsked`: when that forward was sent, so a bridge that
 * replaced the one it went out on counts although the call failed only after.
 */
export function macAnswers(s: PrimarySnapshot | null, now: number, suspectAt: number, unsupportedUntil: number, suspectAsked = suspectAt): Why | null {
  if (!s) return 'no-leader'
  if (!s.bridge) return 'no-bridge'
  if (!s.heard) return 'primary-unheard'
  if (now - s.lastSeenAt > Math.min(3 * LEADER_HEARTBEAT_MS, s.takeoverMs)) return 'primary-silent'
  if (suspectAt > 0 && s.lastSeenAt <= suspectAt && (s.bridgeSince ?? 0) <= suspectAsked) return 'primary-suspect'
  if (s.leading > 0) return 'companion-leads'
  if (s.backupAllowed !== true) return 'not-allowed'
  if (unsupportedUntil > now) return 'primary-too-old'
  return null
}

/** Away by the companion's own view; unknown (never heard, no leader) is not away. */
const AWAY = new Set<Why>(['no-bridge', 'primary-silent', 'primary-suspect', 'companion-leads'])
/** How often the companion's one view of the leader (core/server-role.ts) is brought up to date. */
const PRESENCE_TICK_MS = 5_000

export interface ForwardStatus {
  forwarded: number
  /** Of `forwarded`, the calls carried on a stream (bridge-stream-v1). */
  streamed: number
  /** Streams refused at once (nothing sent) whose call then went as one server.http frame. */
  streamRefused: number
  /** Calls answered here, by why. */
  answeredHere: Record<string, number>
  /** Writes that went out and got no answer (the phone was told it may have been applied). */
  unanswered: number
  /** Calls the phone left before the Mac answered: never a mark against the Mac. */
  callerGone: number
  lastForwardAt: number | null
  lastAnsweredHere: { why: string; at: number } | null
}

/** What a call that went out and got no answer does: the mark against the Mac, and what a read then answers. */
interface Unanswered { mark: () => void; read: () => Promise<void>; refused: (status: unknown) => Promise<void>; notSent: (why?: string) => Promise<void> }

function hasBody(req: Request): boolean {
  return Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined
}

/** The JSON body as it arrived, or 'unsupported' for any other kind (it stays here). */
function bodyOf(req: Request): Buffer | null | 'unsupported' {
  if (!hasBody(req)) return null
  const type = String(req.headers['content-type'] ?? '')
  if (!/^application\/([\w.-]+\+)?json\b/i.test(type) || req.body === undefined) return 'unsupported'
  return Buffer.from(JSON.stringify(req.body))
}

export function createV1Forward(deps: ForwardDeps) {
  const status: ForwardStatus = { forwarded: 0, streamed: 0, streamRefused: 0, answeredHere: {}, unanswered: 0, callerGone: 0, lastForwardAt: null, lastAnsweredHere: null }
  let suspectAt = 0
  let suspectAsked = 0
  let unsupportedUntil = 0
  let inflightReads = 0
  let lastLoggedWhy: string | null = null

  function answerHere(why: string, req: Request, res: Response, next: NextFunction): void {
    status.answeredHere[why] = (status.answeredHere[why] ?? 0) + 1
    status.lastAnsweredHere = { why, at: deps.now() }
    // Says why the Mac was not asked, once per change: a sleeping Mac would log every poll.
    if (why !== lastLoggedWhy && !/^(stream|send|chat|identity|bytes|device-data|task-copy|paged|launch|own-call|own-ask|own-session)$/.test(why)) {
      lastLoggedWhy = why
      log.web.info('v1 forward: the companion answers itself', { why, method: req.method, path: req.path })
    }
    // Answered here, a write lands on this disk: the disk guard let it pass for the Mac (takesWrite).
    if (refuseWhenDiskFull(req, res)) return
    res.setHeader('X-Walnut-Answered-By', 'companion')
    next()
  }

  /**
   * Whether this write goes through the forward, which carries it to the Mac or, answering it
   * here, refuses it on a full disk itself (answerHere): the disk guard leaves it to the forward.
   */
  function takesWrite(req: Request): boolean {
    if (!deps.enabled()) return false
    const method = req.method.toUpperCase()
    const v1 = parseForwardUrl(req.originalUrl)
    if (v1) return companionAnswers(method, v1.rel) === null
    return !!parseConsoleTaskWrite(method, req.originalUrl) || !!parseConsoleCopyCall(method, req.originalUrl)
  }

  /**
   * A voice cut on its way to the Mac is noted here too (policy.ts voiceCutCallOf), and its body
   * takes the id it was noted under, so the Mac (or this box's own route, the Mac away) holds the
   * same cut under the same id: whichever box prepares the session's next message tells it.
   */
  function noteVoiceCutHere(method: string, req: Request): void {
    const cut = voiceCutCallOf(method, req.path)
    const body = req.body as { heard?: unknown; id?: unknown; unheard?: unknown } | null | undefined
    if (!cut || !body || typeof body !== 'object' || typeof body.heard !== 'string' || body.heard.length > VOICE_CUT_HEARD_MAX) return
    body.id = noteVoiceCut(cut.sessionId, body.heard, deps.now(), typeof body.id === 'string' ? body.id : undefined, body.unheard).id
  }

  async function keptReadOff(method: string, rel: string): Promise<boolean> {
    const read = phoneCopyReadOf(method, rel)
    if (!read) return false
    try {
      return (await import('../../core/replication/kinds/gate.js')).copyKindOff(read.kind)
    } catch { return false }
  }

  async function middleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    const method = req.method.toUpperCase()
    if (!deps.enabled()) return answerHere('turned-off', req, res, next)
    if (deps.ownCall?.(req)) return answerHere('own-call', req, res, next)
    const ownAsk = deps.servesLedAsk ? ownAskIdOf(method, req.path) : null
    if (ownAsk && await deps.servesLedAsk!(ownAsk)) return answerHere('own-ask', req, res, next)
    const session = deps.ownSession ? sessionCallOf(req.path, req.query?.ref, (ref) => parseActivityRef(ref)?.sessionId ?? null) : null
    if (session && await deps.ownSession!(session)) return answerHere('own-session', req, res, next)
    const kept = companionAnswers(method, req.path)
    // A kept read of a copy turned off for this box (policy.ts phoneCopyReadOf): the Mac's while it answers.
    if (kept && !(await keptReadOff(method, req.path))) return answerHere(kept, req, res, next)
    // A thread write waits for no held task write: this box holds nothing it could overtake.
    const call: HeldCall | null = isTaskCopyWrite(method, req.path) && !onlyLeaderAnswers(req.originalUrl) ? { family: 'task-writes' } : heldCallOf(method, req.path)
    noteVoiceCutHere(method, req)
    if (isSpokenNowCall(method, req.path) && deps.answersNow && !(await deps.answersNow())) return answerHere('primary-silent', req, res, next)
    return toMac(req, res, next, method, call)
  }

  /**
   * Whether this box holds something for the Mac that the call would read past or overtake, as
   * the why it answers here; null when not. What was made here first reaches the Mac first, and
   * a read made here shows it.
   */
  async function heldHere(call: HeldCall | null): Promise<string | null> {
    if (!call || !deps.heldFor || !(await deps.heldFor(call))) return null
    return HELD_WHY[call.family]
  }

  /**
   * The web console's task-store writes (policy.ts CONSOLE_TASK_WRITES), mounted on
   * /api/tasks and /api/focus: while the Mac answers, the Mac is their one writer
   * (replica plan WP13) and nothing is applied here; its copy shows the write after the
   * round the Mac sends at once. Away, or refused by an older Mac, they fall through to
   * this server's own route: a local write, sent to the Mac as an op or queued by field.
   * Every other call on these routes (the reads, the writes not on the list) passes by.
   */
  async function consoleMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    const method = req.method.toUpperCase()
    if (!parseConsoleTaskWrite(method, req.originalUrl)) return next()
    if (!deps.enabled()) return answerHere('turned-off', req, res, next)
    if (deps.ownCall?.(req)) return answerHere('own-call', req, res, next)
    return toMac(req, res, next, method, { family: 'task-writes' })
  }

  /**
   * A console call about what this box's copy does not keep (policy.ts CONSOLE_COPY_READS
   * and CONSOLE_COPY_WRITES, core/companion-forward.ts): the Mac answers it while it
   * answers; else `next` answers here. A write that went out unanswered is told so (504).
   */
  async function consoleCopyMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    const method = req.method.toUpperCase()
    if (!parseConsoleCopyCall(method, req.originalUrl)) return next()
    if (!deps.enabled()) return answerHere('turned-off', req, res, next)
    if (deps.ownCall?.(req)) return answerHere('own-call', req, res, next)
    return toMac(req, res, next, method, null)
  }

  /**
   * A read only the Mac can answer was cut by its bridge dropping: it is asked once more on the
   * bridge that replaced it. A Mac that let the read run out on a bridge still up is not.
   */
  async function askAgain(req: Request, came: number, askedAt: number): Promise<boolean> {
    const left = CALL_MS - FORWARD_READ_TIMEOUT_MS - (deps.now() - came)
    if (left <= 0 || !onlyLeaderAnswers(req.originalUrl) || !(await deps.bridgeBack?.(Math.min(left, MAC_BACK_MS)))) return false
    return ((await deps.primary())?.bridgeSince ?? 0) > askedAt
  }

  /**
   * The one ladder both mounts take once the call is the Mac's to answer. `held`: the call's
   * held family (a task write, an inbox call, a session patch), which stays here while this box
   * holds changes of that family for the Mac.
   */
  async function toMac(
    req: Request, res: Response, next: NextFunction, method: string, held: HeldCall | null,
    // The same call asked again: when it came, and whether it is a read that was cut (it had its wait, askAgain).
    first?: { came: number; cut?: boolean },
  ): Promise<void> {
    const came = first?.came ?? deps.now()
    const onlyMac = onlyLeaderAnswers(req.originalUrl)
    let snap = await deps.primary()
    // A cut read asked again still ends inside the call's own time.
    const left = () => came + (first?.cut ? CALL_MS - FORWARD_READ_TIMEOUT_MS : MAC_BACK_MS) - deps.now()
    const lostAt = snap?.bridgeLostAt
    let waited = first ? deps.now() - came : 0
    if (onlyMac && !first?.cut && snap && !snap.bridge && typeof lostAt === 'number' && came - lostAt <= FRESH_DROP_MS && deps.bridgeBack && left() > 0) {
      if (await deps.bridgeBack(left())) snap = await deps.primary()
      waited = deps.now() - came
    }
    // The phone left while the call waited here: a press it made is not run behind its back.
    if (onlyMac && res.closed && !res.writableFinished) { status.callerGone++; return }
    const now = deps.now()
    let why = macAnswers(snap, now, suspectAt, unsupportedUntil, suspectAsked)
    // A suspect Mac is still asked what only it can answer: nothing here can (primary-answers.ts).
    // Such a call left unanswered makes no new mark, or a slow list read again and again would keep every other call here.
    const despite = onlyMac && why === 'primary-suspect'
    if (despite) why = macAnswers(snap, now, 0, unsupportedUntil)
    if (why) return answerHere(why, req, res, next)
    // Order: a call never reads past or overtakes what this box holds for the Mac (it drains first).
    const heldWhy = await heldHere(held)
    if (heldWhy) return answerHere(heldWhy, req, res, next)
    // Pictures uploaded to this box travel inline: the Mac cannot read this disk.
    if (!(await picturesGoInline(req, res))) return
    const body = bodyOf(req)
    if (body === 'unsupported') return answerHere('body-kind', req, res, next)
    // A stream has no size cap; the server.http frame keeps its own.
    const onStream = deps.stream ? await deps.stream.capable() : false
    if (!onStream && body && body.byteLength > MAX_FORWARD_REQUEST_BYTES) return answerHere('body-size', req, res, next)
    const isRead = method === 'GET' || method === 'HEAD'
    if (isRead && inflightReads >= MAX_INFLIGHT_READS) return answerHere('busy', req, res, next)

    // The wait above comes off a write's own time: the phone gives up on it after 30 s.
    const timeoutMs = isRead ? FORWARD_READ_TIMEOUT_MS : FORWARD_WRITE_TIMEOUT_MS - waited
    const unanswered: Unanswered = {
      mark: () => { if (!despite) { suspectAt = deps.now(); suspectAsked = now } },
      read: async () => {
        // It went out: the Mac ran it, as far as anyone knows, and counted it.
        markCountedOnMac(res)
        if (!first?.cut && !res.closed && await askAgain(req, came, now)) return toMac(req, res, next, method, held, { came, cut: true })
        return answerHere('unanswered', req, res, next)
      },
      // Nothing ran there: a server linked and not listening yet says 503 (target.ts), and is soon up.
      refused: async (status) => (status === 503 ? unanswered.notSent('refused') : answerHere('refused', req, res, next)),
      notSent: async (why = 'not-sent') => {
        // The Mac just came back, or just left: nothing ran there, so the call goes again till the wait is over.
        const at = onlyMac && !res.closed && deps.rest && left() > ASK_AGAIN_MS ? await deps.primary() : null
        const turned = Math.max(at?.bridgeSince ?? 0, at?.bridgeLostAt ?? 0)
        if (!deps.rest || !turned || came - turned > FRESH_DROP_MS) return answerHere(why, req, res, next)
        await deps.rest(ASK_AGAIN_MS)
        return toMac(req, res, next, method, held, { came, cut: first?.cut })
      },
    }
    if (onStream && deps.stream) return viaStream(req, res, next, method, body, isRead, timeoutMs, deps.stream.open, unanswered)
    return viaCall(req, res, next, method, body, isRead, timeoutMs, unanswered)
  }

  /** The call as one server.http frame over the bridge (the forward before bridge-stream-v1). */
  async function viaCall(
    req: Request, res: Response, next: NextFunction, method: string, body: Buffer | null, isRead: boolean, timeoutMs: number,
    unanswered: Unanswered,
  ): Promise<void> {
    const params: Record<string, unknown> = {
      method,
      url: req.originalUrl,
      headers: forwardRequestHeaders(req.headers),
      // The Mac gives up a little before this side does, so its answer arrives.
      timeoutMs: timeoutMs - 2_000,
      ...(body ? { data: body.toString('base64'), size: body.byteLength } : {}),
    }
    if (isRead) inflightReads++
    let outcome: CallOutcome
    try {
      outcome = await deps.call(params, timeoutMs)
    } finally {
      if (isRead) inflightReads--
    }

    if (outcome.ok) {
      const r = outcome.result as { status?: unknown; headers?: unknown; data?: unknown; tooLarge?: unknown }
      const code = typeof r.status === 'number' && r.status >= 100 && r.status < 600 ? r.status : 502
      if (r.tooLarge === true) {
        // The Mac ran the read (and counted it); its reply did not fit, so it is answered here.
        if (isRead) { markCountedOnMac(res); return answerHere('reply-size', req, res, next) }
        // The write was applied there; its reply did not fit. Say so rather than repeat it here.
        log.web.warn('v1 forward: a write was applied on the Mac and its reply was too large to carry', { method, path: req.path, status: code })
        status.forwarded++
        status.lastForwardAt = deps.now()
        res.status(code).setHeader('X-Walnut-Answered-By', 'primary')
        res.json({ ok: code < 400, note: 'Applied on the Mac; the reply was too large to carry back.' })
        return
      }
      status.forwarded++
      status.lastForwardAt = deps.now()
      res.status(code)
      passLeaderHeaders(req, res, r.headers && typeof r.headers === 'object' ? r.headers as Record<string, unknown> : {}, code)
      res.setHeader('X-Walnut-Answered-By', 'primary')
      if (method === 'HEAD' || code === 204 || code === 304) { res.end(); return }
      res.end(typeof r.data === 'string' ? Buffer.from(r.data, 'base64') : Buffer.alloc(0))
      return
    }

    const f = outcome.failure
    if (f.kind === 'needs_upgrade') {
      unsupportedUntil = deps.now() + UNSUPPORTED_REST_MS
      return answerHere('primary-too-old', req, res, next)
    }
    // Refused before the route ran (a call the Mac would not take): nothing happened there.
    if (f.kind === 'error' && f.code === 'forward_refused') return unanswered.refused(f.status)
    // Never reached the Mac: asked again while it comes back, else answered here, whatever the method.
    if (f.kind === 'bridge_offline' && f.notSent) return unanswered.notSent()
    // It went out and no answer came: the Mac is not asked again until it is heard.
    unanswered.mark()
    if (isRead) return unanswered.read()
    return writeUnanswered(req, res, next, method, f.kind, f.message)
  }

  /**
   * A write that went out and got no answer. An answer to an ask of the Mac's own is taken here all the
   * same, when this box holds the ask: one answer per ask is all the Mac takes (policy.ts macAskAnswerOf),
   * and the minute in which a Mac falls asleep is when he is told to try again and again. Any other is told so.
   */
  async function writeUnanswered(req: Request, res: Response, next: NextFunction, method: string, kind: string, message: string): Promise<void> {
    // It went out: the Mac ran it, as far as anyone knows, and counted it.
    markCountedOnMac(res)
    const ask = macAskAnswerOf(method, req.path)
    if (ask && !res.closed && await deps.holdsMacAsk?.(ask).catch(() => false)) return answerHere('unanswered', req, res, next)
    unansweredWrite(req, res, method, kind, message)
  }

  /**
   * A write that went out and got no answer: never applied here (the Mac may have run
   * it), and `sent: true` so the web client does not retry it (web/src/api/write-retry.ts):
   * a retry would be answered here now that the Mac is suspect, a second copy of a write
   * the Mac may hold already.
   */
  function unansweredWrite(req: Request, res: Response, method: string, kind: string, message: string): void {
    status.unanswered++
    log.web.warn('v1 forward: a write got no answer from the Mac', { method, path: req.originalUrl.split('?')[0], kind, message })
    res.status(504).json({
      error: {
        code: 'primary_timeout',
        sent: true,
        message: 'Your Mac did not answer in time. It may have applied this change: check before you try again.',
      },
    })
  }

  /** The same ladder as the server.http answer below, for a call carried on a stream. */
  async function viaStream(
    req: Request, res: Response, next: NextFunction, method: string, body: Buffer | null,
    isRead: boolean, timeoutMs: number, open: () => Promise<Duplex>, unanswered: Unanswered,
  ): Promise<void> {
    if (isRead) inflightReads++
    const began = deps.now()
    let o: Awaited<ReturnType<typeof forwardOnStream>>
    try {
      o = await forwardOnStream({ req, res, method, body, timeoutMs, open })
    } finally {
      if (isRead) inflightReads--
    }
    if (o.kind === 'answered') {
      status.forwarded++
      status.streamed++
      status.lastForwardAt = deps.now()
      // The Mac answers: a read of it left unanswered before this no longer marks it (primary-answers.ts).
      notePrimaryAnswered()
      return
    }
    if (o.kind === 'refused') return unanswered.refused(o.status)
    // The phone left first: nobody to answer, and nothing learned about the Mac.
    if (o.kind === 'caller-gone') {
      status.callerGone++
      return
    }
    if (o.kind === 'not-sent') {
      // Nothing reached the Mac, whatever the method. Refused at once (no primary
      // socket that takes streams): the server.http frame, as before, cap included.
      // A daemon or Mac that did not answer the open in time is not asked again
      // until it is heard (as below).
      if (!o.slow) {
        status.streamRefused++
        log.web.info('v1 forward: no stream to the Mac, the call goes as one frame', { method, path: req.path, message: o.message })
        if (body && body.byteLength > MAX_FORWARD_REQUEST_BYTES) return unanswered.notSent('body-size')
        // What the stream's open took is gone from the call's time.
        return viaCall(req, res, next, method, body, isRead, Math.max(3_000, timeoutMs - (deps.now() - began)), unanswered)
      }
      unanswered.mark()
      log.web.info('v1 forward: the Mac did not take a stream in time', { method, path: req.path, message: o.message })
      return answerHere('unanswered', req, res, next)
    }
    unanswered.mark()
    if (isRead) return unanswered.read()
    return writeUnanswered(req, res, next, method, 'stream', o.message)
  }

  return {
    middleware: (req: Request, res: Response, next: NextFunction): void => {
      middleware(req, res, next).catch(next)
    },
    /** The console's task-store writes on /api/tasks and /api/focus (consoleMiddleware above). */
    consoleMiddleware: (req: Request, res: Response, next: NextFunction): void => {
      consoleMiddleware(req, res, next).catch(next)
    },
    /** A console call about what the copy does not keep (consoleCopyMiddleware above); `here` when not forwarded. */
    consoleCopy: (req: Request, res: Response, here: () => void): void => {
      consoleCopyMiddleware(req, res, () => here()).catch(() => { if (!res.headersSent && !refuseWhenDiskFull(req, res)) here() })
    },
    /** Whether the disk guard leaves this write to the forward (takesWrite above; server.ts registers it). */
    takesWrite,
    /**
     * The Mac is away by the companion's own view: no bridge, silent, a forward
     * since its last beat went unanswered, or the companion leads a host. A
     * route with a copy answers from it at once rather than wait on the Mac.
     * Unknown (never heard, no leader) is not away: such a route asks as before.
     */
    primaryAway: async (): Promise<boolean> => {
      const why = macAnswers(await deps.primary(), deps.now(), suspectAt, unsupportedUntil, suspectAsked)
      return why !== null && AWAY.has(why)
    },
    /** The same view as an answer for server-role.ts: whether the Mac is there, and why not. */
    presence: async (): Promise<{ answers: boolean; why: string }> => {
      const why = macAnswers(await deps.primary(), deps.now(), suspectAt, unsupportedUntil, suspectAsked)
      return { answers: why === null || !AWAY.has(why), why: why ?? 'answers' }
    },
    status: (): ForwardStatus & { suspectAt: number | null; unsupportedUntil: number | null } => ({
      ...status,
      answeredHere: { ...status.answeredHere },
      suspectAt: suspectAt || null,
      unsupportedUntil: unsupportedUntil > deps.now() ? unsupportedUntil : null,
    }),
  }
}

// ── The cloud box's one instance ──

let instance: ReturnType<typeof createV1Forward> | null = null
let primaryBridge: import('../../core/link/bridge-link.js').BridgeLink | null = null

export function getV1Forward(): ReturnType<typeof createV1Forward> {
  if (instance) return instance
  instance = createV1Forward({
    now: () => Date.now(),
    enabled: () => process.env.WALNUT_COMPANION_FORWARD !== '0',
    ownCall: (req) => {
      const auth = req.headers.authorization
      return typeof auth === 'string' && auth.startsWith('Bearer ') && isSelfCallToken(auth.slice(7))
    },
    primary: async () => {
      const [{ bridgeHosts, lastBridgeLossAt }, { getBackupLeader }] = await Promise.all([
        import('../ws/bridge-registry.js'),
        import('../../core/leader/backup-leader.js'),
      ])
      const leader = await getBackupLeader()
      if (!leader) return null
      const s = leader.status()
      const bridge = bridgeHosts().find((b) => b.hostAlias === '__local__')
      return {
        bridge: !!bridge,
        bridgeSince: bridge?.since ?? null,
        bridgeLostAt: bridge ? null : lastBridgeLossAt('__local__'),
        heard: s.primaryHeard,
        lastSeenAt: s.primaryLastSeenAt,
        leading: s.leading.length,
        backupAllowed: s.backupAllowed,
        takeoverMs: s.takeoverMs,
      }
    },
    call: async (params, timeoutMs) => {
      const { callPrimaryControl } = await import('../routes/v1-control-relay.js')
      return callPrimaryControl('server.http', '__server__', params, timeoutMs)
    },
    heldFor: companionHeldFor,
    answersNow: async () => (await import('../../core/leader/mac-heard.js')).macAnswersNow(),
    bridgeBack: async (timeoutMs) => (await import('../ws/bridge-registry.js')).waitForBridge('__local__', timeoutMs),
    rest: (ms) => new Promise((done) => { setTimeout(done, ms) }),
    ownSession: async (id) => (await (await import('../../core/cloud-owned-session.js')).cloudOwnedSession(id)) !== null,
    servesLedAsk: async (id) => (await import('../../core/approvals/led-asks.js')).servesLedAsk(id),
    holdsMacAsk: async (id) => !!(await (await import('../../core/approvals/mac-asks-away.js')).macAskHere(id)),
    stream: {
      capable: async () => {
        if (process.env.WALNUT_COMPANION_STREAM === '0') return false
        const [{ bootPolicy }, { bridgeHasCapability }] = await Promise.all([
          import('../../core/boot-policy.js'), import('../ws/bridge-registry.js'),
        ])
        return bootPolicy('companion-stream-forward') && bridgeHasCapability('__local__', 'bridge-stream-v1')
      },
      // Through the primary's bridge Link (core/link/bridge-link.ts): to the primary only.
      open: async () => {
        if (!primaryBridge) {
          const [registry, { createBridgeLink }] = await Promise.all([import('../ws/bridge-registry.js'), import('../../core/link/bridge-link.js')])
          primaryBridge = createBridgeLink({ hostAlias: '__local__', walnutId: '', registry })
        }
        return primaryBridge.openStream('primary', 'web')
      },
    },
  })
  return instance
}

let presenceTimer: ReturnType<typeof setInterval> | null = null

/**
 * The companion's one view of the leader (core/server-role.ts) follows this
 * forward's view, from boot (server.ts) until stop. Started there, never as a
 * side effect of getV1Forward(): a route reading leaderAnswers() before any
 * forward exists would see the default (not heard).
 */
export function startLeaderPresenceTick(): void {
  if (presenceTimer) return
  const tick = () => {
    void getV1Forward().presence().then((p) => setLeaderPresence(p.answers, p.why)).catch(() => { /* the next tick */ })
  }
  tick()
  presenceTimer = setInterval(tick, PRESENCE_TICK_MS)
  presenceTimer.unref?.()
}

export function stopLeaderPresenceTick(): void {
  if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null }
}

/** Tests only. */
export function _resetV1ForwardForTesting(): void {
  instance = null
  primaryBridge?.close()
  primaryBridge = null
  stopLeaderPresenceTick()
}
