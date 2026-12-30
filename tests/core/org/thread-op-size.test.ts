/**
 * Guard: loading a thread op stays cheap. Claude Code loads a Walnut tool on demand, so the first
 * call of a thread op in a process pays for its whole definition (title, description and JSON
 * input schema) as context. Until 2026-11-22 each op carried a 5 K copy of the Threads rules that
 * every node already reads in its always-loaded prompt: thread_update loaded 16.0 K (about 4.3K
 * tokens) and ran 1,718 times in 7 days, thread_create 12.7 K, the others 6.8 to 7.6 K. After the
 * cut: thread_update 7.5 K, thread_create 5.1 K, the others 0.8 to 1.7 K.
 *
 * Fails when any thread op's loaded definition grows past its cap: the measured size of the cut
 * text plus a small margin. A rule a node needs belongs in the keepers' prompt (the "Your Threads"
 * paragraph) or, when some keeper's prompt lacks it, once in the op it applies to (thread-rule-places.ts). The ops are read
 * from the registry by their group (op-groups.ts `threads`), so a new thread op is held too.
 */
import { describe, it, expect } from 'vitest'
import { opInputJsonSchema } from '../../../src/ops/index.js'
import { threadOps } from './thread-rule-places.js'

/** Measured 2026-11-22, plus about 150 characters. */
const CAPS: Record<string, number> = {
  thread_update: 7_519 + 150 + 162 + 120 + 25 + 250 + 100 + 125 + 210 + 290 + 330 + 315 + 85, // + 85 for drop_tasks (2026-12-28: the call that takes a task off a card, its whole schema entry); + 315 for request (threads_request_response, 2026-12-25: the agent titles a Request of his, its whole schema entry, bare types: the route checks it); + 330 for left_open (2026-12-24: a merge says what it leaves open, the user lost an unfinished matter with the merged thread's title: its whole schema entry, and when to merge or go under); + 100 for close_why (threads_node_closes_finished, 2026-12-10: its whole schema entry, close's own words cut to pay the rest); 29 arguments (2.0 K of schema alone), the op-only rules (options, source check) and a writer's few rules; + 162 for branch_of and + 120 for branch_name (threads_layers, 2026-12-02: their whole schema entries), + 25 for branch_of saying it is refused while threads_layers is off; ack_answer (threads_reply_is_card, 2026-12-03) fits by shorter words elsewhere, not a higher cap; + 250 for ack_replies (threads_request_view, 2026-12-09: his Acknowledge by reply name is an agent's action too, its whole schema entry, kept to bare types: the route checks each item); + 125 for outdated (threads_organize, 2026-12-14: its whole schema entry); + 210 for tldr and description (threads_explicit_open, 2026-12-18: a thread keeps its own one line and description; the extra tokens are accepted in exchange for a simple, effective design); + 290 for artifacts (threads_requests, 2026-12-20: his design's thread artifacts, its whole schema entry, bare types: the route checks each)
  thread_create: 5_069 + 150 + 29 + 26 + 410 + 210 + 200, // + 210 for into and the list first (2026-12-19: a chat open on a node with open threads lists them and opens nothing, its whole schema entry); + 200 for messages (2026-12-21: his messages of this turn it takes, by number, its whole schema entry); + 410 for the chat form (threads_explicit_open, 2026-12-18: from optional, tldr and description, its one call shape); 18 arguments and the same rules; + 29 for branch_of saying it is refused while threads_layers is off (2026-12-02); + 26 for never as a progress feed (2026-12-11: it left the card-line Threads rules, the op is where the session meets it)
  thread_list: 1_675 + 150,
  thread_get: 1_129 + 150,
  thread_split: 1_199 + 150,
  thread_file: 782 + 150 + 420, // + 420 for separate_reason and the list first (review 2026-12-20 B6: a session's new thread from his words lists the open ones first, its whole schema entry and its words)
  thread_move: 1_341 + 150, // carries THREADS_MOVE_RULE: a task with Threads on reads it nowhere else
}
/** A new thread op: about the size of the small ones. */
const DEFAULT_CAP = 1_800

/** What a tool search loads for one op. */
const loaded = (op: ReturnType<typeof threadOps>[number]): number =>
  op.title.length + op.description.length + JSON.stringify(opInputJsonSchema(op)).length

describe('a thread op loads small', () => {
  it('every thread op in the registry is found', () => {
    const names = threadOps().map((op) => op.name)
    expect(names).toEqual(expect.arrayContaining(['thread_list', 'thread_get', 'thread_update', 'thread_create', 'thread_split', 'thread_file', 'thread_move']))
    for (const name of Object.keys(CAPS)) expect(names, name).toContain(name)
  })

  it('each definition is within its cap', () => {
    const over = threadOps()
      .map((op) => ({ name: op.name, size: loaded(op), cap: CAPS[op.name] ?? DEFAULT_CAP }))
      .filter((o) => o.size > o.cap)
      .map((o) => `${o.name}: ${o.size} > ${o.cap}`)
    expect(over, 'a thread op grew: move a rule every node reads into its prompt, or cut words, before raising a cap').toEqual([])
  })
})
