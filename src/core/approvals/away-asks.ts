/**
 * An ask a session on a host made while this leader was away (2026-12-11: a push's ask on a host
 * ended "not approved" while the Mac slept, and when it was back nobody told the session). The host
 * kept a note of the step, never the ask (offline-host-core.ts holdAwayAsk: what it asks for, the
 * command and folder, whether it is single-use). When the handover drains it (offline-handover.ts),
 * it is held here as a held ask (held-asks.ts, reason `leader_away`), and the held sweep tells the
 * session to take the step again once a fresh ask would go through: at once for a plain ask, when the
 * person is back for a single-use one. Nothing of the note is run: the rerun is an ordinary ask, with
 * its own caller proof, context, envelope and nonce, so the note carries no authority (it can make
 * one "ask again" note reach its own session, and nothing else).
 *
 * The session is the daemon's own resolved caller, and must run on the host the note came from; its
 * task is read from this leader's session record, never from the note.
 *
 * A note of a call the cloud companion already asked (2026-12-12). The companion, leading the host,
 * made its ask from an `approval_request`, its answer was lost on the way, and a later copy of that
 * same call found nobody and was kept as a note: the step then exists twice. The host always keeps
 * the note (it cannot know whether the companion made the ask, and a step with no ask at all is the
 * worse end); this leader decides, by the call's own key. The note names its call by the hash a
 * store keeps of the asking write (`askKeyHash`, ask-again.ts), and the companion's ask of that
 * call carries the same hash on its mirror (led-mirrors.ts). So, while this leader keeps mirrors
 * (the experiment on):
 *   - a keyed note whose hash a mirror of the same session of the same asker carries is that ask's own call: dropped,
 *     in both orders (the mirror first: keepAwayAsk; the note first: ledAskTookNotes, and the
 *     sweep's own reading, awayNoteGate). Never by the step's words or by time: another run of the
 *     same command is another call, and its note is kept and asked;
 *   - a keyed note is not released to its session until the companion's journal was read to its end
 *     once since the note was taken here (noteCompanionAsksRead: every ask the companion made
 *     before then has its mirror here), or until AWAY_NOTE_COMPANION_WAIT_MS passed with the
 *     companion not read. Then it goes as before: a step may in that rare case be asked twice, it
 *     is never left with no ask;
 *   - a note dropped for the companion's ask stays as a record ended for that ask (never held when
 *     the mirror came first: recordTaken). When the companion then loses the ask with its data
 *     (led-mirrors.ts noteLedAskLost), nobody will answer it: the note is open again and its session
 *     is told to take the step again (ledAskLostReopensNotes). An ask that was answered, denied,
 *     used, withdrawn or expired reached the person or its asker, and its note stays ended.
 * A note with no hash (an older host), and every note while the experiment is off, goes as before:
 * no mirror is read and nothing waits.
 */
import { log } from '../../logging/index.js'
import { awakeBetween } from '../../lib/sleep-ledger.js'
import { sameAsker, type AskerNames } from './same-asker.js'
import type { ApprovalRecord, ApprovalRequester } from './types.js'
import type { HeldAsk, HoldInput } from './held-asks.js'

/** A held `approval_request` record of a host's journal, as the handover reads it. */
export interface AwayAskNote {
  callerSid: string
  args: Record<string, unknown>
  /** When the host was asked, on this leader's clock (the record's time plus the drain's offset). */
  madeAt: number
  /** The record's op id on the host (`held-ask-...`), named in a note made without a held ask. */
  opId?: string
  /** The hash the host names the asking call by (see the header); none from an older host. */
  askKeyHash?: string
}

/**
 * How long a keyed note waits, at most, for the companion's journal to be read before it is
 * released all the same. The companion hands its journal over when its link to this leader
 * connects and on its one minute sweep, and this leader asks for it itself when it takes a keyed
 * note and at every sweep while one waits: three minutes is three of those rounds. Past it the
 * companion is not reachable, and the session is told to take the step again rather than left
 * waiting on a box that may be gone for hours. Counted in the time this machine was awake
 * (lib/sleep-ledger.ts): a Mac that slept through it could not have read the companion meanwhile.
 */
export const AWAY_NOTE_COMPANION_WAIT_MS = 3 * 60_000

const KEY_RE = /^[0-9a-f]{64}$/
const keyOf = (v: unknown): string | undefined => (typeof v === 'string' && KEY_RE.test(v) ? v : undefined)

/**
 * The ask a store made from the very call a note stands for: the same asking write, for the same
 * asker (same-asker.ts), from the same session. A call comes from one session, and a call id is no
 * secret: another session of the task that names the same write does not end this session's note.
 * Both sides carry the session id the asking host's Walnut server resolved for the call (the note:
 * its `callerSid`; the companion's ask: the caller its relay named, routes/approvals-led.ts), so a
 * real copy always matches. The host's name is left to the asker rule (a host's word only): the
 * two boxes may name one host differently.
 */
const sameCall = (ask: { askKeyHash?: string; requester: AskerNames }, key: string, asker: AskerNames): boolean =>
  ask.askKeyHash === key && sameAsker(ask.requester, asker) && !!asker.sessionId && ask.requester.sessionId === asker.sessionId

/** The cloud companion's ask of the call `key` names, as its mirror here; none unless this leader keeps mirrors, never one lost with the companion's data. */
async function companionAskOf(key: string, asker: AskerNames): Promise<ApprovalRecord | undefined> {
  const { ledMirrorRows } = await import('./led-mirrors.js')
  return (await ledMirrorRows()).find((m) => sameCall(m, key, asker))
}

/** When the companion's journal was last read to its end by this process (0: not since it started). */
let companionReadAt = 0
let reading: Promise<unknown> | null = null

/**
 * The companion's journal was read to its end (core/companion-journal-drain.ts): every ask it made
 * before now has its mirror here, so the keyed notes taken before now may go, or are dropped.
 */
export function noteCompanionAsksRead(now = Date.now()): void {
  companionReadAt = now
  void import('./held-asks.js').then((m) => m.kick()).catch(() => undefined)
}

/**
 * Read the companion's journal now, one read at a time; the read itself says when it reached the
 * end (noteCompanionAsksRead). Never rejects. During a leader switch's stop the handover itself
 * refuses (offline-handover.ts runOfflineHandover), and nothing is read.
 */
function readCompanionAsks(): Promise<unknown> {
  reading ??= import('../companion-journal-drain.js').then((m) => m.drainCompanionJournalNow()).catch(() => undefined).finally(() => { reading = null })
  return reading
}

/** A cloud companion is set up here. A pairing that cannot be read is one: its asks are waited for, within the bound. */
async function companionSetUp(): Promise<boolean> {
  try { return (await (await import('../cloud-ingest.js')).cloudSessionEndpoint()) !== null } catch { return true }
}

const keyed = (h: HeldAsk): boolean => h.reason === 'leader_away' && !!keyOf(h.askKeyHash)
/** A keyed note the companion's asks were not read for yet, inside the bound. */
const notReadYet = (h: HeldAsk, now: number): boolean => {
  const at = Date.parse(h.askKeyAt ?? h.heldAt)
  return keyed(h) && companionReadAt < at && awakeBetween(at, now) < AWAY_NOTE_COMPANION_WAIT_MS
}

async function endTaken(h: HeldAsk, approvalId: string): Promise<void> {
  const { endTakenElsewhere } = await import('./held-asks.js')
  const out = await endTakenElsewhere(h.id, approvalId)
  log.web.info(out === 'told'
    ? 'approvals: the cloud companion asked a call whose note was already told to its session; the note stays told, once'
    : 'approvals: an ask a host kept while the leader was away was asked on the cloud companion by the same call; ended', { heldId: h.id, approvalId, taskId: h.requester.taskId, out })
  if (out === 'ended') await reopenIfLost(approvalId)
}

/** The companion asked the note's call before the note came: nothing is held, and the note is recorded ended for that ask, so it is open again if the ask is lost. */
async function recordTaken(input: HoldInput, approvalId: string): Promise<void> {
  await (await import('./held-asks.js')).recordTakenElsewhere(input, approvalId)
  await reopenIfLost(approvalId)
}

/** The ask was marked lost while a note was being ended for it (the mark's own reopening ran before the note was written): reopened here. */
async function reopenIfLost(approvalId: string): Promise<void> {
  if ((await (await import('./led-mirrors.js')).ledMirror(approvalId))?.lost) await ledAskLostReopensNotes(approvalId)
}

/**
 * The cloud companion lost an ask with its data (led-mirrors.ts noteLedAskLost): nobody will answer
 * it, so every note that was ended for it is open again (held-asks.ts reopenTakenElsewhere). No
 * mirror matches it now, so it goes as any note: the sweep tells its session to take the step
 * again; one with no room to be held is told now, as a new note with no room is. Each note once,
 * however often this runs: the reopening is one locked write that leaves none ended for the ask.
 * Never throws.
 */
export async function ledAskLostReopensNotes(approvalId: string): Promise<void> {
  try {
    if (!(await (await import('./led-mirrors.js')).keepsLedMirrors())) return
    const { kick, releaseTold, reopenTakenElsewhere } = await import('./held-asks.js')
    const { held, tell } = await reopenTakenElsewhere(approvalId)
    for (const h of tell) {
      let reached: boolean | 'failed' = 'failed'
      try { reached = await (await import('./tell-asker.js')).tellHeldAsker({ held: h, kind: 'release' }) } catch (err) {
        log.web.warn('approvals: telling a reopened note\'s session failed; the sweep tells it', { heldId: h.id, error: err instanceof Error ? err.message : String(err) })
      }
      await releaseTold(h.id, reached)
    }
    if (!held.length && !tell.length) return
    log.web.info('approvals: the cloud companion lost an ask a host\'s note was ended for; the note is open again', { approvalId, held: held.map((h) => h.id), toldNow: tell.map((h) => h.id) })
    kick()
  } catch (err) {
    log.web.warn('approvals: reopening the notes of an ask the cloud companion lost failed', { approvalId, error: err instanceof Error ? err.message : String(err) })
  }
}

/** At start (store.ts initApprovals): the same for every ask marked lost, for a leader that stopped between the mark and the reopening. */
export async function reopenNotesOfLostAsks(): Promise<void> {
  const ids = await (await import('./led-mirrors.js')).lostLedAskIds().catch(() => [] as string[])
  for (const id of ids) await ledAskLostReopensNotes(id)
}

/**
 * A state of an ask the cloud companion made arrived (led-mirror-effects.ts afterLedAskState): a
 * note of that ask's own call, held here before it, is ended in the ask's favour, so its session is
 * never told to take a step that is already on the person's devices. A note whose session was
 * already told stays as it is: the telling cannot be taken back (held-asks.ts endTakenElsewhere).
 * Never throws.
 */
export async function ledAskTookNotes(led: { id: string; askKeyHash?: string; lost?: unknown; view: { requester: AskerNames } }): Promise<void> {
  const key = keyOf(led.askKeyHash)
  if (!key || led.lost) return
  try {
    const { listHeld } = await import('./held-asks.js')
    for (const h of await listHeld()) if (keyed(h) && sameCall({ askKeyHash: key, requester: led.view.requester }, h.askKeyHash!, h.requester)) await endTaken(h, led.id)
  } catch (err) {
    log.web.warn('approvals: ending the notes of a call the cloud companion asked failed', { approvalId: led.id, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * For the held sweep (store.ts heldSweepDeps), read once per pass: which held asks may not go now.
 * A keyed note the companion asked is ended here and never goes; one the companion's asks were not
 * read for yet waits (see the header), and the journal is asked for again. Not the leader, or the
 * experiment off: nothing is read and nothing waits.
 */
export async function awayNoteGate(now = Date.now()): Promise<(h: HeldAsk) => boolean> {
  try {
    return await gateAt(now)
  } catch (err) {
    // The sweep goes on as before: a gate that cannot be read holds no held ask back.
    log.web.warn('approvals: the notes that wait for the cloud companion\'s asks could not be read; none waits this pass', { error: err instanceof Error ? err.message : String(err) })
    return () => false
  }
}

async function gateAt(now: number): Promise<(h: HeldAsk) => boolean> {
  const { keepsLedMirrors, ledMirrorRows } = await import('./led-mirrors.js')
  if (!(await keepsLedMirrors())) return () => false
  const { listHeld, toldToAskAgain } = await import('./held-asks.js')
  // One already told to its session is past this gate: it stays told, once.
  const notes = (await listHeld()).filter((h) => keyed(h) && !toldToAskAgain(h))
  if (!notes.length) return () => false
  const rows = await ledMirrorRows()
  const takenBy = (h: HeldAsk) => (keyed(h) ? rows.find((m) => sameCall(m, h.askKeyHash!, h.requester)) : undefined)
  for (const h of notes) {
    const led = takenBy(h)
    if (led) await endTaken(h, led.id)
  }
  const waits = notes.some((h) => !takenBy(h) && notReadYet(h, now)) && await companionSetUp()
  if (waits) void readCompanionAsks()
  return (h) => !!takenBy(h) || (waits && notReadYet(h, now))
}

/** For tests: once a read that runs has ended, nothing was read yet. */
export async function _resetAwayNotesForTesting(): Promise<void> {
  await reading
  companionReadAt = 0
}

export type AwayAskOutcome =
  /** Held here: the sweep tells the session when to ask again. */
  | { kept: true; heldId: string }
  /** Not held, the session told now (`ask_again`: take the step again; `lapsed`: void). */
  | { kept: false; told: 'ask_again' | 'lapsed' | 'nobody' }
  /** Nothing to do: not this host's session, no step, or the step was asked since. */
  | { kept: false; skipped: 'not_this_hosts_session' | 'no_step' | 'asked_since' }

/** As approvals-v1.ts requesterOf reads what the CLI says of itself. */
const line = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

export async function keepAwayAsk(note: AwayAskNote, host: string): Promise<AwayAskOutcome> {
  const { resolveCaller } = await import('../sessions/session-send-core.js')
  const { fromHost } = await import('../hosts/session-host-origin.js')
  const { hostOrigin } = await import('../../lib/caller-origin.js')
  const caller = await resolveCaller(note.callerSid)
  // A host names only its own sessions: one that runs elsewhere (or none) is no asker of its.
  if (caller.kind !== 'session' || !(await fromHost(caller.record.host, hostOrigin(host)))) {
    log.web.warn('approvals: an ask a host kept while the leader was away names no session of that host; dropped', { host, callerSid: note.callerSid })
    return { kept: false, skipped: 'not_this_hosts_session' }
  }
  const { cleanWhat, listApprovals } = await import('./store.js')
  let what: string
  try { what = cleanWhat(note.args.what) } catch { return { kept: false, skipped: 'no_step' } }
  const taskId = caller.record.taskId
  let taskTitle: string | undefined
  try { taskTitle = (await (await import('../task-manager.js')).getTask(taskId)).title } catch { /* a task gone since: the id is enough */ }
  const command = line(note.args.command, 200)
  const cwd = line(note.args.cwd, 400)
  const requester: HeldAsk['requester'] = {
    host, taskId, sessionId: note.callerSid, ...(taskTitle ? { taskTitle } : {}), ...(command ? { command } : {}), ...(cwd ? { cwd } : {}),
  } as Pick<ApprovalRequester, 'host' | 'taskId' | 'taskTitle' | 'sessionId' | 'command' | 'cwd'>
  const { holdAsk, kick, markAsked, stepKey } = await import('./held-asks.js')
  const step = stepKey(what, requester)
  const singleUse = note.args.single_use === true
  const key = keyOf(note.askKeyHash)
  const madeAt = new Date(note.madeAt).toISOString()
  const input: HoldInput = { what, requester, singleUse, madeAt, ...(note.opId ? { note: note.opId } : {}), ...(key ? { askKeyHash: key } : {}) }
  // The cloud companion asked this very call while it led the host (its mirror came first): the
  // step is on the person's devices as that ask, and the note is its copy. Not held, and recorded
  // ended for that ask.
  const led = key ? await companionAskOf(key, requester) : undefined
  if (led) {
    await recordTaken(input, led.id)
    log.web.info('approvals: an ask a host kept while the leader was away was asked on the cloud companion by the same call; not held', { host, taskId, approvalId: led.id })
    return { kept: false, skipped: 'asked_since' }
  }
  // Asked since, the same way (this leader came back inside the CLI's own ask-again window, and a copy got through): moot.
  const askedSince = async () => (await listApprovals({ status: 'all', limit: 200 }))
    .find((a) => sameAsker(a.requester, requester) && stepKey(a.what, a.requester) === step && (a.singleUse === true) === singleUse && Date.parse(a.createdAt) >= note.madeAt)
  if (await askedSince()) {
    log.web.info('approvals: an ask a host kept while the leader was away was asked since; dropped', { host, taskId })
    return { kept: false, skipped: 'asked_since' }
  }
  const held = await holdAsk(input, 'leader_away')
  if ('id' in held) {
    // The mirror of the call's own ask arrived between the read above and the hold: ended, as when it arrives later.
    const ledNow = key ? await companionAskOf(key, requester) : undefined
    if (ledNow) {
      await endTaken(held, ledNow.id)
      return { kept: false, skipped: 'asked_since' }
    }
    // Asked between the read above and the hold (a rerun at that very moment, whose markAsked found
    // no held ask yet): that ask ends this one, so the session is not told to ask a second time.
    const since = await askedSince()
    if (since) {
      await markAsked({ taskId, step, singleUse }, since.id)
      log.web.info('approvals: an ask a host kept while the leader was away was asked as it was held; ended', { host, taskId, heldId: held.id })
      return { kept: false, skipped: 'asked_since' }
    }
    kick()
    // A keyed note waits for the companion's asks (awayNoteGate): read them now, not at its next minute.
    if (key && await (await import('./led-mirrors.js')).keepsLedMirrors() && await companionSetUp()) void readCompanionAsks()
    return { kept: true, heldId: held.id }
  }
  // Not held: void (this step was held to its deadline lately), or no room. Told now, once.
  // No room, and a keyed note is told to ask again at once: the companion's asks are read first,
  // here (one read, with its own deadlines), since no held ask is left to wait for them.
  if (key && 'full' in held && await (await import('./led-mirrors.js')).keepsLedMirrors() && await companionSetUp()) {
    await readCompanionAsks()
    const ledNow = await companionAskOf(key, requester)
    if (ledNow) {
      await recordTaken(input, ledNow.id)
      log.web.info('approvals: an ask a host kept while the leader was away was asked on the cloud companion by the same call; not held', { host, taskId, approvalId: ledNow.id })
      return { kept: false, skipped: 'asked_since' }
    }
  }
  const { tellHeldAsker } = await import('./tell-asker.js')
  const now = new Date().toISOString()
  const t = 'void' in held
    ? { held: { ...held.void, lapsedWhy: 'deadline' as const }, kind: 'lapse' as const }
    : {
        held: {
          id: note.opId ?? 'held-ask', what, requester, reason: 'leader_away' as const, state: 'released' as const,
          heldAt: now, until: now, releases: 0, singleUse, madeAt,
        },
        kind: 'release' as const,
      }
  const reached = await tellHeldAsker(t)
  log.web.info('approvals: an ask a host kept while the leader was away could not be held; its session told', { host, taskId, kind: t.kind, reached })
  return { kept: false, told: reached ? (t.kind === 'release' ? 'ask_again' : 'lapsed') : 'nobody' }
}
