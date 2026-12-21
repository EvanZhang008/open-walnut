/**
 * Sample calls of every op the daemon holds for the leader (offline-host-core.ts holdWrite), by the
 * way the gateway asks the hold (follower-gateway-core.ts HoldAbout): the guards of
 * tests/replica/away-hold-ratchet.test.ts and tests/providers/offline-host-held-own.test.ts run the
 * real holdWrite with them. Their arguments only need to be held; tests/e2e/held-own-replay-e2e.test.ts
 * replays valid ones through the real server.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Held wherever a final needs_leader reaches the hold: their routes have no away row for any task. */
export const ANY_SAMPLES: Readonly<Record<string, Record<string, unknown>>> = {
  usage_watch: { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch' },
  agent_skill_write: { name: 'release-notes', description: 'How the release notes are written', content: '# Release notes\nSteps.' },
  brief_write: { content: 'The brief.' },
  board_post_delete: { thread: 'general', id: 'bm-0001' },
  board_remind: { target: 'general', at: '2026-12-09T09:00:00Z' },
  board_lanes_set: { lanes: [{ name: 'Now', kind: 'active' }, { name: 'Done', kind: 'done' }] },
  board_card_set: { card: 'mtaskbbb-0002', lane: 'Now' },
  thread_create: { title: 'Pick a name', text: 'Which name?', from: 'task' },
  thread_update: { id: 'th-abcdef', state: 'working' },
  thread_split: { id: 'th-abcdef', message: 'tm-abcdef' },
  thread_file: { text: 'Filed note' },
  thread_move: { id: 'th-abcdef', to: 'mtaskbbb-0002' },
  thread_parent: { name: 'Release' },
  org_report: { at: '8h' },
  task_watch: { id: 'mtaskbbb-0002', every: '1h' },
}

/**
 * Asks of a person, held as a note of their step (offline-host-core.ts holdAwayAsk), only when the
 * daemon saw the asking process inside its session: their payload carries its caller proof
 * (ASK_PROOF, beside the args as the daemon writes it), and without it they are not held.
 */
export const ASK_SAMPLES: Readonly<Record<string, Record<string, unknown>>> = {
  approval_request: { what: 'Push release 2.4 to origin', command: 'git push', cwd: '/work/marina', why: 'ship the docs fix' },
}
export const ASK_PROOF = { v: 1, verified: true, pid: 4242 } as const
/** The payload of a held call of `name`: an ask's carries the daemon's caller proof. */
export const heldPayload = (name: string, args: Record<string, unknown>, callId: string): Record<string, unknown> =>
  ({ name, args: JSON.parse(JSON.stringify(args)), callId, ...(Object.hasOwn(ASK_SAMPLES, name) ? { callerProof: { ...ASK_PROOF } } : {}) })

/** Held only as a kept-local refusal: for any other task they are answered or journaled on the host. */
export const KEPT_LOCAL_ONLY_SAMPLES: Readonly<Record<string, Record<string, unknown>>> = {
  trigger_create: { run: 'true', prompt: 'p', description: 'd', every: '5m' },
  board_set: { html: '<p>Board</p>' },
  board_edit: { edits: [{ old: 'Board', new: 'Plan' }] },
  board_post: { thread: 'general', text: 'Done' },
  board_project_set: { id: 'release', title: 'Release', status: 'wip' },
  agent_memory_write: { content: 'land tonight' },
}

/**
 * The calls of a `host` row this host's server refuses for want of a leader that the daemon holds
 * when the companion took nothing (away-op-decisions.ts `companionPart` held): a task note's append
 * anywhere (held-own-task), a MEMORY.md replace only then (held-op).
 */
export const HELD_PART_SAMPLES: Readonly<Record<string, Record<string, unknown>>> = {
  task_note_write: { id: 'mtaskbbb-0002', mode: 'append', content: '- [DONE] the release notes shipped' },
  agent_memory_write: { mode: 'replace', content: '# Memory\nLand tonight.' },
}

/**
 * The calls of each op the daemon holds that only read, or write nothing (their answer is their
 * whole point): never held, however the hold is asked (offline-host-core.ts HELD_CALL_WRITES). An
 * op with no read form says so with []. Every op the daemon holds has an entry (the hold ratchet).
 */
export const READ_SAMPLES: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>> = {
  task_send: [],
  session_send: [],
  agent_memory_write: [],
  usage_watch: [{ action: 'list' }, { action: 'get' }, { action: 'help' }, { action: 'report' }],
  trigger_create: [],
  agent_skill_write: [{ name: 'release-notes' }, { name: 'release-notes', scope: 'org' }, { name: 'release-notes', task_id: 'mtaskaaa-0001' }],
  brief_write: [{}, { task: 'mtaskaaa-0001' }, { task_id: 'mtaskaaa-0001' }],
  board_post_delete: [],
  board_remind: [],
  board_lanes_set: [],
  board_card_set: [{ card: 'mtaskbbb-0002' }],
  thread_create: [],
  // Its id under any name the op reads (src/ops/arg-hints.ts), and the node it is on: nothing to write.
  thread_update: [
    { id: 'th-abcdef' }, { id: 'th-abcdef', task: 'mtaskaaa-0001' }, { threadId: 'th-abcdef' }, { thread: 'th-abcdef' },
    { thread_id: 'th-abcdef' }, { id: 'th-abcdef', task_id: 'mtaskaaa-0001' },
    // Case, `_` and `-` aside, as the executor reads a key (round 3 review).
    { ThreadId: 'th-abcdef' }, { 'thread-id': 'th-abcdef' }, { id: 'th-abcdef', TaskId: 'mtaskaaa-0001' }, { id: 'th-abcdef', 'task-id': 'mtaskaaa-0001' },
  ],
  thread_split: [],
  thread_file: [],
  thread_move: [],
  thread_parent: [],
  org_report: [{}, { of: 'mtaskaaa-0001', since: '12h' }],
  task_watch: [{ id: 'mtaskbbb-0002' }],
  board_set: [],
  board_edit: [],
  board_post: [],
  board_project_set: [{ id: 'release' }],
  // Saying nothing it asks for: the op refuses it, nothing to keep.
  approval_request: [{}, { what: '   ' }, { command: 'git push' }],
  // Not reads, but never held: a replace is answered on the host, and one it refuses stands; an empty entry the op refuses.
  task_note_write: [
    { id: 'mtaskbbb-0002', content: '# Plan\nShip it.' }, { id: 'mtaskbbb-0002', mode: 'replace', content: '# Plan\nShip it.' },
    { id: 'mtaskbbb-0002', mode: 'append', content: '   ' }, { id: 'mtaskbbb-0002', mode: 'append' },
  ],
}

/**
 * Writes under another name the op's executor reads as its key (its renamedInput, src/ops/arg-hints.ts):
 * held like the declared form (round 2 review: `agent_skill_write {name, text}` was refused as a read).
 * Each is held as a kept-local refusal, which every op here is held for.
 */
export const ALIAS_WRITE_SAMPLES: ReadonlyArray<{ name: string; args: Record<string, unknown> }> = [
  { name: 'agent_skill_write', args: { name: 'release-notes', text: '# Release notes' } },
  { name: 'agent_skill_write', args: { name: 'release-notes', description: 'How', text: '# Release notes' } },
  { name: 'agent_memory_write', args: { text: 'land tonight' } },
  { name: 'thread_update', args: { threadId: 'th-abcdef', state: 'working' } },
  { name: 'thread_update', args: { thread: 'th-abcdef', summary: 'Checked' } },
  { name: 'brief_write', args: { task_id: 'mtaskaaa-0001', content: 'The brief.' } },
  { name: 'board_card_set', args: { task_id: 'mtaskaaa-0001', card: 'mtaskbbb-0002', summary: 'Waits' } },
  // A spelling of the declared key, case, `_` and `-` aside, as the executor reads it (round 3 review).
  { name: 'board_card_set', args: { card: 'mtaskbbb-0002', waitingOn: 'the build' } },
  { name: 'board_card_set', args: { card: 'mtaskbbb-0002', Summary: 'Waits' } },
  { name: 'agent_skill_write', args: { name: 'release-notes', Content: '# Release notes' } },
  { name: 'agent_skill_write', args: { name: 'release-notes', Description: 'How' } },
  { name: 'brief_write', args: { Content: 'The brief.' } },
  { name: 'task_watch', args: { id: 'mtaskbbb-0002', Every: '2h' } },
  { name: 'org_report', args: { Send: true } },
  { name: 'org_report', args: { At: '2h' } },
  { name: 'board_project_set', args: { id: 'release', Title: 'Release' } },
  { name: 'thread_update', args: { threadID: 'th-abcdef', state: 'working' } },
  { name: 'usage_watch', args: { Action: 'exempt', kind: 'docs', reason: 'Docs only' } },
  { name: 'task_note_write', args: { id: 'mtaskbbb-0002', mode: 'append', note: '- [DONE] the build passed' } },
]

/** The ops a held-own-task leader takes beyond held-setup (MAC_DRAINS `held-own-task`). */
export const OWN_TASK_HELD = [...Object.keys(ANY_SAMPLES).filter((n) => n !== 'usage_watch'), ...['board_set', 'board_edit', 'board_post', 'board_project_set', 'task_note_write']]

const ROOT = path.resolve(__dirname, '../..')

/** The ops the daemon holds, read from offline-host-core.ts (its HELD_WHEN table's keys). */
export function daemonHeldOps(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/providers/offline-host-core.ts'), 'utf8')
  const m = src.match(/const HELD_WHEN[^=]*= \{([\s\S]*?)\n {2}\}/)
  if (!m) throw new Error('offline-host-core.ts: no HELD_WHEN table')
  return [...m[1]!.matchAll(/^ {4}([a-z_]+): \{/gm)].map((x) => x[1]!)
}

/** The ops the leader replays as held (offline-handover.ts HELD_OPS). */
export function leaderHeldOps(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/offline-handover.ts'), 'utf8')
  const m = src.match(/const HELD_OPS[^=]*= new Set\(\[([^\]]*)\]\)/)
  if (!m) throw new Error('offline-handover.ts: no HELD_OPS')
  return [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!)
}
