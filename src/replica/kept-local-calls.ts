/**
 * What a host's own server does, while the Mac is away, with a call that touches a task the Mac
 * keeps local (core/replication/host-private.ts: a shared host's copies hold none of it; the ids
 * only, kinds/local-tasks.ts, a list that is empty on a host only the user uses: nothing is refused there). local-calls.ts asks it before the call runs.
 *
 *   its subject is the kept task    refused: `needs_leader {why:'task_kept_local', final}`, the
 *                                   caller's answer (the daemon's own away answer never takes it;
 *                                   the Mac answers once it is back). The call names the task or
 *                                   one of its sessions (an id, a prefix of 6 or more, a path
 *                                   segment), or it is a call of the task's own session that falls
 *                                   back on its own task when it names none (OWN_TASK_OPS)
 *   a trigger of it                 a trigger call naming one of its triggers (away-triggers.ts
 *                                   hostTriggers keptTrigger, asked by local-calls.ts). The caller's OWN
 *                                   (the caller is a session of the very task the trigger wakes): it runs,
 *                                   as OWN_TRIGGER_OPS says per op; this host runs the check, so a pause,
 *                                   a resume, a delete or a change is made in its own set at once and
 *                                   journaled as the op record the Mac replays. Anyone else's: refused the
 *                                   same way as the task, with words that say it is not the caller's.
 *                                   A caller this host could not prove (lib/caller-unproven.ts) is nobody's
 *                                   own session: anyone else. Whose it is could not be read (the list of
 *                                   this host's triggers did not answer): nothing is done, and the caller
 *                                   is told to try again (not final, and never `needs_leader`, which the
 *                                   process manager would take on and answer itself)
 *   a message to it                 runs: away-sends.ts holds it for the Mac (the daemon's held op,
 *                                   the target named by id), delivered once when the Mac is back
 *   an approval's asker ops         leave this check while led asks are on in this host's copy of
 *                                   the settings (KEPT_LOCAL_EXEMPT_OPS, each with its reason): they
 *                                   run as any other call, so the answer is their route's plain final
 *                                   `needs_leader`, which the process manager relays to a cloud
 *                                   companion that leads this host. With led asks off: as every call,
 *                                   but for a wait, consume or cancel of an ask that box already made
 *                                   (namesLedAsk): the switch stops new asks, never one already taken
 *   anything else                   runs, the kept task's own session's calls too (a search, a
 *                                   skill, a message to another task, a trigger not about it)
 *
 * While the Mac answers, only a same-host send reaches this server: one that touches the kept task
 * (its session's, or one naming it) goes to the Mac as before (not final: the daemon relays it).
 */
import type { RelayedCall } from '../core/peers/gateway-answer.js'
import { namesKeptLocal, type LocalTasksHere } from '../core/replication/kinds/local-tasks.js'
import type { LedAskOp } from '../core/leader/led-asks-gateway.js'
import { ownerOfApprovalId } from '../core/approvals/approval-owner.js'
import { relayedCallerUnproven } from '../lib/caller-unproven.js'

/**
 * The why (and a route's refusal code) of a call about a task the Mac keeps local: this gate's own
 * refusal, a route's (away-sends.ts, away-triggers.ts), carried to the daemon by local-calls.ts
 * awayReply. The daemon never relays it to the cloud companion (follower-gateway-core.ts settle,
 * which spells it out: it imports nothing).
 */
export const KEPT_LOCAL_CODE = 'task_kept_local'

/**
 * The ops that act on the caller's own task (or its team's board, its own session) when none of
 * the listed arguments names another: their routes ask GET /me or the caller's placement. An
 * empty list: always the caller's own (a task_create is filed under it). Guarded by
 * tests/replica/kept-local-calls.test.ts against the op registry.
 */
export const OWN_TASK_OPS: Readonly<Record<string, readonly string[]>> = {
  task_create: [],
  task_dir: [],
  open_items: ['of'],
  folder_create: ['project'],
  agent_memory_read: ['task'],
  agent_memory_write: ['task'],
  agent_skill_read: ['task'],
  agent_skill_write: ['task'],
  brief_read: ['task'],
  brief_write: ['task'],
  board_get: ['task'],
  board_set: ['task'],
  board_edit: ['task'],
  board_post: ['task'],
  board_post_delete: ['task'],
  board_project_set: ['task'],
  board_remind: ['task'],
  board_lanes_set: ['task'],
  board_card_set: ['task'],
  thread_list: ['task'],
  thread_get: ['task'],
  thread_update: ['task'],
  thread_create: ['task'],
  thread_split: ['task'],
  thread_file: ['task'],
  thread_move: ['task'],
  thread_compact: ['task'],
  thread_parent: ['task'],
  org_get: ['of'],
  org_report: ['of'],
  task_watch: ['for'],
  trigger_create: ['session'],
}

/**
 * The calls that leave the kept-local check while led asks are on (core/approvals/led-asks.ts), each
 * with why it may: exactly the asker ops of an approval (led-asks-gateway.ts LED_ASK_OPS, the four
 * `walnut approve` sends). Each is the caller's own step, never a call about another task, and this
 * server answers none of them: their routes need the leader. Refused here as `task_kept_local` (a
 * working directory or a detail that holds a kept task's id is enough), such a call waited for the
 * Mac alone, though the companion that leads this host holds the kept task and answers an asker
 * with the host view only (led-asks.ts hostViewOf: no title, no context). A row with no reason, or
 * an op that is not an asker op, fails tests/replica/kept-local-calls.test.ts.
 */
export const KEPT_LOCAL_EXEMPT_OPS: Readonly<Record<LedAskOp, string>> = {
  approval_request: 'the caller asks for its own step: this server makes no ask, and the box that leads this host makes it in its own store and answers the host view, which holds nothing of a kept task',
  approval_wait: 'the caller reads its own ask by the wait token it was given: only the store that made the ask can answer, and it answers the host view',
  approval_consume: 'the caller spends its own ask once: only the store that made the ask can spend it, and it checks the asker again there',
  approval_cancel: 'the caller withdraws its own ask: only the store that made the ask can end it, so a refusal here would leave it open on the person\'s devices',
}

/** Whether `call` is one that leaves the kept-local check while led asks are on (local-calls.ts reads the switch only for these). */
export function leavesKeptLocalCheck(call: RelayedCall): boolean {
  return Object.prototype.hasOwnProperty.call(KEPT_LOCAL_EXEMPT_OPS, opOf(call).name)
}

/**
 * A wait, consume or cancel of an ask the box that led this host made (its id's shape,
 * approval-owner.ts): the ask exists there and only that store answers it, so the call leaves the
 * kept-local check whatever the switch says now. The switch turned off stops new asks
 * (`approval_request` is still checked by it); it never leaves an ask already taken with nobody
 * its command can reach. An id that store does not hold is refused there, as any unknown id.
 */
export function namesLedAsk(call: RelayedCall): boolean {
  const { name, args } = opOf(call)
  return name !== 'approval_request' && leavesKeptLocalCheck(call) && ownerOfApprovalId((args as { id?: unknown } | null | undefined)?.id) === 'companion'
}

/**
 * The trigger calls that name one trigger by `id`, each with what it does while the Mac is away when
 * the trigger is a kept-local task's and the caller is a session of that very task (its OWN trigger:
 * kinds/local-tasks.ts isOwnKeptTask). The one table of that rule: the check here, the routes of
 * away-triggers.ts and the docs read it. Named by any other session, each is refused (final), with
 * words that say the trigger is not the caller's. A `trigger_*` op in neither this table nor
 * OTHER_TRIGGER_OPS fails tests/replica/kept-local-calls.test.ts.
 */
export const OWN_TRIGGER_OPS: Readonly<Record<string, string>> = {
  trigger_pause: 'paused in this host\'s own set at once (its check stops running) and journaled as the op record the Mac replays, so the Mac\'s record is paused too',
  trigger_resume: 'armed again in this host\'s own set at once and journaled as the op record the Mac replays; a trigger not paused on this host answers that nothing changed',
  trigger_delete: 'taken out of this host\'s own set at once (it never fires again) and journaled as the op record the Mac replays, which deletes the Mac\'s record once',
  trigger_update: 'the changed trigger runs on this host at once, and only the fields changed are journaled for the Mac to make the same change; a field only the Mac decides is refused for that field',
  trigger_test: 'the check runs once on this host, counted against the trigger\'s own seen items; it writes nothing, so nothing is kept for the Mac',
}

/**
 * Every other trigger op, each with why the own-trigger rule above does not reach it: it names no
 * trigger by id, so what it does for a kept-local task's session is decided elsewhere or needs the Mac.
 */
export const OTHER_TRIGGER_OPS: Readonly<Record<string, string>> = {
  trigger_create: 'names no trigger yet: one for the caller\'s own kept-local task is refused here (OWN_TASK_OPS) and held whole on this host, and the Mac arms it and gives it its id once it is back',
  trigger_list: 'a read of the routines copy with this host\'s triggers over it: a kept-local task\'s trigger is in no list here, so listing them needs the Mac',
  trigger_templates: 'lists the trigger templates plugins offer: it names no trigger and no task',
  trigger_template_check: 'checks the parameters of a template: it names no trigger and makes none',
}

const isTriggerIdOp = (name: string): boolean => Object.prototype.hasOwnProperty.call(OWN_TRIGGER_OPS, name)

/**
 * Whose a trigger named by id is, as this host can tell (away-triggers.ts keptTrigger): no kept-local
 * task's, the caller's own task's, another's, or `unread`: this host keeps a task local and could not
 * read whose the trigger is (the list of its triggers did not answer), which is never "nobody's".
 * Every reader handles the four in a `switch` with no default, so a fifth fails the type check.
 */
export type KeptTrigger = 'no' | 'own' | 'other' | 'unread'

/** The trigger a call names by id, when it is one of OWN_TRIGGER_OPS (local-calls.ts asks whose it is). */
export function triggerIdOf(call: RelayedCall): string | null {
  const { name, args } = opOf(call)
  const id = isTriggerIdOp(name) && args && typeof args === 'object' ? (args as { id?: unknown }).id : undefined
  return typeof id === 'string' && id.trim() ? id.trim() : null
}

/** What a session hears of a kept-local task's trigger that is not its own (away-triggers.ts answers its routes the same). */
export const KEPT_TRIGGER_WORDS = 'that trigger is not this session\'s own: it belongs to a task kept local on your Mac, so this host does not show or change it.'

/** Why, and the words, of a trigger call refused because whose the trigger is could not be read: retryable, nothing was done. */
export const KEPT_TRIGGER_UNREAD_WHY = 'kept_trigger_unread'
export const KEPT_TRIGGER_UNREAD_WORDS = 'this host could not read whose trigger that is (it may belong to a task kept local on your Mac), so nothing was done or changed. Try again in a moment.'
/** How soon the caller may try again. */
export const KEPT_TRIGGER_UNREAD_RETRY_MS = 1_000

/** The messages away-sends.ts holds for the Mac when their target is kept. */
const SEND_OPS = ['task_send', 'session_send']
/** A message's own words: never read as naming a task. */
const SEND_WORDS = new Set(['text', 'title'])

/** Whether `v` (an op's args, walked a few levels down) names a kept task or session. */
function namesKept(v: unknown, here: LocalTasksHere, skip?: ReadonlySet<string>, depth = 0): boolean {
  if (typeof v === 'string') return namesKeptLocal(v, here)
  if (depth >= 3 || !v || typeof v !== 'object') return false
  if (Array.isArray(v)) return v.some((x) => namesKept(x, here, undefined, depth + 1))
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (depth === 0 && skip?.has(k)) continue
    if (namesKept(x, here, undefined, depth + 1)) return true
  }
  return false
}

/** The words a call uses for "my own" (trigger_create's `session: "this"`): not another task. */
const SELF_WORDS = new Set(['this', 'self', 'me'])
const given = (v: unknown): boolean => v !== undefined && v !== null && !(typeof v === 'string' && (!v.trim() || SELF_WORDS.has(v.trim().toLowerCase())))

/** The call's op and arguments (a tool call), or the payload itself (another capability). */
function opOf(call: RelayedCall): { name: string; args: unknown } {
  const p = call.payload as { name?: unknown; args?: unknown } | null
  if (call.capability === 'tools.call' && p && typeof p.name === 'string') return { name: p.name, args: p.args ?? {} }
  return { name: '', args: p?.args ?? p }
}

/** Said of every final refusal: the call left nothing behind, so the caller runs it again later. */
export const NOT_SAVED = 'Nothing was done or saved; run it again once your Mac is back.'

function refusal(call: RelayedCall, about: 'own' | 'task' | 'trigger', final: boolean): Record<string, unknown> {
  const what = about === 'own'
    ? 'this session\'s task is kept local on your Mac, so this host\'s copies leave it out and your Mac answers this call.'
    : about === 'trigger'
      ? KEPT_TRIGGER_WORDS
      : 'that task is kept local on your Mac, so this host keeps no copy of it and your Mac answers this call.'
  // Not final, the daemon relays it to the Mac, which answers it now: nothing to run again.
  const error = final ? `${what} ${NOT_SAVED}` : what
  return { relayId: call.relayId, errorCode: 'needs_leader', error, detail: { why: KEPT_LOCAL_CODE, ...(final ? { final: true } : {}) } }
}

/**
 * A trigger call whose trigger this host could not tell the owner of: not done, and not final. Its
 * code is the retryable one of a call this server could not take (local-calls.ts, too little time),
 * never `needs_leader`: the process manager answers a `needs_leader` that is not final itself, and
 * its own answer would make the very change this refuses.
 */
function unreadRefusal(call: RelayedCall): Record<string, unknown> {
  return { relayId: call.relayId, errorCode: 'hub_unreachable', error: KEPT_TRIGGER_UNREAD_WORDS, detail: { why: KEPT_TRIGGER_UNREAD_WHY, retryAfterMs: KEPT_TRIGGER_UNREAD_RETRY_MS } }
}

/**
 * What the check does with a call naming a trigger by id, by whose the trigger is: 'next' (no
 * kept-local task's: the rest of the check decides), 'runs' (its own, and `ownCaller`: a session of
 * a kept task that its host proved), or its refusal.
 */
function triggerVerdict(call: RelayedCall, whose: KeptTrigger, ownCaller: boolean): 'next' | 'runs' | Record<string, unknown> {
  switch (whose) {
    case 'no': return 'next'
    // Its own trigger: the call's subject is the caller's, and the route decides the rest (OWN_TRIGGER_OPS).
    case 'own': return ownCaller ? 'runs' : refusal(call, 'trigger', true)
    case 'other': return refusal(call, 'trigger', true)
    case 'unread': return unreadRefusal(call)
  }
}

/**
 * The refusal of a call about a task the Mac keeps local, or null (it runs). `online`: a same-host
 * send while the Mac answers. `trigger`: whose the trigger the call names (triggerIdOf) is; the
 * caller's own runs (OWN_TRIGGER_OPS) unless its host could not prove the caller, another kept-local
 * task's is refused, and one this host could not tell the owner of is refused to be tried again,
 * whatever `here` holds (it may be this list that was not read).
 * `ledAsks`: led asks are on in this host's copy of the settings, so an approval's asker ops leave
 * this check (KEPT_LOCAL_EXEMPT_OPS); absent or false, they are checked as every call.
 */
export function keptLocalRefusal(call: RelayedCall, here: LocalTasksHere, online = false, opts: { trigger?: KeptTrigger; ledAsks?: boolean } = {}): Record<string, unknown> | null {
  if (call.capability === 'tools.list') return null
  const { name, args } = opOf(call)
  const whose: KeptTrigger = !online && isTriggerIdOp(name) ? opts.trigger ?? 'no' : 'no'
  // Nothing kept, as far as this host can tell: nothing to protect.
  if (here.tasks.size === 0 && whose !== 'unread') return null
  const byCaller = here.sessions.has(call.callerSid)
  // The Mac answers: a send of the kept task's session, or naming it, is the Mac's, as before.
  if (online) return byCaller || namesKept(args, here) ? refusal(call, byCaller ? 'own' : 'task', false) : null
  if (opts.ledAsks === true && leavesKeptLocalCheck(call)) return null
  // A caller its host could not prove (lib/caller-unproven.ts) only claims the session: never the task's own.
  const verdict = triggerVerdict(call, whose, byCaller && !relayedCallerUnproven(call.payload))
  if (verdict === 'runs') return null
  if (verdict !== 'next') return verdict
  const send = SEND_OPS.includes(name)
  // A message's target is held (away-sends.ts), its words are words: only another field counts.
  if (namesKept(args, here, send ? new Set([...SEND_WORDS, 'to']) : undefined)) return refusal(call, 'task', true)
  const own = OWN_TASK_OPS[name]
  if (!byCaller || !own) return null
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
  return own.some((k) => given(a[k])) ? null : refusal(call, 'own', true)
}
