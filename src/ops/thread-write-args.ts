/**
 * The arguments of a thread op as its route takes them (org-threads.ts thread_create, thread_update).
 * Apart from the ops so a host that holds such a call while the leader is away reads it by the same
 * words (replica/threads-overlay.ts), never by a second reading of them. Pure.
 */
import { olderState } from '../lib/card-line-words.js'
import { dropRetiredInput, type OwnNames } from './arg-renames.js'
import { OwnRefusalError } from './own-refusal.js'

/**
 * Both ops' other name for the card's summary (2026-11-23: thread_create takes it as thread_update does),
 * and the words of a design review, asked for until 2026-12-23: read by nothing now.
 */
export const THREAD_WRITE_NAMES = {
  renamedInput: [{ from: 'summary', to: 'reply' }],
  retiredInput: ['design_review'],
} satisfies OwnNames

/** A thread op's arguments as a session gave them, under the names the op reads them by (executor.ts, arg-hints.ts SUBJECT_NAMES). */
export function threadArgsRead(args: Record<string, unknown>): Record<string, unknown> {
  const { input } = dropRetiredInput(THREAD_WRITE_NAMES, args)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) {
    const own = ['thread', 'threadid'].includes(k.toLowerCase().replace(/[_-]/g, '')) && input.id === undefined
    out[own ? 'id' : k] = v
  }
  return out
}

/** The two facts as the one state the store takes, in the one mapping a card line has. */
function olderStateIn(patch: Record<string, unknown>): void {
  if (patch.state === undefined && patch.needs === undefined) return
  const r = olderState({ state: String(patch.state ?? ''), needs: patch.needs as string | undefined, asks: patch.ask !== undefined || patch.options !== undefined, ends: patch.user_words !== undefined && patch.close !== undefined }, false)
  if ('error' in r) throw new OwnRefusalError('bad_state', r.error, { status: 400 })
  delete patch.needs
  patch.state = r.state
}

/** thread_update's arguments as the patch its route takes: everything but the task and the thread. */
export function patchOfUpdate(args: Record<string, unknown>): Record<string, unknown> {
  const { task: _t, id: _id, ...patch } = args
  if (patch.known === true) patch.known = 'all'
  // Words while the work goes on are his to read unless it says needs "nothing", as on a card line (core/org/reply-said.ts).
  const { state: stands, needs } = patch
  olderStateIn(patch)
  if (['wip', 'snoozed', 'working', 'waiting', 'pending'].includes(String(stands)) && !patch.ask && !patch.options && needs !== 'nothing' && String(patch.reply ?? '').trim()) { patch.news = true; patch.state = stands === 'wip' || stands === 'working' ? 'working' : 'pending' }
  if (patch.state === 'waiting') patch.state = 'pending'
  // The thread's one line is stored as its latest line (core/org/thread-latest-write.ts applyLatest).
  if (patch.tldr !== undefined) { patch.latest = patch.tldr; delete patch.tldr }
  return patch
}

/** thread_create's arguments as the body its route takes: everything but the task. */
export function openOfCreate(args: Record<string, unknown>): Record<string, unknown> {
  const { task: _t, ...open } = args
  olderStateIn(open)
  if (open.state === 'waiting') open.state = 'pending'
  else if (open.state === 'done') open.state = 'answered'
  return open
}
