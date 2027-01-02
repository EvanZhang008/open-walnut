/**
 * A session's controls on the cloud companion while it leads the session's host
 * (docs/plan/walnut-control-plane.md "Session controls while the Mac is away").
 * Cloud box only; while the Mac answers, the phone's call is the Mac's.
 *
 *   permission  answer the prompt the session waits on
 *   mode        change its permission mode (the host keeps it for the Mac)
 *   stop        the stop the Mac's terminate sends, with who asked for it
 *   interrupt   end the running turn, the process stays ('leader-control-v2')
 *   queue       remove or reword a message the Mac still queues for it ('leader-control-v2')
 *   waiting     a read: the messages the host knows to wait in it ('leader-waiting-v1', waiting-there.ts)
 *
 * The interrupt and the queue change are asked of a host whose process manager says it has them (`takesActs`); for an older
 * one the caller relays to the Mac as before. The Mac does each act once itself when it takes the host
 * back (core/offline-merge/apply-session-act.ts).
 *
 * The host's daemon applies each one (`leader.control`, 'leader-control-v1') at
 * the lead's epoch, for a session of that Walnut, the way `leader.settings`
 * applies a model (sessions/model-options-copy.ts). `target()` is null when the
 * companion does not lead the session's host, or the session is of another engine
 * than Claude Code and such a one is not reached there without the Mac
 * (companion-own-server.ts engineDirectOn): the caller relays to the Mac as before.
 */

import { createHash, randomUUID } from 'node:crypto'
import type { ProjectedSession, SessionProjection } from '../session-projection.js'
import { noteTurnStopped } from './stopped-turns.js'
import { WAITING_CAPABILITY } from './waiting-there.js'

export interface HostControlAnswer { status: number; body: Record<string, unknown> }

export interface LeadHost {
  row: ProjectedSession
  /** When the Mac exported the copy the row came from. */
  asOf: string
  /** The bridge alias of the session's host. */
  host: string
  lead: { walnutId: string; epoch: number }
}

export interface HostControlDeps {
  projection: () => Promise<SessionProjection | null>
  /** The lead this companion holds on a host now, if any. */
  leadFor: (host: string) => Promise<{ walnutId: string; epoch: number } | null>
  request: (host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>
  /** What the host's bridge hello said it can do. */
  hasCapability?: (host: string, capability: string) => boolean
  /** Whether a session of another engine than Claude Code is controlled there without the Mac (companion-own-server.ts engineDirectOn). */
  engineDirectOn?: (host: string) => Promise<boolean>
  /** The lead was refused as stale: let it go (backup-leader lostHost). */
  lostHost?: (host: string, why: string) => void
}

const CONTROL_TIMEOUT_MS = 20_000
/** A list someone looks at: no longer than the primary's own (session-extras-v1.ts QUEUE_PRIMARY_TIMEOUT_MS). */
const WAITING_TIMEOUT_MS = 8_000
const ACTS_CAPABILITY = 'leader-control-v2'
/** An answer takes the chat's limit (core/answer-pictures.ts). */
const MAX_ANSWER_PICTURES = 5

function answer(status: number, code: string, message: string): HostControlAnswer {
  return { status, body: { error: { code, message } } }
}

/**
 * The id the host knows a press by. A client that names its action (`x-walnut-op-id`) gives the same one
 * when it asks again after a lost answer, so the host makes it once; without one, each call is a press.
 */
function actIdOf(opId: unknown, ...of: string[]): string {
  if (typeof opId !== 'string' || !opId) return randomUUID()
  const h = createHash('sha256').update([opId, ...of].join('\n')).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** How a host's refusal reads to the phone: the Mac's own codes where it has one. */
const REFUSAL_STATUS: Record<string, [number, string]> = {
  bad_request: [400, 'bad_request'],
  not_found: [404, 'not_found'],
  not_live: [404, 'not_found'],
  cron_owner: [409, 'cron_owner'],
  refused: [409, 'conflict'],
  // The host asked and has no answer yet: nobody is told it is done.
  not_confirmed: [503, 'stop_pending'],
  primary_too_old: [503, 'bridge_offline'],
  // Only the Mac can: said with why.
  needs_server: [503, 'needs_leader'],
}

/**
 * One command to the host the companion leads. Ok: the host's reply. Otherwise
 * the answer for the phone, in the Mac's error shape.
 */
export async function callLeadHost(
  deps: Pick<HostControlDeps, 'request' | 'lostHost'>,
  target: LeadHost,
  cmd: string,
  params: Record<string, unknown>,
  timeoutMs = CONTROL_TIMEOUT_MS,
): Promise<{ ok: true; reply: Record<string, unknown> } | { ok: false; answer: HostControlAnswer }> {
  let reply: Record<string, unknown>
  try {
    reply = await deps.request(target.host, cmd, { walnutId: target.lead.walnutId, epoch: target.lead.epoch, sid: target.row.id, ...params }, timeoutMs)
  } catch (err) {
    return { ok: false, answer: answer(503, 'bridge_offline', `Could not reach ${target.host}: ${err instanceof Error ? err.message : String(err)}`) }
  }
  if (reply.ok === true) return { ok: true, reply }
  const kind = String(reply.errorKind ?? '')
  const message = String(reply.error ?? 'refused')
  if (kind === 'stale_epoch' || kind === 'not_leader') {
    deps.lostHost?.(target.host, kind)
    return { ok: false, answer: answer(503, 'bridge_offline', message) }
  }
  if (message.includes('not permitted over bridge')) {
    return { ok: false, answer: answer(400, 'session_control_needs_upgrade', `The Walnut server on ${target.host} predates this; it updates on its next connect to your Mac.`) }
  }
  if (message.includes('not a session of this Walnut')) return { ok: false, answer: answer(404, 'not_found', message) }
  const [status, code] = REFUSAL_STATUS[kind] ?? [400, 'bad_request']
  return { ok: false, answer: answer(status, code, message) }
}

/** The bridge alias of a projected session's host ('' is the Mac itself). */
function aliasOf(host: string): string {
  return host || '__local__'
}

export function createHostSessionControl(deps: HostControlDeps) {
  /** The session's host, when this companion leads it and its process manager controls a session of that engine. */
  async function target(sessionId: string): Promise<LeadHost | null> {
    const projection = await deps.projection()
    const row = projection?.sessions.find((s) => s.id === sessionId)
    if (!projection || !row) return null
    const host = aliasOf(row.host)
    if (host === '__local__') return null
    if (row.engine && !(await deps.engineDirectOn?.(host))) return null
    // A session its host judges answers through that host, never leader.control behind it (host-judged-direct.ts).
    const { directToDaemonAllowed } = await import('../session-channel/host-judged-direct.js')
    if (!(await directToDaemonAllowed(sessionId, 'leader.control'))) return null
    const lead = await deps.leadFor(host)
    return lead ? { row, host, lead, asOf: projection.exportedAt } : null
  }

  /** Modes this companion applied since the Mac's last push: shown until the Mac pushes again. */
  const modeHere = new Map<string, { mode: string; at: number }>()

  /** The session's permission mode: what this companion applied, else the Mac's copy. */
  function currentMode(t: LeadHost): string {
    const mine = modeHere.get(t.row.id)
    if (mine && (Date.parse(t.asOf) || 0) > mine.at) modeHere.delete(t.row.id)
    return modeHere.get(t.row.id)?.mode ?? t.row.mode ?? 'default'
  }

  async function control(t: LeadHost, action: string, params: Record<string, unknown>, timeoutMs?: number): Promise<{ ok: true; reply: Record<string, unknown> } | { ok: false; answer: HostControlAnswer }> {
    return callLeadHost(deps, t, 'leader.control', { action, ...params }, timeoutMs)
  }

  /**
   * An answer's pictures (inline, as the route hands them over): saved on the host with
   * `image.save`, as a phone send's are (cloud-images.ts saveImagesViaBridge), and named at the head
   * of the last answer, so the CLI reads them in the same tool result as the words. A picture the
   * host cannot take fails the answer with the reason, never drops it: the card stays open to answer again.
   */
  async function withPictures(t: LeadHost, answers: Record<string, string>, images: unknown): Promise<{ ok: true; answers: Record<string, string>; pictures: number } | { ok: false; answer: HostControlAnswer }> {
    const list = Array.isArray(images) ? images as unknown[] : []
    if (list.length === 0 || Object.keys(answers).length === 0) return { ok: true, answers, pictures: 0 }
    // Every picture goes or the answer is refused with the reason: none is left out or cut off.
    if (list.length > MAX_ANSWER_PICTURES) {
      return { ok: false, answer: answer(400, 'too_many_images', `This answer has ${list.length} pictures and one answer takes at most ${MAX_ANSWER_PICTURES}.`) }
    }
    const bad = list.findIndex((i) => !i || typeof (i as { data?: unknown }).data !== 'string' || typeof (i as { mediaType?: unknown }).mediaType !== 'string')
    if (bad >= 0) return { ok: false, answer: answer(400, 'image_invalid', `Picture ${bad + 1} of ${list.length} has no picture data (it needs base64 \`data\` and a \`mediaType\`).`) }
    const { saveImagesViaBridge, withAnswerImagePaths, imageSaveRefusal } = await import('../sessions/cloud-images.js')
    let paths: string[]
    try {
      paths = await saveImagesViaBridge(t.host, t.row.id, list as Array<{ data: string; mediaType: string }>, t.row.host_label, deps.request)
    } catch (err) {
      const r = imageSaveRefusal(err, t.host, t.row.host_label)
      return { ok: false, answer: answer(r.status, r.code, r.message) }
    }
    return { ok: true, answers: withAnswerImagePaths(answers, paths), pictures: paths.length }
  }

  /** POST /sessions/:id/permission. Same result shape as the Mac's. */
  async function permission(t: LeadHost, body: Record<string, unknown>): Promise<HostControlAnswer> {
    let answers = body.answers
    let pictures = 0
    if (body.allow === true && answers && typeof answers === 'object' && !Array.isArray(answers) && body.images !== undefined) {
      const staged = await withPictures(t, answers as Record<string, string>, body.images)
      if (!staged.ok) return staged.answer
      answers = staged.answers
      pictures = staged.pictures
    }
    const r = await control(t, 'permission', {
      requestId: body.requestId,
      allow: body.allow,
      ...(typeof body.optionId === 'string' ? { optionId: body.optionId } : {}),
      ...(body.message !== undefined ? { message: body.message } : {}),
      ...(answers !== undefined ? { answers } : {}),
    })
    if (!r.ok) return r.answer
    return { status: 200, body: { status: 'resolved', requestId: r.reply.requestId, allow: r.reply.allow, viaCompanion: true, ...(pictures > 0 ? { pictures } : {}) } }
  }

  /** A permission mode, for PATCH /sessions/:id and POST /sessions/:id/controls. */
  async function mode(t: LeadHost, value: unknown): Promise<{ ok: true; mode: string; appliedLive: boolean } | { ok: false; answer: HostControlAnswer }> {
    const r = await control(t, 'mode', { mode: value })
    if (!r.ok) return r
    modeHere.set(t.row.id, { mode: String(r.reply.mode), at: Date.now() })
    return { ok: true, mode: String(r.reply.mode), appliedLive: r.reply.appliedLive === true }
  }

  /**
   * POST /sessions/:id/terminate. Same result shape as the Mac's. `request` is
   * the stop request this companion made (a fresh id, and who asked for it: end-cause.ts): the
   * host notes it, and the Mac records the same one when it takes the host back.
   */
  async function stop(t: LeadHost, force: boolean, request: { id: string; requestedAt: string; by: string }): Promise<HostControlAnswer> {
    const started = Date.now()
    const r = await control(t, 'stop', { stopRequestId: request.id, requestedAt: request.requestedAt, by: request.by, ...(force ? { force: true } : {}) })
    if (!r.ok) {
      // The host's own stop errors ("stop: …"): it has not confirmed the process ended.
      const message = String((r.answer.body.error as { message?: unknown } | undefined)?.message ?? '')
      return message.startsWith('stop:') ? answer(503, 'stop_pending', message) : r.answer
    }
    if (r.reply.stopped === false) {
      return answer(409, 'conflict', `${t.host} did not stop this session (${String(r.reply.reason ?? 'refused')})`)
    }
    return {
      status: 200,
      body: {
        status: 'terminated', sessionId: t.row.id, tookMs: Date.now() - started,
        stopRequest: { id: request.id, requestedAt: request.requestedAt, state: 'confirmed' }, viaCompanion: true,
      },
    }
  }

  /** The host's process manager takes an interrupt and a queue change. */
  function takesActs(t: LeadHost): boolean {
    return deps.hasCapability?.(t.host, ACTS_CAPABILITY) === true
  }

  /** The interrupts on their way, by session and kind: a second press meanwhile is the same press. */
  const interrupting = new Map<string, Promise<HostControlAnswer>>()

  /**
   * POST /sessions/:id/interrupt, and the stop of the turn before an "Interrupt and send". Same result
   * shape as the Mac's. `person`: his Stop, after which the session waits for his next word; false: it
   * makes room for the message that follows, and what waits in the CLI keeps its place.
   */
  function interrupt(t: LeadHost, person: boolean, opId?: unknown): Promise<HostControlAnswer> {
    const key = `${t.row.id}\n${person}`
    const out = interrupting.get(key)
    if (out) return out
    const mine = interruptOnce(t, person, opId).finally(() => { interrupting.delete(key) })
    interrupting.set(key, mine)
    return mine
  }

  async function interruptOnce(t: LeadHost, person: boolean, opId: unknown): Promise<HostControlAnswer> {
    const r = await control(t, 'interrupt', { actId: actIdOf(opId, 'interrupt', t.row.id), requestedAt: new Date().toISOString(), ...(person ? { person: true } : {}) })
    if (!r.ok) return r.answer
    const name = t.row.host_label || t.host
    if (r.reply.wasRunning !== true && r.reply.leftRunning === true && person) {
      return answer(409, 'conflict', `The turn is over. What it left running on ${name} goes on; stop the session to end that too.`)
    }
    // The turn is over by his Stop: the copies the phone reads say so from now on. One that makes room for
    // a message is followed by that message, so nothing is stopped.
    if (person && r.reply.wasRunning === true && await (await import('./companion-own-server.js')).ownMachineSwitchOn()) noteTurnStopped(t.row.id, t.host, t.lead.epoch)
    const cancelled = Array.isArray(r.reply.cancelled) ? r.reply.cancelled.filter((id): id is string => typeof id === 'string') : []
    if (cancelled.length > 0) {
      const { noteCancelledUnread } = await import('../send-queue-change.js')
      await noteCancelledUnread(t.row.id, cancelled)
    }
    return { status: 200, body: { status: 'interrupted', sessionId: t.row.id, wasRunning: r.reply.wasRunning === true, viaCompanion: true, ...(cancelled.length > 0 ? { cancelled } : {}) } }
  }

  /** A message the Mac still queues for the session: gone, or in new words, before the Mac can send it. */
  async function queue(t: LeadHost, messageId: string, change: { remove: true } | { text: string }, by: string, opId?: unknown): Promise<HostControlAnswer> {
    const r = await control(t, 'queue', {
      actId: actIdOf(opId, 'queue', t.row.id, messageId), requestedAt: new Date().toISOString(), messageId, by,
      ...('text' in change ? { change: 'edit', text: change.text } : { change: 'remove' }),
    })
    if (r.ok) return { status: 200, body: { ok: true, viaCompanion: true } }
    const error = r.answer.body.error as { code?: unknown } | undefined
    if (error?.code === 'stop_pending') return answer(503, 'bridge_offline', `${t.row.host_label || t.host} could not say whether this message went in yet. Try again.`)
    if (r.answer.status === 409) return answer(409, 'conflict', 'Message not changed: it already went into the session')
    return r.answer
  }

  /** The messages the host knows to wait in the session; null: it does not read them; 'silent': it gave no answer. */
  async function waiting(t: LeadHost): Promise<Record<string, unknown> | null | 'silent'> {
    if (deps.hasCapability?.(t.host, WAITING_CAPABILITY) !== true) return null
    const r = await control(t, 'waiting', {}, WAITING_TIMEOUT_MS)
    if (r.ok) return r.reply
    return (r.answer.body.error as { code?: unknown } | undefined)?.code === 'bridge_offline' ? 'silent' : null
  }

  return { target, permission, mode, currentMode, stop, takesActs, interrupt, queue, waiting }
}

let instance: ReturnType<typeof createHostSessionControl> | null = null

/** The cloud box's one instance. */
export async function getHostSessionControl(): Promise<ReturnType<typeof createHostSessionControl>> {
  if (instance) return instance
  const { bridgeHasCapability } = await import('../../web/ws/bridge-registry.js')
  instance = createHostSessionControl({
    projection: async () => (await import('../session-projection.js')).readSessionProjection(),
    leadFor: async (host) => {
      const { getBackupLeader } = await import('./backup-leader.js')
      return (await getBackupLeader())?.leadFor(host) ?? null
    },
    request: async (host, cmd, params, timeoutMs) => (await import('../../web/ws/bridge-registry.js')).bridgeRequest(host, cmd, params, timeoutMs),
    hasCapability: bridgeHasCapability,
    engineDirectOn: async (host) => (await import('./companion-own-server.js')).engineDirectOn(host),
    lostHost: (host, why) => {
      void import('./backup-leader.js').then(async ({ getBackupLeader }) => (await getBackupLeader())?.lostHost(host, why))
    },
  })
  return instance
}

/** Tests only. */
export function _resetHostSessionControlForTesting(): void {
  instance = null
}
