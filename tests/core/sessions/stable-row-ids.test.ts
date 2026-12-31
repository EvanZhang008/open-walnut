/**
 * A new event never goes out under the CLI uuid of a line that already ran.
 *
 * A caller id means "the same send again" to the queue: a row that already ran hands its line uuid
 * to the next row with that id (enqueueMessage, settledLineUuid), and Claude Code skips a uuid it
 * already saw. 2026-11-20: a change's "3 checks failed" was told again seven hours later under the
 * same content-hash id, and Claude Code skipped it (parked as "not acknowledged"); the same reuse
 * dropped other watch news silently. News that can recur uses sessions/event-rows.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stable-row-ids'))
vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/session-message-queue.js')>()
  // The watcher's send without the server around it: the row lands in the real queue.
  return { ...real, sendMessageToSession: vi.fn((sid: string, text: string, opts?: { messageId?: string }) => real.enqueueMessage(sid, text, { id: opts?.messageId })) }
})

import { enqueueMessage, getQueue, markProcessing, parkIfQueued, removeTaken, resetCache, settledLineUuid } from '../../../src/core/session-message-queue.js'
import { resetLineCarriesForTesting } from '../../../src/providers/batch-uuid.js'
import { eventRowId, isEventRowOf, queuedEventRow, wakeKeyOfRowId, wakeKey, wakeRowId } from '../../../src/core/sessions/event-rows.js'
import { sendTaskNews } from '../../../src/core/task-news.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const SID = 'stable-row-ids-session'
const KEY = 'change-watch-0123456789abcdef'
const NEWS = '<walnut-message kind="trigger">CR-1001 3 checks failed</walnut-message>'

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  resetLineCarriesForTesting()
})

afterEach(async () => {
  resetCache()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** Write the session's pending rows as one line, then settle it as run; returns the line's uuid. */
async function runLine(): Promise<string> {
  const batch = await markProcessing(SID)
  expect(batch).toHaveLength(1)
  await removeTaken(SID, batch.map((m) => m.id))
  return batch[0].lineUuid!
}

describe('news that can recur', () => {
  it('the same news told again after it ran goes out under a new id and a new uuid', async () => {
    const uuids: string[] = []
    for (let round = 0; round < 3; round++) {
      await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
      const rows = await getQueue(SID)
      expect(rows).toHaveLength(1)
      expect(isEventRowOf(rows[0].id, KEY)).toBe(true)
      // Nothing was inherited: the row was never written before.
      expect(rows[0].lineUuid).toBeUndefined()
      uuids.push(await runLine())
    }
    expect(new Set(uuids).size).toBe(3)
  })

  it('news still waiting in the queue is not queued twice; news after a written line is new', async () => {
    await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
    await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
    expect(await getQueue(SID)).toHaveLength(1)
    // Written into the CLI, not answered yet: news told after it (a new revision failing again
    // within the same turn) is new news, with its own row and uuid.
    const [written] = await markProcessing(SID)
    await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
    const rows = await getQueue(SID)
    expect(rows).toHaveLength(2)
    expect(rows[1].id).not.toBe(written.id)
    expect(rows[1].lineUuid).toBeUndefined()
  })

  it('news parked as failed does not hold back the next telling', async () => {
    await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
    const [row] = await getQueue(SID)
    await parkIfQueued([row], 'Claude Code did not acknowledge this message.', { freshLine: true })
    expect(await queuedEventRow(SID, KEY)).toBeUndefined()
    await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
    const rows = await getQueue(SID)
    expect(rows.map((m) => m.status)).toEqual(['parked', 'pending'])
    expect(rows[1].id).not.toBe(row.id)
  })

  it('news Walnut holds itself (a task move, the running turn) still counts as waiting', async () => {
    const { MOVE_HELD_REASON } = await import('../../../src/core/sessions/engine-switch-io.js')
    await enqueueMessage(SID, NEWS, { id: eventRowId(KEY), heldReason: MOVE_HELD_REASON })
    await sendTaskNews('change-watch', SID, NEWS, 'task-1', KEY)
    expect(await getQueue(SID)).toHaveLength(1)
  })

  it('a row an older Walnut queued under the bare key counts as that news', async () => {
    await enqueueMessage(SID, NEWS, { id: KEY })
    expect((await queuedEventRow(SID, KEY))?.id).toBe(KEY)
    await markProcessing(SID)
    // Written: no longer news waiting to go.
    expect(await queuedEventRow(SID, KEY)).toBeUndefined()
    // A key that only shares a prefix is another news.
    expect(await queuedEventRow(SID, `${KEY}0`)).toBeUndefined()
  })

  it('event ids never repeat, while a caller id is the same send again by design', async () => {
    expect(eventRowId(KEY)).not.toBe(eventRowId(KEY))
    // The hazard event-rows.ts exists for: a resend id inherits the executed line's uuid.
    await enqueueMessage(SID, NEWS, { id: 'qm-resend-1' })
    const first = await runLine()
    expect(await settledLineUuid('qm-resend-1')).toBe(first)
    const again = await enqueueMessage(SID, NEWS, { id: 'qm-resend-1' })
    expect(again.lineUuid).toBe(first)
  })
})

describe('an automated wake of one subject (wakeRowId)', () => {
  const WAKE = wakeKey('usage-limit', SID, '2026-12-14T03:00:00.000Z')

  it('the same subject is the same key; another subject is another key; the ids are queue ids the routes take', () => {
    expect(wakeKey('usage-limit', SID, '2026-12-14T03:00:00.000Z')).toBe(WAKE)
    expect(wakeKey('usage-limit', SID, '2026-12-14T04:00:00.000Z')).not.toBe(WAKE)
    expect(wakeKey('endpoint', SID, '2026-12-14T03:00:00.000Z')).not.toBe(WAKE)
    // The longest kind in use, with a uuid behind it: what messages-v1 and session-controls accept.
    for (const kind of ['needs-recheck', 'router-wake', 'recover']) expect(eventRowId(wakeKey(kind, SID, 'x'.repeat(500)))).toMatch(/^qm-[A-Za-z0-9-]{1,64}$/)
  })

  it('a wake sent again while the first is still queued is one row (2026-12-14: 6 copies on a sleeping host)', async () => {
    const first = await wakeRowId(SID, WAKE)
    await enqueueMessage(SID, NEWS, { id: first })
    const again = await wakeRowId(SID, WAKE)
    expect(again).toBe(first)
    await enqueueMessage(SID, NEWS, { id: again })
    expect(await getQueue(SID)).toHaveLength(1)
  })

  it('a wake after the first ran is a new row with a new uuid, never the line the CLI already ran', async () => {
    const first = await wakeRowId(SID, WAKE)
    await enqueueMessage(SID, NEWS, { id: first })
    const ran = await runLine()
    const next = await wakeRowId(SID, WAKE)
    expect(next).not.toBe(first)
    const row = await enqueueMessage(SID, NEWS, { id: next })
    expect(row.lineUuid).toBeUndefined()
    expect(await runLine()).not.toBe(ran)
  })

  it('two looks that both missed the row (a race, or a host queue given its leader\'s row) still store one: the queue collapses under its lock', async () => {
    await enqueueMessage(SID, NEWS, { id: eventRowId(WAKE) })
    const second = await enqueueMessage(SID, NEWS, { id: eventRowId(WAKE) })
    expect(await getQueue(SID)).toHaveLength(1)
    expect(second.id).toBe((await getQueue(SID))[0]!.id)
    expect(wakeKeyOfRowId(second.id)).toBe(WAKE)
    // A topic wake carries new posts each time: never folded onto the last one.
    const topic = wakeKey('topic', 'topic-1', 'member-1')
    expect(wakeKeyOfRowId(eventRowId(topic))).toBeNull()
    // The router's own tail (a hash of its items and a nonce) is a wake's too.
    expect(wakeKeyOfRowId(`${wakeKey('router-wake', 'task-1')}-${'a'.repeat(32)}`)).toBe(wakeKey('router-wake', 'task-1'))
    // Any other id is not a wake's.
    expect(wakeKeyOfRowId('qm-1797214176149-l7bl2o')).toBeNull()
    expect(wakeKeyOfRowId(WAKE)).toBeNull()
  })

  it('a wake of another subject is not held by one still queued', async () => {
    await enqueueMessage(SID, NEWS, { id: await wakeRowId(SID, WAKE) })
    const other = wakeKey('usage-limit', SID, '2026-12-14T04:00:00.000Z')
    await enqueueMessage(SID, NEWS, { id: await wakeRowId(SID, other) })
    expect(await getQueue(SID)).toHaveLength(2)
  })
})

// ── Ratchet: every caller that names its own queue row id says why that id never recurs ──
//
// Enumerated from the source: each call of a queue entry point whose arguments carry a
// `messageId` or an `id`. A new one fails here until it is listed with its kind:
//   resend   the id names the SAME send again (a client's retry, a replay after a restart):
//            inheriting the executed line's uuid is the point, so Claude Code runs it once;
//   unique   a fresh part per event (randomUUID, a time, a nonce);
//   event    news that can recur: the id comes from eventRowId (sessions/event-rows.ts);
//   forward  passes its own caller's id on (that caller is listed or generates none).
// A stable key (a content hash, a fixed key per task or child) for news that can happen again
// is never a row id: it goes through eventRowId.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
// The queue's entry points, task_send's, and the injected send of the recovery loops.
const ENTRY = /\b(sendMessageToSession|enqueueMessage|deliverToSession|performSessionSend|deps\.send)\s*\(/g

const CALLERS: Record<string, { kind: 'resend' | 'unique' | 'event' | 'forward'; why: string }> = {
  'src/core/sessions/queued-start-words.ts': 'one id per queued start (its task and when it was queued): the same words again, never news',
  'src/core/sessions/task-session-claim.ts': 'the caller\'s id passed on (queued-start-words.ts)',
  'src/core/session-message-queue.ts': { kind: 'forward', why: 'sendMessageToSession hands its caller id to enqueueMessage' },
  'src/core/sessions/session-send-core.ts': { kind: 'forward', why: 'task_send and peer replies: the caller id for a retry, else a generated one' },
  'src/core/task-news.ts': { kind: 'event', why: 'watch news (changes, pull requests) told again later is a new event' },
  'src/core/sessions/subtask-notices.ts': { kind: 'event', why: "a child's stop, block or wait can happen again" },
  'src/core/task-dir-size-notice.ts': { kind: 'event', why: 'the size notice of one task, onto the one still queued, else new (tds-<task>-<time> names the round only)' },
  'src/core/routines/trigger-health.ts': { kind: 'event', why: 'the same notice of one trigger, onto the one still queued, else new' },
  'src/core/hosts/host-exec-stale-reads.ts': { kind: 'event', why: 'the stale-read notice of one job, onto the one still queued, else new' },
  'src/core/sessions/missing-walnut-tool.ts': { kind: 'event', why: 'the notice about one missing tool, onto the one still queued, else new' },
  'src/core/org/thread-reply.ts': { kind: 'unique', why: 'qm-reply-<uuid>' },
  'src/core/sessions/engine-switch.ts': { kind: 'resend', why: 'qm-<switch or pick id> with onceById: the words a switch held go to the session once, however often a restart sends them again' },
  'src/core/task-wait-until.ts': { kind: 'resend', why: 'qm-wait-until-<task>-<clock> with onceById: one clock is one wake, ever; a sweep after a restart meets the row still queued or the id taken' },
  'src/core/pods/sessions-back.ts': { kind: 'unique', why: 'qm-pod-back-<session>-<time of the loss> with onceById: the next loss has its own time' },
  'src/core/router/wake.ts': { kind: 'unique', why: "a fresh nonce per wake under the router task's key, or the id of its wake still queued" },
  'src/core/sessions/idle-compaction.ts': { kind: 'unique', why: 'idle-compact-<uuid>' },
  'src/core/sessions/held-notices-sweep.ts': { kind: 'unique', why: 'qm-quiet-kept-held-notes-<uuid>: one line of held quiet notes' },
  'src/core/sessions/context-full-recovery.ts': { kind: 'unique', why: 'context-compact-<uuid>, qm-context-resend-<uuid>' },
  'src/core/sessions/safeguard-switch.ts': { kind: 'unique', why: 'qm-safeguard-switch-<uuid>' },
  'src/core/session-auto-recover.ts': { kind: 'event', why: "qm-recover-<session key>-<uuid>: a resume of the session, onto the one still queued, else new; or the released row it sends again" },
  'src/core/sessions/usage-limit-wait.ts': { kind: 'event', why: "Walnut's continue of one usage-limit wait, onto the one still queued, else new" },
  'src/core/sessions/endpoint-wait.ts': { kind: 'event', why: 'a continue of one endpoint wait, onto the one still queued, else new' },
  'src/core/sessions/needs-recheck.ts': { kind: 'event', why: 'a re-check of one ask, onto the one still queued, else new' },
  'src/core/sessions/brief-refresh.ts': { kind: 'event', why: "a refresh of one node's Brief, onto the one still queued, else new" },
  'src/core/sessions/machine-wake.ts': { kind: 'event', why: 'a wake for a report that waits on the machine, onto the one still queued, else new' },
  'src/core/sessions/nothing-wakes.ts': { kind: 'event', why: 'the note about one report, onto the one still queued, else new' },
  'src/core/topics/topic-delivery.ts': { kind: 'event', why: "a member's topic wake: always a new row under the member's key, which holds the next wake back while it waits" },
  'src/core/usage-watch/runtime.ts': { kind: 'resend', why: 'qm-usage-<note row id>: one batched note (or one watch verdict) to one task, once; a retry of that row is the same note' },
  'src/core/router/service.ts': { kind: 'resend', why: 'qm-route-<hash of area, item and task>: one external item to one task, once' },
  'src/core/org/thread-recheck.ts': { kind: 'resend', why: "the id of an ended snooze's note (thread-snooze-wake.ts snoozeWakeId: its threads and the times they waited for) with onceById: one end is one wake, and a retry is the same note" },
  'src/core/org/direction-notice.ts': { kind: 'resend', why: 'qm-dir-<hash of the delivered message id and the leader>: one notice per message, once; a drain replaying that delivery is the same notice' },
  'src/web/routes/messages-v1.ts': { kind: 'forward', why: "task_send's own messageId, for its retry" },
  'src/core/subagents/registry.ts': { kind: 'resend', why: 'one id per turn of a run; told again only after a restart' },
  'src/core/routines/executors/session.ts': { kind: 'resend', why: 'qm-routine-<hash of job and slot>: one scheduled slot to its session, once (a rerun of the same slot after a restart meets the stored row); or a trigger fire\'s id (fireMessageId: trigger, epoch, the batch\'s seqs), the same on a resend after a lost ack' },
  'src/core/human-inbox/letter-ops.ts': { kind: 'resend', why: "an inbox item's action, run once by the item ledger" },
  'src/core/org/lead-waits.ts': { kind: 'resend', why: 'one id per set of waits (task and phase time), told once' },
  'src/core/sessions/reply-outbox.ts': { kind: 'resend', why: 'an owed reply replayed after a restart' },
  'src/core/sessions/background-work-wake.ts': { kind: 'resend', why: 'one id per journal record version, re-read after a restart' },
  'src/core/sessions/lane-turn.ts': { kind: 'resend', why: "the chat client's own message id, kept on its retry" },
  'src/core/transfer/fetch-left-work.ts': { kind: 'resend', why: 'qm-left-<move id>, on the record before it is told: what one move left behind comes once, and a restart tells it again under the same id' },
  'src/core/sessions/engine-switch-resume.ts': { kind: 'resend', why: 'one id per engine switch' },
  'src/web/routes/session-send-v1.ts': { kind: 'resend', why: "the phone's message id, kept on its retry; with none, a fresh rowId as the console's" },
  'src/web/routes/session-chat.ts': { kind: 'unique', why: "the console's chat send: a fresh qm-<time>-<random> that prepareHintedSend filed his message under (rowId)" },
  'src/web/routes/quick-input-v1.ts': { kind: 'unique', why: 'the quick input: a fresh qm-<time>-<random> that prepareHintedSend filed his message under (rowId)' },
  'src/providers/daemon-connection.ts': { kind: 'resend', why: 'a phone message the companion relayed' },
  'src/core/boards/board-delivery.ts': { kind: 'resend', why: "a Board choice's prompt delivered for a phone message the companion relayed, under that relay's id (sessions/relayed-row.ts): the same send again" },
  'src/core/org/follow-up-answer.ts': { kind: 'resend', why: "<send id>-answered: one quiet note for one drained send's answer, the same on a redrain" },
  'src/providers/claude-code-session.ts': { kind: 'resend', why: "a session's carried first line" },
  'src/providers/follower-trigger-delivery-core.ts': { kind: 'forward', why: "a trigger fire's own message id (fireMessageId), handed to the host's server that delivers it" },
  'src/core/sessions/handed-holds-back.ts': { kind: 'forward', why: "a leader queues the held lines its host kept for a session it took back under the row ids they had (QueuedLine.id), once: an id it recorded or holds is not queued again" },
  'src/core/sessions/handed-holds.ts': { kind: 'forward', why: "a host that runs its sessions queues the lines its leader queued under the leader's own row ids (host-api.ts SendBody.queued), held ones under their hold" },
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sourceFiles(p) : e.name.endsWith('.ts') ? [p] : []
  })
}

/** The text of a call's argument list, from its `(`, skipping strings and comments (an
 *  apostrophe in a comment is no quote: "the send's own line" once ran the slice past the call). */
function callArgs(src: string, open: number): string {
  let depth = 0
  let quote: string | null = null
  for (let j = open; j < src.length; j++) {
    const c = src[j]
    if (quote) { if (c === '\\') j++; else if (c === quote) quote = null; continue }
    if (c === '/' && src[j + 1] === '/') { const end = src.indexOf('\n', j); j = end < 0 ? src.length : end; continue }
    if (c === '/' && src[j + 1] === '*') { const end = src.indexOf('*/', j + 2); j = end < 0 ? src.length : end + 1; continue }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return src.slice(open, j + 1)
  }
  return src.slice(open)
}

function callersNamingIds(): Map<string, number[]> {
  const found = new Map<string, number[]>()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(ENTRY)) {
      if (/function\s+$/.test(src.slice(Math.max(0, m.index! - 20), m.index))) continue
      const args = callArgs(src, m.index! + m[0].length - 1)
      if (!/\bmessageId\b|[{,]\s*id\s*:/.test(args)) continue
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      found.set(rel, [...(found.get(rel) ?? []), src.slice(0, m.index).split('\n').length])
    }
  }
  return found
}

describe('callers that name their own queue row id', () => {
  const found = callersNamingIds()

  it('every one is listed with why its id never names a new event twice', () => {
    const unlisted = [...found.keys()].filter((f) => !CALLERS[f]).map((f) => `${f}:${found.get(f)!.join(',')}`)
    expect(unlisted, 'a new caller passes its own row id: list it in CALLERS, and use eventRowId for news that can recur').toEqual([])
    expect(Object.keys(CALLERS).filter((f) => !found.has(f)), 'a listed caller no longer names an id: drop it').toEqual([])
  })

  it('news that can recur gets its row id from eventRowId (or wakeRowId, which falls back to it)', () => {
    for (const [file, { kind }] of Object.entries(CALLERS)) {
      if (kind === 'event') expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(/\b(eventRowId|wakeRowId)\(/)
    }
  })
})
