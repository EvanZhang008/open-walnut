/**
 * The cloud companion's reads and row actions of a session its host runs and judges, while the Mac
 * is away and the host is linked (companion-host-ops.ts hostRoute), each one answered in the
 * Mac's own shape through the host's own routes (call frames on the listener link, listener-wire.ts
 * LISTENER_CALLS, checked there by the host's route table: its own session, the row its own):
 *
 *   queue      the rows the host keeps parked (lifecycle `readParkedRows`), shown as the Mac's
 *              answer shows a host's rows (host-queue-rows.ts presentQueueRows, `onHost`)
 *   controls   a Claude session's mode select at the mode on the host's row, and its change
 *              (lifecycle `changeSessionModeOf`, the caller's ceiling applied by the route first).
 *              An ACP session's own controls are refused (409, read and change): no call on the
 *              list changes them
 *   withdraw   lifecycle `discardQueuedRow`, a person's row only on the person's word, with who
 *              asked for the ledger's step there
 *   send now   lifecycle `sendQueuedRowNow`, as the Mac's Send now of a host's row (send-now.ts)
 *   edit       refused as the Mac refuses one: the Mac edits only its own queue, never a host's row
 *   transcript the newest page and every older one as the host builds them (lifecycle
 *              `readTranscriptPage`: the Mac's own builder on the host's own row), whoever answers
 *              the Mac's reads at that moment; the stream file's tail is read only for a session
 *              whose pages the host does not build
 *
 * 2026-12-08: with the Mac away the queue and the controls answered 503, and a sent message read
 * Queued; then the rows showed with actions that all failed. A host older than a call answers
 * `not_callable`: each function then returns null and the route answers as it did before.
 */
import { callOperatedHost as call, hostError, NEEDS_UPDATE, hostRoute, type HostAnswer, type OperatedSession } from './companion-host-ops.js'
import { callArgsOut } from './host-calls.js'
import { listenerLinkOf } from './companion-listener.js'
import type { RowCaller } from '../sessions/person-row-guard.js'

const olderHost = (a: HostAnswer): boolean => (a.body.error as { code?: unknown } | undefined)?.code === NEEDS_UPDATE

/** How long a row action may wait for the host (host-queue-rows.ts HOST_ACT_MS on the Mac's side). */
const ROW_ACTION_MS = 15_000

/**
 * GET /sessions/:id/queue from the host's word. A line the host took is in its own queue and goes
 * to its CLI there, so the Mac's answer does not list it either. Null: a host older than the call.
 */
export async function queueViaHost(t: OperatedSession, timeoutMs?: number): Promise<{ ok: true; messages: Array<Record<string, unknown>> } | { ok: false; answer: HostAnswer } | null> {
  const sid = t.row.claudeSessionId
  const rows = await import('../sessions/host-queue-rows.js')
  const r = await call(t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'readParkedRows', args: [] }, timeoutMs ?? rows.HOST_ROWS_MS)
  if (!r.ok) return olderHost(r.answer) ? null : r
  const { NO_LINE_WORDS } = await import('../sessions/queue-row-view.js')
  // A parked row was never written to a CLI: every line state reads waiting.
  return { ok: true, messages: await rows.presentQueueRows(rows.parkedRowsOf(r.body.value, sid).map((row) => ({ ...row, sessionId: sid, onHost: true as const })), sid, NO_LINE_WORDS) }
}

/** How long the session's host may take to build a transcript page; past it the stream file's tail answers. */
export const HOST_TRANSCRIPT_MS = 8_000
let hostTranscriptMs = HOST_TRANSCRIPT_MS
/** The wait for a host's page now (tests set a shorter one). */
export function hostTranscriptWaitMs(): number { return hostTranscriptMs }
/** Tests: a shorter wait for the host's page (null: the default). */
export function _setHostTranscriptMsForTesting(ms: number | null): void { hostTranscriptMs = ms ?? HOST_TRANSCRIPT_MS }

/**
 * How long a host that gave no page, for a reason about the host, is not asked for one again: its
 * sessions' reads go straight to the stream file's tail meanwhile. 2026-12-11 review: the null was
 * reused only until the session's content moved, and a busy session moves on every line, so each
 * poll of a session on a host that did not answer waited the whole HOST_TRANSCRIPT_MS before its
 * tail, and a host older than the call was sent a frame on every poll. Now such a host costs one
 * wait, then is asked once per window. A host that linked anew since (it restarted, so it may have
 * updated) is asked at once.
 */
export const HOST_NO_PAGE_MS = 45_000
/** Host alias -> until when it is not asked for a page, the link it was on when it gave none, and why it gave none. */
const noPageUntil = new Map<string, { until: number; link: object | null; why: HostWideNoPage }>()

/** Why `alias` gave no page lately on the link it is on now, for a reason about the host (HOST_NO_PAGE_MS); null: it is asked. */
export function hostNoPageWhy(alias: string, now = Date.now()): HostWideNoPage | null {
  const kept = noPageUntil.get(alias)
  if (!kept) return null
  if (kept.until > now && kept.link === listenerLinkOf(alias)) return kept.why
  noPageUntil.delete(alias)
  return null
}

/** Is `alias` a host that gave no page lately on the link it is on now, for a reason about the host (HOST_NO_PAGE_MS)? */
export function hostGivesNoPage(alias: string, now = Date.now()): boolean {
  return hostNoPageWhy(alias, now) !== null
}

/** Tests: forget which hosts gave no page. */
export function _resetHostNoPageForTesting(): void {
  noPageUntil.clear()
  noPageSaidAt.clear()
}

/**
 * Why a host gave no page, when the reason is about the host and not this one session:
 *   no answer    it did not answer in time, or its link dropped under the call (`maybeTaken`)
 *   older        its Walnut does not take the call yet (`not_callable`)
 *   sessions off its session side is not up
 * Null for every reason about the session (not this host's own, a refusal of this page, a build
 * that threw, an empty page) and for a link that is not there (nothing was sent, and nothing is
 * asked of it while it stays down): those cost no wait, and the read cache keeps them a few seconds.
 */
export type HostWideNoPage = 'no answer' | 'older' | 'sessions off'
function hostWideNoPage(answer: HostAnswer): HostWideNoPage | null {
  if (answer.maybeTaken) return 'no answer'
  const code = (answer.body.error as { code?: unknown } | undefined)?.code
  return code === NEEDS_UPDATE ? 'older' : code === 'host_sessions_off' ? 'sessions off' : null
}

/** When each session's missing page was last logged. */
const noPageSaidAt = new Map<string, number>()
const NO_PAGE_SAY_MS = 60_000

/**
 * The page a phone asks for (web/routes/session-transcript-relay.ts TranscriptPageParams): the
 * newest, or with `before` an older one. `settles`: this newest page is asked for an older page
 * the host built empty (web/routes/session-host-page.ts), so it is part of that page's ask.
 */
export interface HostTranscriptPage { rich: boolean; ids?: boolean; since?: string; visible?: number; before?: string; beforeId?: string; settles?: true }

/** Is `page` asked by a person's click (an older page, or the newest page that settles an empty one) and not by a poll? */
const askedByAClick = (page: { before?: string; settles?: true }): boolean => page.before !== undefined || page.settles === true

/**
 * What a host answered for a page: the page, or why there is none.
 *   `tail`    the host does not build this session's pages: it is older than the call, its session
 *             side is off, or it refused the session (not its own); and a newest page it built
 *             empty (the builder's answer for a transcript it cannot read). The session's newest
 *             page comes from the stream file's tail, so its older pages do too (an older page
 *             such a host built empty is settled by its newest page: web/routes/session-host-page.ts)
 *   `missed`  a host that builds pages gave none this time: no answer in time, its link dropped
 *             under the call, a build that threw, or an answer that is not the page asked
 */
export type HostPageAnswer = Record<string, unknown> | 'tail' | 'missed'

/** A host that gave no page for `why`: does it build no pages at all (so the tail is its sessions' one source)? */
const hostBuildsNoPages = (why: HostWideNoPage | null): boolean => why === 'older' || why === 'sessions off'

/**
 * The answer for `page` of a session on `alias` that needs no ask, from what the host gave lately
 * (hostNoPageWhy); null: the host is asked. The one rule of everything that reads that record
 * (transcriptViaHost, and the route before it takes a permit for the ask):
 *   a host that builds no pages (`older`, `sessions off`)   `tail`, for every page
 *   a host that gave `no answer`                            `missed` for a newest page: a phone
 *                                                           polls it, and the tail answers each
 *                                                           poll at once. An older page is asked
 * An older page is a person's click, once, and the person waits for it: it is asked on what its
 * request has left, whatever a poll met a moment ago (2026-12-12 review: inside the 45 s every
 * older page of the host's sessions answered a 503 that said "retry", and no retry could work).
 * The newest page that settles an empty older page is part of that click (askedByAClick).
 */
export function hostPageUnasked(alias: string, page: { before?: string; settles?: true }, now = Date.now()): 'tail' | 'missed' | null {
  const why = hostNoPageWhy(alias, now)
  if (!why) return null
  if (hostBuildsNoPages(why)) return 'tail'
  return askedByAClick(page) ? null : 'missed'
}

/**
 * A transcript page of the session as its host builds it: the rows the Mac's own answer has, in
 * its order and with its `truncated`, since the host reads the CLI's own transcript with the Mac's
 * builder, cut to the relay's 512 KB there. Two things differ from the Mac's answer: no row
 * carries a `thread` (the host keeps no Threads), and a send's `sentTo` is named from the host's
 * copy of the tasks (sessions/host-lifecycle.ts readTranscriptPage). 2026-12-11: the companion
 * read the last 512 KB of the stream file instead, which in a busy turn was two minutes of token
 * deltas: 12 rows marked whole, where the Mac's page had 152.
 *
 * An older page (`before`) is asked the same way (2026-12-12 review: it was read from the stream
 * file's tail, whose rows and times are another builder's, so the two pages could miss or repeat a
 * row where they meet). Its answer is the Mac's for the same cursor: an empty one says nothing is
 * older, where the host reads the session's transcript at all (the caller settles that:
 * web/routes/session-host-page.ts). One whose rows are newer than the cursor is not the page asked
 * (a host that does not read `before` yet answers its newest page): `missed`, never rows a phone
 * would file as older.
 *
 * No page: HostPageAnswer says which kind. A host that gave none for a reason of its own
 * (hostWideNoPage) is not asked again for HOST_NO_PAGE_MS, but for an older page of a host that
 * only did not answer (hostPageUnasked): the answer comes at once, and no frame goes out. A page
 * a click asked that gets no answer is a miss of that page alone and records nothing about the
 * host (2026-12-12 review: one slow older page sent every session of its host to the tail for 45 s).
 */
export async function transcriptViaHost(t: OperatedSession, page: HostTranscriptPage, timeoutMs = hostTranscriptMs): Promise<HostPageAnswer> {
  const unasked = hostPageUnasked(t.alias, page)
  if (unasked) return unasked
  const sid = t.row.claudeSessionId
  const link = listenerLinkOf(t.alias)
  const asked = {
    rich: page.rich, ...(page.ids ? { ids: true } : {}), ...(page.since ? { since: page.since } : {}), ...(page.visible ? { visible: page.visible } : {}),
    ...(page.before ? { before: page.before, ...(page.beforeId ? { beforeId: page.beforeId } : {}) } : {}),
  }
  const r = await call(t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'readTranscriptPage', args: [asked] }, timeoutMs)
  if (!r.ok) {
    const hostWide = hostWideNoPage(r.answer)
    // No answer to a page a click asked: that page's miss, said below like any reason about the one session.
    if (hostWide && !(hostWide === 'no answer' && askedByAClick(page))) {
      noPageUntil.set(t.alias, { until: Date.now() + HOST_NO_PAGE_MS, link, why: hostWide })
      // Said once per window (every read of the host's sessions skips it until then); an older host is not news.
      if (hostWide !== 'older') {
        const { log } = await import('../../logging/index.js')
        log.web.info('transcript: the host gave no page, its sessions are read from their stream files\' tails for now', { host: t.alias, why: hostWide, sessionId: sid, askedAgainInMs: HOST_NO_PAGE_MS })
      }
      return hostBuildsNoPages(hostWide) ? 'tail' : 'missed'
    }
    if (Date.now() - (noPageSaidAt.get(sid) ?? 0) >= NO_PAGE_SAY_MS) {
      // Said once a minute for a session: a phone polls, and a host that gives no page gives none again.
      noPageSaidAt.delete(sid)
      noPageSaidAt.set(sid, Date.now())
      if (noPageSaidAt.size > 500) noPageSaidAt.delete(noPageSaidAt.keys().next().value!)
      const { log } = await import('../../logging/index.js')
      log.web.info('transcript: the session\'s host gave no page', { sessionId: sid, host: t.alias, older: page.before !== undefined, status: r.answer.status, why: (r.answer.body.error as { message?: unknown } | undefined)?.message })
    }
    // A refusal (4xx: not the host's own session) is the host's word that it builds no page of it; anything else failed this time.
    return r.answer.status >= 400 && r.answer.status < 500 ? 'tail' : 'missed'
  }
  const built = r.body.value as { messages?: unknown } | null
  if (!built || typeof built !== 'object' || !Array.isArray(built.messages)) return 'missed'
  if (page.before === undefined) return built.messages.length > 0 ? built as Record<string, unknown> : 'tail'
  // Strictly older than the cursor; with `beforeId` the rows stamped the cursor's own time that come before that row are in it too.
  const before = page.before
  const older = (at: unknown): boolean => typeof at === 'string' && (at < before || (page.beforeId !== undefined && at === before))
  return (built.messages as Array<{ timestamp?: unknown }>).every((m) => older(m.timestamp)) ? built as Record<string, unknown> : 'missed'
}

const acpControlsRefusal = (engine: string): HostAnswer => hostError(409, 'conflict', `${engine} controls change only while the Mac answers`)

/**
 * Can the host's word answer this session's controls? Not an ACP session's: only the Mac reads
 * them, so while the Mac is heard its controls are asked of it, however slow (the refusal below
 * says the Mac does not answer, which is true only while it is away).
 */
export async function hostAnswersControls(t: OperatedSession): Promise<boolean> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  return engineCaps(t.row.engine).modeControl !== 'config-options'
}

/** GET /sessions/:id/controls from the host's word, as the Mac answers it (session-extras.ts getSessionControls). */
export async function controlsViaHost(t: OperatedSession): Promise<HostAnswer> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(t.row.engine)
  // An ACP session's controls change only through the Mac (no call on the listener list sets
  // them): the read says so, as the Mac answers an ACP session it cannot reach, so the phone says
  // it cannot read the mode and offers a Retry (an empty list left its pill quiet with no reason).
  if (caps.modeControl === 'config-options') return acpControlsRefusal(caps.displayName)
  const { claudeModeControls } = await import('../sessions/session-extras.js')
  return { status: 200, body: { engine: caps.id, controls: claudeModeControls(t.row.mode || t.live?.mode || 'default') } }
}

/**
 * POST /sessions/:id/controls { id, value } on the host: a Claude session's mode only (the Mac's
 * own rule, session-extras.ts applySessionControl); the route applied the caller's ceiling first.
 */
export async function applyControlViaHost(t: OperatedSession, id: unknown, value: unknown): Promise<HostAnswer> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(t.row.engine)
  if (caps.modeControl === 'config-options') return acpControlsRefusal(caps.displayName)
  const { CLAUDE_SESSION_MODES } = await import('../sessions/session-lifecycle.js')
  if (id !== 'mode' || typeof value !== 'string' || !(CLAUDE_SESSION_MODES as readonly string[]).includes(value)) return hostError(400, 'bad_request', 'Claude sessions only support the mode control')
  const { modeViaHost } = await import('./companion-host-ops.js')
  const applied = await modeViaHost(t, value)
  if (!applied.ok) return applied.answer
  const { claudeModeControls } = await import('../sessions/session-extras.js')
  return { status: 200, body: { engine: caps.id, controls: claudeModeControls(applied.mode as import('../types.js').SessionMode) } }
}

/**
 * A row action of `sid` on the companion: the operated session, or null when it is not one the
 * companion operates through a linked host now (hostRoute: the Mac answers, or the host's link is down): the
 * route goes on as before (its relay to the Mac, or its 501), since no direct path is taken there.
 */
async function operated(sid: string): Promise<{ t: OperatedSession } | null> {
  const route = await hostRoute(sid)
  return route.kind === 'operated' ? { t: route.t } : null
}

/**
 * DELETE /sessions/:id/queue/:messageId: the host removes its row. A person's row stays when anyone
 * else asks (person-row-guard.ts keptFor, judged on the row as the host lists it), as on the Mac
 * (host-queue-rows.ts discardQueued). Null: not operated here, or a host older than the call.
 */
export async function discardViaHost(sid: string, messageId: string, caller: RowCaller): Promise<HostAnswer | null> {
  const o = await operated(sid)
  if (!o) return null
  const { callerIsPerson, keptFor, removalExit, PERSON_WORDS_KEPT } = await import('../sessions/person-row-guard.js')
  const notDeletable = hostError(409, 'conflict', 'Message not deletable (already processing or not found)')
  if (!callerIsPerson(caller)) {
    const listed = await queueViaHost(o.t)
    if (!listed) return null
    if (!listed.ok) return listed.answer
    const row = listed.messages.find((m) => m.id === messageId)
    if (!row) return notDeletable
    const kept = keptFor(row as { sentBy?: string }, caller, 'remove')
    if (kept) return hostError(409, PERSON_WORDS_KEPT, kept)
  }
  // Who asked and from where ride along, so the host's step in the ledger says so, as the Mac's own
  // Discard records it (host-queue-rows.ts discardQueued); an older host takes the row id alone.
  const r = await call(o.t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'discardQueuedRow', ...callArgsOut([messageId, removalExit(caller)]) }, ROW_ACTION_MS)
  if (!r.ok) return olderHost(r.answer) ? null : r.answer
  if (r.body.value !== true) return notDeletable
  ;(await import('../sessions/host-queue-rows.js')).forgetRow(sid, messageId)
  return { status: 200, body: { ok: true } }
}

/** PATCH /sessions/:id/queue/:messageId: the Mac edits only its own queue, so a host's row is refused as there. Null: not operated here. */
export async function editViaHost(sid: string): Promise<HostAnswer | null> {
  const o = await operated(sid)
  if (!o) return null
  return hostError(409, 'conflict', 'Message not editable (already processing or not found)')
}

/**
 * POST /messages/:id/send-now of a row a host keeps for `sid` (the body named it, or the queue read
 * listed it): the host sends its own row, `unpark` a person's Retry, as the Mac's Send now of a
 * host's row does (send-now.ts; `interrupt` is not carried there either). Null: not operated here,
 * or a host older than the call (the route answers as before).
 */
export async function sendNowViaHost(sid: string, messageId: string, source: string, unpark: boolean): Promise<HostAnswer | null> {
  const o = await operated(sid)
  if (!o) return null
  const r = await call(o.t, '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'sendQueuedRowNow', ...callArgsOut([messageId, source, unpark]) }, ROW_ACTION_MS)
  if (!r.ok) return olderHost(r.answer) ? null : r.answer
  const v = (r.body.value && typeof r.body.value === 'object' ? r.body.value : {}) as { sent?: unknown; why?: unknown; reason?: unknown }
  if (v.sent === true) {
    ;(await import('../sessions/host-queue-rows.js')).forgetRow(sid, messageId)
    return { status: 200, body: { sent: true, messageId, sessionId: sid } }
  }
  const reason = typeof v.reason === 'string' ? v.reason : undefined
  if (v.why === 'parked') return { status: 409, body: { error: { code: 'parked', message: `That message was set aside${reason ? ` (${reason})` : ''}, so it is not sent again from here: the user's Retry on it decides.` }, parkedReason: reason } }
  return hostError(409, 'not_queued', 'That message is no longer queued: it went in, or was deleted. Nothing was sent again.')
}
