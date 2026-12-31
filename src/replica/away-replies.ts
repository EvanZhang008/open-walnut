/**
 * An answer to a reply request (task_send in_reply_to: one id, or up to 20 that one answer
 * covers) from this host's own `walnut` calls, as the host daemon's own away answer gives it
 * (offline-host-core.ts opReply / opReplies), and while the Mac answers as its handleLocal does
 * (localReply). The request comes from this host's journal (a row the daemon opened, read with
 * `follower.pending`), this server's copy of the Mac's requests, or what a session here opened at the
 * Mac that no list has named yet (`opened` of `follower.pending`, opened-requests-core.ts); the asker
 * must run here. The words are the server's (structured-reply.ts composeReplyText) in the reply envelope;
 * the daemon writes them into the asker's session and settles the request (`follower.peer`
 * kind `reply`: its own row turns `replied`, a copy's gets a `settle` record, the score rides).
 * Away, an asker stopped on this host (the request names no other) is started with the answer
 * (`follower.peer {resume: true}`, follower-peer-resume-v1), by the rules and limits of a send
 * (away-sends.ts); what the daemon does not start is held for the Mac, never relayed: the companion
 * has no session of it to reach either.
 * Away, an asker running on another host gets the answer through the cloud companion that leads,
 * as the daemon's own away answer carries one (`follower.peer {relay: true}`, follower-peer-relay-v1:
 * the daemon relays it under this call's message id and settles the request here under its op id);
 * what it cannot carry (nobody leads, no host named for the asker, an older daemon), and a request
 * this host does not hold, is held for the Mac, as the daemon holds it; online, it is left to the Mac.
 * Away, a request the Mac settled WITHOUT an answer (a turn end's notice, overdue) still takes one, as
 * it does on the Mac (session-request-status.ts answersLate): the settle turns it replied there. One
 * already answered, or withdrawn, is the Mac's. Each answer not delivered here is logged with a code
 * (not-delivered-why.ts).
 */

import { createHash } from 'node:crypto'
import type { ReplicaWrite } from './dispatch.js'
import { needsLeaderAnswer, refusalAnswer, type PortAnswer } from './write-port.js'
import { composeReplyText, readStructuredReply, scoreProblem } from '../core/peers/structured-reply.js'
import { createEnvelopeKit } from '../core/peers/envelope-kit.js'
import { escapeSenderWords } from '../providers/offline-host-core.js'
import { attachJudgeFirst } from '../core/session-channel/host-judged-lines.js'
import { notStarted, notTakenWords, RESUME_TIMEOUT_MS, startsStopped } from './away-resume.js'
import type { NotDeliveredWhy } from './not-delivered-why.js'
import type { AwaySendsDeps, HostSession } from './away-sends.js'
import { answersLate } from '../core/session-request-status.js'

export const kit = createEnvelopeKit()

/** The daemon capability an answer to an asker on another host rides on (offline-host-core.ts followerRelayReply). */
export const PEER_RELAY_CAP = 'follower-peer-relay-v1'
/**
 * Each try of a relayed answer waits this long: the daemon's relay waits for the companion, which
 * waits for the asker's host (backup-gateway.ts DELIVER_TIMEOUT_MS). A try whose answer is late is
 * asked again under the same op id and waits for the first (handleFollowerPeer).
 */
const RELAY_TIMEOUT_MS = 18_000

/** Refused before anything ran: the daemon relays it to the Mac (online), or answers it itself. */
export const serverDelivers = (message: string): PortAnswer => needsLeaderAnswer('server_delivers', message)

const RQ_RE = /^rq-[a-f0-9]{6,}$/
const PENDING_TIMEOUT_MS = 3_000

interface FoundRequest { id: string; fromSessionId: string; toSessionId?: string; toTaskId?: string; preview: string; carries?: unknown; fromHost?: unknown }

export interface ReplyContext {
  deps: AwaySendsDeps
  w: ReplicaWrite
  sid: string
  me: { title: string; taskId?: string }
  view: { host: string; sessions: HostSession[] }
  online: boolean
  mid: string
  b: Record<string, unknown>
  timeoutMs: number
  admitComplete(taskId: string | undefined, b: Record<string, unknown>, text: string, mode: 'send' | 'reply'): Promise<{ text: string } | { error: PortAnswer }>
  peerAnswer(r: Awaited<ReturnType<ReplicaWrite['call']>>): { ok: true; reply: Record<string, unknown> } | { ok: false; answer: PortAnswer }
  /** Held for the Mac, as the daemon holds a call nothing here can answer (away only). */
  hold(why: NotDeliveredWhy): Promise<PortAnswer>
}

/**
 * Not this host's to answer: held for the Mac away (only while nothing of the call went yet: a
 * later asker's answer is told as not settled, never held, or the replay would answer the first
 * again), the Mac's online.
 */
const notHere = (ctx: ReplyContext, why: string, mayHold: boolean, code: NotDeliveredWhy) => {
  if (!ctx.online && mayHold) return ctx.hold(code)
  if (!ctx.online) ctx.deps.log('info', 'replica: an answer to a later asker was not delivered here', { sessionId: ctx.sid, why: code, opId: ctx.w.opId })
  return Promise.resolve(serverDelivers(`${why}; your Mac routes the answer.`))
}

/** What `opened` of `follower.pending` holds of a request (opened-requests-core.ts OpenedRequest). */
interface OpenedHere extends FoundRequest { openedAt: number }
type Lookup = { row: FoundRequest; own: boolean } | { none: NotDeliveredWhy }
/** A request looked up by id, and what this host's journal says of an answer it gave it already. */
interface Requests {
  find(id: string): Promise<Lookup>
  /** Answered from this host while the Mac is away (once `find` was asked). `mid`: by this very message, asked again. */
  given(id: string): { mids: ReadonlySet<string> } | undefined
}

/**
 * The request `id` as this host holds it: its journal's own row first (the latest record of it), else
 * the copy's, else, away, one a session here opened at the Mac that the copy is too old to name.
 */
function requestLookup(ctx: ReplyContext): Requests {
  let own: Map<string, FoundRequest> | null = null
  const opened = new Map<string, OpenedHere>()
  const answers = new Map<string, { mids: Set<string> }>()
  // A `settle` or a replied `row` says it was answered; the `delivery`, or `relayed`, under which message id.
  // One held for the Mac reaches the asker at its replay: answered too.
  const noteAnswer = (x: Record<string, unknown>) => {
    if (x.kind === 'op' && x.held === true && x.args && typeof x.args === 'object') {
      for (const [k, v] of Object.entries(x.args)) {
        if (k.replace(/[_-]/g, '').toLowerCase() !== 'inreplyto') continue
        for (const held of Array.isArray(v) ? v : [v]) if (typeof held === 'string' && !answers.has(held)) answers.set(held, { mids: new Set() })
      }
      return
    }
    const row = x.row as { id?: unknown; status?: unknown } | undefined
    const id = x.kind === 'row' ? (row?.status === 'replied' ? row.id : undefined) : x.kind === 'settle' || (x.kind === 'delivery' && x.reply === true) ? x.requestId : undefined
    if (typeof id !== 'string') return
    const mid = x.kind === 'delivery' ? x.messageId : (x.relayed as { messageId?: unknown } | undefined)?.messageId
    const known = answers.get(id) ?? { mids: new Set<string>() }
    if (typeof mid === 'string') known.mids.add(mid)
    answers.set(id, known)
  }
  const find = async (id: string): Promise<Lookup> => {
    if (!own) {
      own = new Map()
      try {
        const r = await ctx.deps.request('follower.pending', { sinceSeq: 0 }, PENDING_TIMEOUT_MS)
        const records = (Array.isArray(r.records) ? r.records as Array<Record<string, unknown>> : []).filter(Boolean).sort((a, b) => Number(a.seq) - Number(b.seq))
        if (!ctx.online) records.forEach(noteAnswer)
        for (const x of records) {
          if (x.kind !== 'row') continue
          const row = x.row as FoundRequest | undefined
          if (row && typeof row.id === 'string') own.set(row.id, row)
        }
        // Online the Mac's own list is the one to ask. A daemon that knows none names none.
        for (const o of (!ctx.online && Array.isArray(r.opened) ? r.opened : []) as Array<Partial<OpenedHere> | null>) {
          if (o && typeof o.id === 'string' && typeof o.fromSessionId === 'string' && typeof o.openedAt === 'number') opened.set(o.id, { ...o, preview: typeof o.preview === 'string' ? o.preview : '' } as OpenedHere)
        }
      } catch (err) {
        ctx.deps.log('warn', 'replica: this host\'s request rows could not be read for an answer', { error: err instanceof Error ? err.message : String(err) })
      }
    }
    const mine = own.get(id)
    if (mine) return { row: mine, own: true }
    const copy = await ctx.deps.requestCopy(id)
    // Pending in the Mac's copy, or, away, settled there without an answer: this one settles it. An
    // answered or withdrawn one is the Mac's, whatever this host remembers of its opening.
    if (copy && typeof copy.fromSessionId === 'string') {
      const takes = copy.status === 'pending' || (!ctx.online && copy.status !== 'withdrawn' && answersLate(String(copy.status)))
      return takes ? { row: copy as unknown as FoundRequest, own: false } : { none: 'request_settled' }
    }
    // A copy made after it was opened that does not name it: the Mac has it no more.
    const mem = opened.get(id)
    if (mem && (ctx.deps.requestsAsOf?.() ?? 0) <= mem.openedAt) return { row: mem, own: false }
    return { none: 'request_not_held' }
  }
  return { find, given: (id) => answers.get(id) }
}

const isLive = (s: HostSession | undefined) => !!s && (s.state === 'working' || s.state === 'idle')

/** One answer written into its asker's session; `rest`: the same asker's other ids it settles. */
async function replyOne(ctx: ReplyContext, { find }: Requests, id: string, words: string, mid: string, part: number | undefined, rest: string[]): Promise<PortAnswer> {
  const { b, me, sid, online, deps } = ctx
  const mayHold = !part
  const hit = await find(id)
  if ('none' in hit) return notHere(ctx, `Request ${id} is not held by this host`, mayHold, hit.none)
  const row = hit.row
  if (!(row.toSessionId === sid || (!!row.toTaskId && row.toTaskId === me.taskId))) {
    return online ? serverDelivers('that request was not addressed to this session') : refusalAnswer('bad_request', `request ${id} was not addressed to this session`)
  }
  // Its answer may go to the asker of the request it carries (sessions/reply-handoff.ts): the Mac's to route.
  if (online && !hit.own && (row.carries === true || (Array.isArray(row.carries) && row.carries.length > 0))) return serverDelivers('that request carries another')
  const asker = row.fromSessionId
  const askerHere = ctx.view.sessions.find((s) => s.sid === asker)
  if (online && asker === sid) return serverDelivers('the asker is the calling session')
  const askerTask = askerHere?.taskId ?? (await deps.session(asker))?.taskId
  if (online && askerTask && (await deps.task(askerTask))?.phase === 'COMPLETE') return serverDelivers('Your Mac decides an answer to a complete task.')
  const admitted = await ctx.admitComplete(askerTask, b, words, 'reply')
  if ('error' in admitted) return admitted.error
  const text = kit.buildReplyDeliveryText({ id, preview: row.preview }, {
    title: me.title, shortId: sid.slice(0, 8), host: ctx.view.host, sessionId: sid, ...(me.taskId ? { taskId: me.taskId } : {}),
  }, escapeSenderWords(admitted.text), { title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : undefined })
  const given = { id, asker, askerTask, title: askerHere?.title ?? null, text, mid, part, rest }
  if (!isLive(askerHere)) {
    const why = `The asking session (${asker.slice(0, 8)}) is not running on this host`
    // Stopped here: listed on this host, not running, and the request names no other host for it.
    const stopped = !!askerHere && !hit.row.fromHost && startsStopped(deps, online, b)
    if (stopped) {
      const r = await answerAsker(ctx, { ...given, start: true })
      return 'notTaken' in r ? notHere(ctx, why, mayHold, 'asker_not_running') : r
    }
    const relayed = !online && deps.capabilities()?.includes(PEER_RELAY_CAP) === true
      ? await relayToAsker(ctx, { id, asker, askerTask, text, mid, part, rest })
      : null
    return relayed ?? notHere(ctx, why, mayHold, askerHere ? 'asker_not_running' : 'asker_elsewhere')
  }
  const r = await answerAsker(ctx, given)
  return 'notTaken' in r ? notHere(ctx, notTakenWords(`the asking session (${asker.slice(0, 8)})`, r.notTaken), mayHold, 'asker_not_taking') : r
}

/**
 * The answer written into its asker's session on this host, live or (`start`) stopped and started with
 * it. `notTaken`: nothing was written into it (it was not started, a turn runs that takes no words), and why.
 */
async function answerAsker(ctx: ReplyContext, a: { id: string; asker: string; askerTask?: string; title: string | null; text: string; mid: string; part: number | undefined; rest: string[]; start?: boolean }): Promise<PortAnswer | { notTaken: Parameters<typeof notTakenWords>[1] }> {
  const { b, me, sid, online, deps } = ctx
  const { id, asker, askerTask, title, text, mid, part, rest } = a
  // A person stopped it (person-stop.ts): the leader's queue holds the answer for their next words there.
  if ((await deps.session(asker))?.personStopped) return { notTaken: 'user_stopped' }
  // A session this host judges: its runner watches the CLI before the line goes in (host-judged-lines.ts).
  await attachJudgeFirst(asker, 'away-replies')
  const raw = await ctx.w.call('follower.peer', {
    kind: 'reply', online, ...(a.start ? { resume: true } : {}), ...(part === undefined ? {} : { part }), fromSessionId: sid, toSessionId: asker, requestId: id, text, messageId: mid,
    ...(me.taskId ? { replierTaskId: me.taskId } : {}), ...(b.score !== undefined ? { score: b.score } : {}), ...(rest.length ? { alsoSettle: rest } : {}),
  }, { timeoutMs: a.start ? RESUME_TIMEOUT_MS : ctx.timeoutMs })
  if (notStarted(raw)) return { notTaken: raw }
  const r = ctx.peerAnswer(raw)
  if (!r.ok) return r.answer
  // Held once already (this call asked again after its hold): the hold's own answer.
  if (r.reply.held === true) return { answered: false, status: 202, body: { ...r.reply, delivery: 'queued', targetSessionId: null } }
  const resumed = r.reply.resumed === true
  if (resumed) await attachJudgeFirst(asker, 'away-replies.resume')
  deps.continued?.(asker)
  deps.log('info', 'replica: an answer to a request was delivered on this host', { requestId: id, from: sid, to: asker, online, resumed, opId: ctx.w.opId })
  const messageId = typeof r.reply.messageId === 'string' ? r.reply.messageId : mid
  return {
    answered: false, status: 202, body: {
      delivery: 'queued', via: 'host', host: ctx.view.host, ...(online ? {} : { offline: true }),
      targetSessionId: asker, targetTitle: title, ...(askerTask ? { targetTaskId: askerTask } : {}),
      target: { handle: kit.sessionHandle(title, asker), sessionId: asker, ...(askerTask ? { taskId: askerTask } : {}) },
      repliedTo: id, messageId, ...(resumed ? { resumed: true } : {}), ...(r.reply.duplicate === true ? { duplicate: true } : {}),
    },
  }
}

/**
 * The answer to an asker on another host, carried by the daemon through the cloud companion that
 * leads (`follower.peer {kind: 'reply', relay: true}`). Null: the daemon could not carry it
 * (`needs_leader {why: 'not_relayed'}`: nobody leads, no host is named for the asker, the request was
 * answered here once), and the call goes on as before (held for the Mac). Any other refusal is the
 * answer: a `hub_timeout` says it may be there already, never held, never sent again.
 */
async function relayToAsker(ctx: ReplyContext, a: { id: string; asker: string; askerTask?: string; text: string; mid: string; part: number | undefined; rest: string[] }): Promise<PortAnswer | null> {
  const { b, me, sid, deps } = ctx
  const r = await ctx.w.call('follower.peer', {
    kind: 'reply', relay: true, online: false, ...(a.part === undefined ? {} : { part: a.part }), fromSessionId: sid, toSessionId: a.asker, requestId: a.id, text: a.text, messageId: a.mid,
    ...(me.taskId ? { replierTaskId: me.taskId } : {}), ...(b.score !== undefined ? { score: b.score } : {}), ...(a.rest.length ? { alsoSettle: a.rest } : {}),
  }, { timeoutMs: RELAY_TIMEOUT_MS })
  if (r.kind === 'refused' && r.code === 'needs_leader') {
    deps.log('info', 'replica: an answer to an asker on another host was not relayed; held as before', { requestId: a.id, from: sid, to: a.asker, why: r.message.slice(0, 200), opId: ctx.w.opId })
    return null
  }
  const answer = ctx.peerAnswer(r)
  if (!answer.ok) return answer.answer
  if (answer.reply.held === true) return { answered: false, status: 202, body: { ...answer.reply, delivery: 'queued', targetSessionId: null } }
  const host = typeof answer.reply.host === 'string' ? answer.reply.host : null
  deps.log('info', 'replica: an answer to an asker on another host was relayed through the cloud companion', { requestId: a.id, from: sid, to: a.asker, host, opId: ctx.w.opId })
  const messageId = typeof answer.reply.messageId === 'string' ? answer.reply.messageId : a.mid
  const title = (await deps.session(a.asker))?.title ?? null
  return {
    answered: false, status: 202, body: {
      delivery: 'queued', via: 'companion', viaLeader: true, host, offline: true,
      targetSessionId: a.asker, targetTitle: title, ...(a.askerTask ? { targetTaskId: a.askerTask } : {}),
      target: { handle: kit.sessionHandle(title, a.asker), sessionId: a.asker, ...(a.askerTask ? { taskId: a.askerTask } : {}) },
      repliedTo: a.id, messageId, ...(answer.reply.duplicate === true ? { duplicate: true } : {}),
      outcome: `Reply delivered to the asking session${host ? ` on ${host}` : ''} through the cloud companion, which leads while your Mac is away. Do NOT resend.`,
    },
  }
}

/** The message id of one asker's part of an answer to a list, named by the asker and never by its place (offline-host-core.ts partMid, its twin). */
const partMid = (mid: string, asker: string): string =>
  `qm-${mid.length <= 50 ? mid.slice(3) : createHash('sha256').update(mid).digest('hex').slice(0, 40)}-${asker.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`

/** in_reply_to as the daemon answers it: every id checked before anything is sent, then one answer per asker. */
export async function replyTo(ctx: ReplyContext, text: string): Promise<PortAnswer> {
  const { b, online } = ctx
  const raw = b.in_reply_to
  // handleLocal takes one id only: a list is the Mac's (performReplies) while it answers.
  if (online && typeof raw !== 'string') return serverDelivers('An answer to several requests is routed by your Mac.')
  const ids = Array.isArray(raw) ? [...new Set(raw)] : [raw]
  if (!ids.length || ids.length > 20 || ids.some((id) => typeof id !== 'string' || !RQ_RE.test(id))) {
    return refusalAnswer('bad_request', 'in_reply_to must be an rq-… id, or a list of up to 20 of them')
  }
  const problem = scoreProblem(b.score)
  if (problem) return refusalAnswer('bad_request', problem)
  // The structured fields as sections of the words (the server's composeReplyText): nothing of them is lost.
  const words = composeReplyText(text, readStructuredReply(b))
  if (!words) return refusalAnswer('bad_request', 'text must be a non-empty string')
  const requests = requestLookup(ctx)
  if (ids.length === 1) return replyOne(ctx, requests, ids[0] as string, words, ctx.mid, undefined, [])
  const byAsker = new Map<string, string[]>()
  // Refused because another call answered it, or is answering it now (the daemon's already_answered,
  // already_answering): settled elsewhere, so never in notAnswered either.
  const alreadyAnswered: string[] = []
  let elsewhere: PortAnswer | undefined
  for (const id of ids as string[]) {
    const hit = await requests.find(id)
    // Answered here and listed nowhere any more: the others still get their answer.
    if ('none' in hit && requests.given(id)) { alreadyAnswered.push(id); continue }
    if ('none' in hit) return notHere(ctx, `Request ${id} is not held by this host`, true, hit.none)
    if (!(hit.row.toSessionId === ctx.sid || (!!hit.row.toTaskId && hit.row.toTaskId === ctx.me.taskId))) {
      return refusalAnswer('bad_request', `request ${id} was not addressed to this session`)
    }
    byAsker.set(hit.row.fromSessionId, [...(byAsker.get(hit.row.fromSessionId) ?? []), id])
  }
  let first: Record<string, unknown> | undefined
  let firstFailure: string | undefined
  let firstGone: string | undefined
  const answered: string[] = []
  const notAnswered: string[] = []
  // Relayed through the companion with no word back in time (hub_timeout): it may be in its asker's
  // session already, so it is never in notAnswered, which tells the caller to send it again.
  const mayHaveGone: string[] = []
  // All of them answered here: the daemon says what the call hears, from its record (holdWrite), and holds nothing.
  if (!byAsker.size) {
    const id = alreadyAnswered[0]
    return notHere(ctx, `Request ${id} is not held by this host`, true, 'request_not_held')
  }
  let n = 0
  for (const [asker, asked] of byAsker) {
    const part = n++
    // The daemon's rule (opReplies): those of this asker another call answered are left out; a retry of
    // the answer that went is led by the one it went for.
    const midHere = partMid(ctx.mid, asker)
    const sentLead = asked.find((id) => requests.given(id)?.mids.has(midHere))
    const open = sentLead ? [] : asked.filter((id) => !requests.given(id))
    const group = open.length ? open : sentLead ? [sentLead, ...asked.filter((id) => id !== sentLead)] : asked
    alreadyAnswered.push(...asked.filter((id) => !group.includes(id)))
    const [lead, ...rest] = group as [string, ...string[]]
    const named = rest.length ? `${words}\n\n(This one answer also settles ${rest.join(', ')}: nothing more comes for ${rest.length === 1 ? 'it' : 'them'}.)` : words
    // One message id per asker's delivery (the daemon's rule): a queue that dedups by id never takes the second for a retry of the first.
    const sent = await replyOne(ctx, requests, lead, named, midHere, part, rest)
    const ok = !sent.answered && sent.status < 300
    const error = sent.answered ? undefined : sent.body.error as { code?: unknown; message?: unknown } | undefined
    if (!ok && error?.code === 'hub_timeout') {
      firstGone ??= typeof error.message === 'string' ? error.message : ''
      mayHaveGone.push(...group)
      continue
    }
    if (!ok && (error?.code === 'already_answered' || error?.code === 'already_answering')) {
      elsewhere ??= sent
      alreadyAnswered.push(...group)
      continue
    }
    // Nothing sent yet: the whole call goes on as it is (held, or to the Mac).
    if (!ok && !first && firstGone === undefined) return sent
    if (!ok) {
      firstFailure ??= typeof error?.message === 'string' ? error.message : 'it could not be delivered'
      notAnswered.push(...group)
      continue
    }
    const body = (sent as { body: Record<string, unknown> }).body
    // The first asker's could not go from here: the whole call is held (replyOne, part 0), so none of it is sent here too.
    if (body.held === true) return sent
    first ??= body
    answered.push(...group)
  }
  const why = (firstFailure ?? '').slice(0, 300)
  const told = { ...(notAnswered.length ? { notAnswered, notAnsweredWhy: why } : {}), ...(mayHaveGone.length ? { mayHaveGone } : {}), ...(alreadyAnswered.length ? { alreadyAnswered } : {}) }
  // Something may have gone and nothing went for sure: never an answer the call is held or sent on
  // for whole (it would reach the asker it reached a second time). The words say which may be there.
  if (!first) {
    if (firstGone === undefined) return elsewhere ?? refusalAnswer('internal', 'nothing answered')
    const resend = notAnswered.length ? ` It did NOT settle ${notAnswered.join(', ')} (${why.slice(0, 160)}): send the answer again with in_reply_to ${JSON.stringify(notAnswered)} only.` : ''
    const others = alreadyAnswered.length ? ` ${alreadyAnsweredWords(alreadyAnswered)}` : ''
    return refusalAnswer('hub_timeout', `${firstGone} (${mayHaveGone.join(', ')})${others}${resend}`.trim())
  }
  return { answered: false, status: 202, body: { ...first, answered, ...told } }
}

/** The words for requests another call answered or is answering (the daemon's opReplies says the same; ops/work.ts reads the list). */
function alreadyAnsweredWords(ids: readonly string[]): string {
  const them = ids.length === 1 ? 'it' : 'them'
  return `${ids.join(', ')} already had an answer from this host (sent, or on its way, by another call), so this one was not sent for ${them}. Do NOT send it again for ${them}.`
}
