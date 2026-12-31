/**
 * Every sender of a session message says how the same wake is kept from stacking.
 *
 * 2026-12-14: one task's wait_until wake reached a host asleep for 7 hours as 6 copies. Its once
 * mark lived in memory, every server restart swept the clock again, and the task stayed WAITING
 * because the session never took the first row. An audit of every sender then found ten more
 * automated wakes (a timer, a sweep, a boot scan: nobody behind them) that queued the same wake
 * beside a copy not yet taken.
 *
 * The rule: an automated wake of one subject goes under an id the queue can collapse on
 * (sessions/event-rows.ts wakeRowId, or onceById for a wake that may run only once ever), or it is
 * kept once by a mark on disk this list names. A person's own words, and a layer that forwards its
 * caller's id, are their own kinds. A new file that sends must be put here, under its kind, before
 * this test passes; a 'wake-row' entry must still use its id.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import path from 'node:path'
import { loadSources, type SourceSet } from '../../helpers/source-files.js'

type Kind =
  /** An automated wake of one subject: its send collapses onto the row of that subject still queued. */
  | { kind: 'wake-row'; uses: RegExp }
  /** Kept once by a mark on disk (or a stable id of its own), read before the send. */
  | { kind: 'once'; why: string }
  /** A person's own words or click, or relaying them. */
  | { kind: 'person' }
  /** A layer that forwards its caller's send and messageId. */
  | { kind: 'passthrough' }

const WAKE_ROW = /\bwakeRowId\(|\bonceById: true|\bqueuedEventRow\(/

const SENDERS: Record<string, Kind> = {
  'src/core/sessions/voice-aside.ts': { kind: 'once', why: 'one note for one voice message of the person, asked one at a time a session; never repeated by a clock' },
  // Automated wakes, each with the id it collapses on.
  'src/core/task-wait-until.ts': { kind: 'wake-row', uses: /waitWakeMessageId\(/ },
  'src/core/sessions/usage-limit-wait.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/endpoint-wait.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/needs-recheck.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/brief-refresh.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/machine-wake.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/nothing-wakes.ts': { kind: 'wake-row', uses: WAKE_ROW },
  // What a pod's session is told after a loss: one id per session and loss, once ever.
  'src/core/pods/sessions-back.ts': { kind: 'wake-row', uses: /\bonceById: true/ },
  'src/core/sessions/auto-recover-env.ts': { kind: 'passthrough' },
  'src/core/router/wake.ts': { kind: 'wake-row', uses: WAKE_ROW },
  // Each wake a new row (its lines move readUpto); one still queued holds the next back (topic-turn-live.ts).
  'src/core/topics/topic-delivery.ts': { kind: 'wake-row', uses: /\btopicWakeQueued\(/ },

  // Kept once otherwise.
  'src/core/org/thread-recheck.ts': { kind: 'once', why: 'per-thread recheck {since, at, pending} in the threads file; since moves only on a write' },
  'src/core/sessions/user-asks.ts': { kind: 'once', why: 'ask.wokenAt on disk, written before the send and never cleared' },
  'src/core/session-auto-continue.ts': { kind: 'once', why: 'needs a fresh error result, which means the earlier continue ran; its timer is dropped by a restart' },
  'src/core/status-consistency.ts': { kind: 'once', why: 'status-check-told.json keyed by task and phase_changed_at, written before the send' },
  'src/core/approvals/tell-asker.ts': { kind: 'once', why: 'askerToldAt / held-asks toldAt on disk, marked before the send' },
  'src/core/sessions/matter-news.ts': { kind: 'once', why: 'task.matter_news on disk, one entry per ask and reporter' },
  'src/core/sessions/card-answered.ts': { kind: 'once', why: 'the first note, and the ones about a letter (letter-answered.ts): decision_owner.told_at on the task report, then his own answer after one a task gave, once more: task.letter_follows, the letter taken off; a later one: task.card_follows[].at, the newest word told, the follow taken off by a last one, or marked quiet by the one that says nobody asks there any more. Each written under the task lock before the send, taken back when it fails' },
  'src/core/sessions/standing-asks.ts': { kind: 'once', why: 'task.standing_asks on disk: one entry per pair of places, and its ended mark for the note that the place stopped asking, each written before the send' },
  'src/core/org/organize/ask.ts': { kind: 'once', why: 'sent at a press of the Organize key, never by a timer: each card asked and each run id are kept on disk (organize/stale-record.ts), read before the send, so a card asked within the hour is not asked again and the same run id sends nothing new' },
  'src/core/sessions/safeguard-switch.ts': { kind: 'once', why: 'needs a new refused-turn result; switchingAt removed in the same state write' },
  'src/core/sessions/context-full-recovery.ts': { kind: 'once', why: 'contextRecovery state on disk; a boot never resends /compact' },
  'src/core/routines/executors/session.ts': { kind: 'once', why: 'routine run ids per slot, trigger fires with onceById' },
  'src/core/health-monitor/fix-task.ts': { kind: 'once', why: "the alert episode's actions saved with the monitor state" },
  'src/core/routines/executors/watcher.ts': { kind: 'once', why: 'acted[key] on disk for 90 days' },
  'src/core/sessions/ask-answer.ts': { kind: 'once', why: 'the edge of user_status on disk; only to a live session' },
  'src/core/sessions/idle-compaction.ts': { kind: 'once', why: 'idleCompaction.sentAt on disk; skipped with a non-empty queue' },
  'src/core/sessions/held-notices-sweep.ts': { kind: 'once', why: 'notes taken out of the hold on disk before the send, then marked told' },
  'src/core/task-news.ts': { kind: 'once', why: 'queuedEventRow by the news key: news told again collapses onto the row still queued' },
  'src/core/sessions/background-work-wake.ts': { kind: 'once', why: 'qm-bgend-<runtimeId>-<v>, a stable id from the saved journal' },
  'src/core/usage-watch/runtime.ts': { kind: 'once', why: 'qm-usage-<rowId> and state=sent in sqlite' },
  'src/core/sessions/ack-on-person.ts': { kind: 'once', why: 'taken in the same tick; a restart forgets it and sends nothing' },
  'src/core/hooks/actions.ts': { kind: 'once', why: "the user's own hook, once per bus event; a late replay is dropped unless the hook asks for it" },

  // A person's own words or click.
  'src/core/sessions/side-thread-manager.ts': { kind: 'person' },
  'src/core/sessions/session-lifecycle.ts': { kind: 'person' },
  'src/providers/daemon-connection.ts': { kind: 'person' },
  'src/web/routes/session-chat.ts': { kind: 'person' },
  'src/web/routes/session-send-v1.ts': { kind: 'person' },
  'src/web/routes/quick-input-v1.ts': { kind: 'person' },
  'src/core/sessions/session-extras.ts': { kind: 'person' },
  'src/core/human-inbox/letter-ops.ts': { kind: 'person' },
  'src/core/org/thread-reply.ts': { kind: 'person' },
  'src/core/org/thread-follow.ts': { kind: 'person' },
  'src/core/sessions/engine-switch-resume.ts': { kind: 'person' },
  'src/core/sessions/engine-switch.ts': { kind: 'person' },
  'src/core/sessions/delivery-stuck.ts': { kind: 'person' },
  'src/core/sessions/ask-withdraw.ts': { kind: 'person' },
  'src/core/browser-control/sign-in-late.ts': { kind: 'person' },

  // Through deliverToSession or enqueueMessage (the queue's other doors).
  'src/core/routines/trigger-health.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/hosts/host-exec-stale-reads.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/missing-walnut-tool.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/task-dir-size-notice.ts': { kind: 'wake-row', uses: WAKE_ROW },
  'src/core/sessions/status-push.ts': { kind: 'once', why: 'only into a session whose turn runs now (else it rides the next message); each caller is a one-off event, the digest cleared on disk' },
  'src/providers/claude-code-session.ts': { kind: 'passthrough' },
  'src/core/sessions/handed-holds.ts': { kind: 'passthrough' },
  'src/core/sessions/handed-holds-back.ts': { kind: 'passthrough' },
  'src/core/offline-handover.ts': { kind: 'once', why: 'once per drained offline record, acked and ledgered on disk; one note per drain' },
  'src/core/sessions/caller-notice.ts': { kind: 'once', why: 'each item is a one-time outcome its caller records on disk first' },
  'src/core/sessions/app-state.ts': { kind: 'once', why: 'one debounced turn per published change; a restart forgets the state and sends nothing' },
  'src/core/sessions/queued-start-words.ts': { kind: 'once', why: 'one id per queued start (task and entry.at), taken once by the queue; the entry is cleared on disk after' },
  'src/core/sessions/start-queue.ts': { kind: 'once', why: 'start_queue cleared on disk (conditional on entry.at) before the tell; live asker only' },
  'src/core/sessions/reply-outbox.ts': { kind: 'once', why: 'the outbox messageId on disk, checked against the queue and written lines' },
  'src/core/sessions/adopt-notice.ts': { kind: 'once', why: 'one per PATCH that changed the parent link, only into a mid-turn session' },
  'src/core/sessions/engine-switch-watch.ts': { kind: 'once', why: 'engine_switch.state=failed written on disk before the tell' },
  'src/core/sessions/left-running.ts': { kind: 'once', why: 'one per move that failed after it stopped the old session: engine_switch.state=failed on disk before the tell' },
  'src/core/transfer/fetch-left-work.ts': { kind: 'once', why: 'qm-left-<move id>, kept in SessionRecord.workLeft.copied before the send; the mark goes after it' },
  'src/core/transfer/left-memory.ts': { kind: 'once', why: 'told only when a note was placed, and a note there already is not placed again; it rides the next turn (outcome moved) and wakes nobody' },
  'src/core/sessions/switch-asker.ts': { kind: 'once', why: 'one per switch that ended: engine_switch left pending or switching on disk before the tell, or the call was refused before any record' },
  'src/core/sessions/session-request-notify.ts': { kind: 'once', why: 'settleNotified / claimSilentNotice / claimReminder on disk before the send' },
  'src/core/sessions/subtask-notices.ts': { kind: 'once', why: 'queuedEventRow by the notice key: a pending one is edited, not added' },
  'src/core/subagents/registry.ts': { kind: 'once', why: 'sa-end-<run>-<turn> id and tell.told saved with the run' },
  'src/core/org/org-store.ts': { kind: 'person' },
  'src/core/org/lead-waits.ts': { kind: 'once', why: 'lw-<lead>-<hash of waits> id and the team note state written on disk' },
  'src/core/hosts/exec-grants.ts': { kind: 'once', why: 'the pending ask is removed on disk in one write before the tell' },
  'src/core/org/direction-notice.ts': { kind: 'once', why: 'qm-dir-<hash> id and the held-notices told record' },

  // Forwards its caller's send and id.
  'src/core/sessions/lane-turn.ts': { kind: 'passthrough' },
}

/** Where an entry's id lives when its send is in another file (the injected send's real caller). */
const KEYED_IN: Record<string, string> = {
  'src/core/sessions/auto-recover-env.ts': 'src/core/session-auto-recover.ts',
}

const ROOT = path.resolve(import.meta.dirname, '../../..')
/** The queue's doors: a direct send, the notice path, and the raw enqueue. */
const SENDS = /\b(?:sendMessageToSession|deliverToSession|enqueueMessage)\(/
let src: SourceSet

beforeAll(async () => { src = await loadSources(ROOT, ['src']) })

describe('automated wakes never stack the same wake', () => {
  it('every file that sends to a session is listed with how it is kept once', () => {
    const senders = src.filesWith(SENDS).filter((f) => f !== 'src/core/session-message-queue.ts' && f !== 'src/core/sessions/session-send-core.ts')
    const unlisted = senders.filter((f) => !(f in SENDERS))
    expect(unlisted, `new senders: put each in SENDERS with its kind (${path.basename(import.meta.filename)})`).toEqual([])
    const stale = Object.keys(SENDERS).filter((f) => !senders.includes(f))
    expect(stale, 'listed files that no longer send: drop them').toEqual([])
  })

  it("each automated wake still sends under the id it collapses on", () => {
    for (const [file, k] of Object.entries(SENDERS)) {
      if (k.kind === 'wake-row') expect(src.code(file), file).toMatch(k.uses)
      if (k.kind === 'once') expect(k.why.length, file).toBeGreaterThan(20)
    }
    for (const [file, keyed] of Object.entries(KEYED_IN)) expect(src.code(keyed), `${file}: ${keyed}`).toMatch(WAKE_ROW)
  })
})
