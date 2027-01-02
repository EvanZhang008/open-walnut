/**
 * Offline host: the daemon answers a session's `walnut` calls while its Walnut
 * server is not connected (docs/plan/daemon-first-hosts.md).
 *
 * The server pushes a read copy per Walnut (`host.slice`: its sessions on this
 * host, their tasks, the pending reply requests between them). While that
 * Walnut is away, the gateway hands calls here instead of answering
 * hub_unreachable:
 *   - task_get / task_list / session_list read the copy;
 *   - task_send to a session of the same Walnut running on this host is written
 *     into the target's FIFO with the envelope the server would build (the
 *     shared envelope kit), and a reply request it opens is OWNED here: a reply
 *     settles it, the target's turn end without one sends the usual notice;
 *   - task_update / task_complete are journaled and replayed by the server;
 *   - a trigger fire no server claimed reaches the target task's live session
 *     here (deliverTrigger; the trigger's own fire queue reports it);
 *   - the checks run here, so trigger_list / trigger_test answer here, and a
 *     trigger_create / _pause / _resume / _delete takes effect here at once (the
 *     daemon arms by triggerHolds() until the server has taken the record; a
 *     trigger created here keeps the id this host gave it).
 * Everything the server must learn goes into a per-Walnut journal it drains on
 * reconnect (`offline.drain` / `offline.ack`); until the journal is empty the
 * gateway keeps answering here, so no id the server has not seen yet reaches it.
 *
 * Imported by daemon-standalone.ts (createOfflineHostCore). The factory body references NOTHING at module scope; the envelope kit, the journal store (offline-journal-core.ts) and every
 * side effect arrive through deps. `createOfflineHost` (tests, other callers)
 * builds the journal store itself when none is given.
 */

import { noteProtection } from '../core/notes/locked-note.js'
import { createHash } from 'node:crypto'
import type { EnvelopeKit, EnvelopeOutcome } from '../core/peers/envelope-kit.js'
import type { PeerHandOff, SendRules } from '../core/sessions/send-rules.js'
import { createOfflineJournal } from './offline-journal-core.js'
import { hostActsOf, hostActsWords } from './away-host-answers-core.js'
import { followUpWire } from '../core/org/box-ref.js'
import { withCardNote, type CardSent } from '../core/org/card-note.js'
import type { BoardOffline, OfflineSliceBoard } from './offline-board-core.js'
import type { StateFileWriter } from './state-file-writer-core.js'
import type { StartPlaces } from './start-places.js'
import type { HeldSend } from './held-sends-core.js'
import type { HostReplica } from './host-replica-core.js'
import type { OfflineSearch } from './offline-search-core.js'
import type { OpenAsk, OpenItemsInput, OpenItemsText, OpenWait } from '../core/sessions/open-items-text.js'
import type { LetterCheck } from '../core/human-inbox/letter-check.js'
import { createAgentMemoryRoom, type AgentMemoryRoom } from '../core/sessions/agent-memory-room.js'
import { createTriggerLabel, type TriggerLabels } from '../core/routines/trigger-label.js'
import { createTriggerWatches, type TriggerWatches } from '../core/routines/trigger-watches.js'
import { pickHostTriggerTarget, type HostTriggerSession, type HostTriggerTarget } from '../core/routines/host-trigger-target.js'
// Which calls close which task, read as the op executor reads them: one rule with the companion and the Mac.
import { requestIdOfMessage } from '../lib/op-call-id.js'
import type { LeaderHadBook } from './leader-had-core.js'
import { parseTestRunLabel } from '../lib/test-run-label.js'
import { createOpenedRequests } from './opened-requests-core.js'
import { CLOSE_OPS, bulkWithout, closesOfCall, readAsExecutor, type CloseRow } from '../ops/close-call.js'
import { sessionStopsOf } from './session-stop-facts.js'

/**
 * Pending records per Walnut a host keeps for its Mac before it refuses a write: a busy day of
 * writes while the Mac is off (sessions and plugin jobs: about 200 creates with their sessions,
 * 2,000 updates and messages; a task's updates fold into one record while it waits) with room
 * to spare. The twins pass it to the journal store too.
 */
export const OFFLINE_MAX_RECORDS = 10_000

/**
 * Every map the offline host keeps across calls, and what `foldHome` does with it when a home
 * becomes another's alias (a declared move): `fold`, it is keyed by a home (or by `<home>\n...`)
 * and foldHome moves it to the Walnut's home; else why it stays, keyed by nothing a home names.
 * 2026-11-30: foldHome moved only the copy, and records journaled under the new home before its
 * declared move reached the host sat where no drain names them. Ratchet:
 * tests/providers/offline-host-fold-ratchet.test.ts reads the factory's maps from the source.
 */
export const OFFLINE_HOST_STATE: Record<string, { fold: string } | { stays: string }> = {
  slices: { fold: 'the copy: to\'s when it is newer, under to\'s name' },
  asSent: { fold: 'dropped with from\'s copy: the next delta finds no base, and the whole copy comes' },
  listedSids: { stays: 'the session ids of a copy, keyed by its list, never by a home: it goes with the copy' },
  writtenAsOf: { fold: 'dropped with from\'s copy (configure writes to\'s)' },
  sliceWrittenAt: { fold: 'dropped with from\'s copy: to\'s own write time stands' },
  sliceDue: { fold: 'dropped with from\'s copy: its file stays as it is, and configure writes to\'s' },
  leftWaiting: { fold: 'dropped: as heldClosesTaken, to\'s next drain names what waits again' },
  heldClosesTaken: { fold: 'dropped: from\'s records move under new seqs, and to\'s next drain takes its held closes again' },
  journal: { fold: 'the journal store moves from\'s pending records, rows and settled copies into to\'s file (offline-journal-core.ts foldHome)' },
  hostStarted: { fold: 'sessions started here: merged into to\'s, to\'s row kept' },
  fill: { fold: 'how full the journal came: peak is the larger, refusals add up' },
  leaderOffsets: { fold: 'the leader\'s clock offset: to\'s own kept, else from\'s' },
  leaderAckAt: { fold: 'the leader\'s clock at its last ack: to\'s own kept, from\'s dropped (without it the offset is used)' },
  noteAwait: { fold: 'notes acked and waiting for a copy round: merged, to\'s kept' },
  takenByOwnServer: { fold: 'task fields the companion took since the copy: merged by task, to\'s kept' },
  threadsTaken: { fold: 'thread ops the leader took and the companion\'s copy may lack yet: from\'s join to\'s, the newest kept' },
  noteViews: { fold: 'a cache of the note overlay: both dropped, built again from to\'s records' },
  onlineClaims: { fold: 'keyed <Walnut\'s home>\\n<message id> (walnutOf): one made before the alias, under from, is moved under to, where every later lookup by either name finds it' },
  peerInFlight: { fold: 'keyed <Walnut\'s home>\\n<op id> (walnutOf; a follower\'s op id, or ld-<message id> of a leader\'s delivery): moved under to as onlineClaims (dropInFlight follows it)' },
  humanInFlight: { fold: 'keyed <Walnut\'s home>\\n<sid>\\n<message id> (walnutOf): moved under to as onlineClaims (dropInFlight follows it)' },
  answering: { fold: 'keyed <Walnut\'s home>\\n<request id> (walnutOf): moved under to as onlineClaims; answerOnce drops it under the name the Walnut has when it ends' },
  resuming: { fold: 'keyed <Walnut\'s home>\\n<sid> (walnutOf): moved under to as onlineClaims; whileResuming drops it under the name the Walnut has when it ends' },
  writes: { stays: 'the write budget, keyed by the calling session' },
  handingOver: { stays: 'rows a drain handed out, keyed by request id' },
  routingTold: { stays: 'keyed by session id' },
  routedMids: { stays: 'keyed by message id' },
  brokenOff: { stays: 'keyed by message id' },
  relayGone: { stays: 'keyed by request id and message id' },
  peerSends: { stays: 'the peer throttle, keyed by the sending session' },
  peerDups: { stays: 'keyed by sender, target and message id, or words' },
  spokenSince: { stays: 'keyed by session id' },
}

/**
 * `aside`: an environment or lane session, which the server never picks as a message's address by name.
 * `noResume`: a session the server would never wake for a trigger (an error of its own making, another
 * agent's engine), so this host does not resume it either.
 */
export interface OfflineSliceSession {
  sid: string; taskId?: string; title?: string; aside?: boolean; noResume?: boolean
  /** Runs on an ACP engine (the server's ACP worker): never a same-host delivery target, whatever this host's registry holds. */
  acp?: boolean
  /**
   * An ACP session's worker runtime id (`acp-...`) when it differs from `sid`: that session's
   * `walnut` names itself by it (core/sessions/acp-caller-sid.ts), and `callerSidOf` maps it back.
   */
  runtimeId?: string
  /** A person stopped it (the stop's id, core/sessions/person-stop.ts): only their own words are written into it. */
  personStop?: string
  /** The instruction notice for a session spawned before its default instructions changed, sent only while it is due, and the key naming that (instruction-notice.ts). */
  taskRoutingPolicy?: string; taskRoutingDue?: string
  /**
   * The message hints owed to this session right now (core/hints/hint-send.ts hostReplyTail:
   * `<system-reminder>` blocks, e.g. an every-turn hint or a change not yet told). A message this
   * host delivers itself (a peer note or reply between two sessions here) never passes the
   * server's queue, so the host appends them (2026-10-27: same-host peer notes reached the main
   * agent without the language line, and it answered the user in English).
   */
  replyTail?: string
}

export interface OfflineSliceTask {
  id: string
  title: string
  phase?: string
  project?: string
  group_id?: string
  parent_task_id?: string
  description?: string
  updated_at?: string
  session_id?: string
  /** A lead that handed its project over: the lead that took it (org/retired-lead.ts). */
  handed_over_to?: { id: string; title: string; phase?: string }
  /** The task's org role when it has one (a lead, Main): a request to it gets a lead's deadline (send-rules.ts replyKindOf). */
  org_role?: string
  /**
   * Characters of its MEMORY.md text when the copy was built (a task that keeps one: Main, a lead, a
   * leader), and of them its writer's own text and the lines Walnut keeps (sessions/agent-memory-room.ts).
   * An append the Mac would refuse for length is refused here at once, by the Mac's rule and in its
   * words; without own and kept (an older Mac, a task without one): the Mac checks at replay.
   */
  memory_chars?: number
  memory_own?: number
  memory_kept?: number
  /**
   * Journal v2 (docs/plan/walnut-replica-servers-impl.md section 7): the other queueable
   * fields when the server ships them, and the server's per-field write time. A field
   * the copy lacks is queued with `base: 'unknown'`.
   */
  status?: string
  priority?: string
  due_date?: string
  start_date?: string
  end_date?: string
  pinned?: boolean
  tags?: string[]
  summary?: string
  note?: string
  sprint?: string
  unread?: boolean
  focus_tier?: string
  pin_order?: number
  depends_on?: string[]
  wait_until?: string
  field_at?: Record<string, string>
}

/**
 * A pending request the SERVER owns, copied because one party (or both) runs on
 * this host. `fromHost` / `toHost` name the other party's host when it runs
 * elsewhere: an answer to it then travels through the leader.
 */
export interface OfflineSliceRequest {
  id: string
  fromSessionId: string
  toSessionId?: string
  toTaskId?: string
  preview: string
  status: 'pending'
  createdAt: string
  deadlineAt: number
  fromHost?: string
  toHost?: string
  /** It carries another request (hands_on): its answer may go past its asker, so the server delivers it. */
  carries?: true
}

export interface HostSlice {
  v: 1
  /** The Walnut's data dir: the tenant key (the spawn journal records it per session). */
  home: string
  hash: string
  asOf: number
  /** How this Walnut names this host in envelopes (displayHost). */
  host: string
  sessions: OfflineSliceSession[]
  tasks: OfflineSliceTask[]
  requests: OfflineSliceRequest[]
  /** The Boards of the teams whose sessions run here (offline-board-core.ts). */
  boards?: OfflineSliceBoard[]
  /** A session task's team board: task id → the board's task id. */
  boardOf?: Record<string, string>
  /** This host's own: sessions their task left (sessionLeft), by when; an older copy never brings one back. */
  left?: Record<string, number>
}

export type OfflineRequestStatus = 'pending' | 'replied' | 'notified' | 'expired' | 'withdrawn'

/** A request row (same fields as the server's SessionRequest) plus daemon bookkeeping. */
export interface OfflineRequestRow {
  id: string
  fromSessionId: string
  toSessionId: string
  toTaskId?: string
  preview: string
  status: OfflineRequestStatus
  createdAt: string
  deadlineAt: number
  settledAt?: string
  outcome?: EnvelopeOutcome
  /** Turn ends to ignore before "finished without replying" counts (target was mid-turn at delivery). */
  skipTurnEnds?: number
  /** Stream size just before the delivery: only result lines past it can end this message's turn. */
  afterV?: number
  /** Offset of the last result line counted, so a re-read of the stream never counts one twice. */
  lastResultV?: number
  /** The asker runs on another host (named as this Walnut names it): its answer goes through the leader. */
  fromHost?: string
  /**
   * Opened while the server answered (handleLocal): the server speaks for it
   * ("finished without replying", the deadline) while it still answers this
   * host, whether or not it has taken the row yet; this host only when it does not.
   */
  online?: true
  /** The id the asked message went out as (the server's SessionRequest.messageId). */
  messageId?: string
  /** When this host wrote the asked message into the target's live CLI (SessionRequest.reachedAt). */
  reachedAt?: string
}

/** A reply's review score as journalled: normalized here (each 0..10), stamped when it was given. */
export interface OfflineReplyScore { function?: number; ux?: number; ui?: number; at: string; taskId: string }

/**
 * `online`: written while the server answered (a same-host message this host
 * delivered itself, handleLocal). The server takes it within moments, and a
 * relayed call never has to wait for it: the server drains before it answers.
 */
export type OfflineRecord =
  /**
   * `score` (on a row that turned replied, or a settle): a review's function / UX / UI score the
   * reply carried, with the replier's task, so the server keeps it on that task as an online reply
   * does (`noteReviewScore`). An older server reads the record without it: the score stays a line
   * of the delivered text, as before.
   */
  | { seq: number; at: number; online?: true; kind: 'row'; row: OfflineRequestRow; score?: OfflineReplyScore }
  | { seq: number; at: number; online?: true; kind: 'settle'; requestId: string; status: 'replied'; score?: OfflineReplyScore }
  /**
   * A person's message while no server leads (`fromSessionId` ''): `words` as the session got them and
   * the `threadId` a Follow up named, so the server files them in the node's Threads when it drains
   * (org/delivered-send-filing.ts). An older server reads the record without them. `person`: the
   * server that took it judged the sender the person (never a plugin job's or an agent's send): it
   * stays when the words are dropped (keptWordsBound), so the task is still his (core/sessions/person-delivery.ts).
   */
  /**
   * `handOff`: a session's send this host delivered by itself that hands work on (a thread named, a
   * request handed on, or a reply asked for: send-rules.ts handOffOf), so the server hands the caller's thread on
   * when it drains it, as its own send route does (core/org/thread-handoff-run.ts handOffOfHostDelivery).
   * A session's task start that continued a session here is a follower.send (fromSessionId ''): its
   * hand-off names the starting session in `handOff.by`. `threadId` is another thing: the Follow up a person's message was typed in.
   * An older server reads the record without them: no thread is handed on, as before.
   * `unsure`: the session was started for the message and its write broke off part way, so it may or
   * may not have it (startForMessage): recorded as sent, so no retry, hold or replay sends it again.
   */
  | { seq: number; at: number; online?: true; kind: 'delivery'; fromSessionId: string; toSessionId: string; toTaskId?: string; messageId: string; requestId?: string; reply?: boolean; also?: string[]; routingTold?: string; person?: true; words?: string; threadId?: string; peerOpen?: string; peerWords?: string; handOff?: PeerHandOff; unsure?: true }
  /**
   * `base`: the copy's updated_at for that task when the write was queued (the server's clock).
   * `trigger`: for a trigger created, paused, resumed or deleted here, the trigger as this host
   * runs it, so a resume here can arm it again (the server's set no longer carries a paused
   * trigger) and a trigger created here runs before the server has it. `armed`: for a
   * `trigger_update` (its args only the fields it changed), whether the trigger ran when it was changed.
   * `held`: a call held whole for the server (holdWrite), never a write this host applied to a copy
   * (a held Board write is no overlay: the host keeps no copy of that Board, or did not take it).
   * `closes`: on a held close (holdOwnClose), the caller's own task it completes; never an overlay
   * either: the task reads open everywhere until the server ran the close with its own checks.
   * `since`: on a held close, when the server last confirmed this host's copy (its own clock): what
   * the session shipped from then to the call is what the server reads before it runs the close.
   * `forTask`, `newThread`: on a held thread op (threadMarks), the task it is for, and the id the thread
   * it opens gets. Beside `args`, never in them: no caller can name one.
   */
  | { seq: number; at: number; online?: true; kind: 'op'; op: string; args: Record<string, unknown>; callerSid: string; base?: string; trigger?: OfflineTrigger; callId?: string; armed?: boolean; held?: true; closes?: string; since?: number; forTask?: string; newThread?: string; offeredAt?: number }
  /**
   * A model, effort or permission mode the cloud companion applied to a live
   * session here while it led (leader.settings, leader.control): the server
   * keeps it on the session's record, so a cold resume starts with it.
   */
  | { seq: number; at: number; online?: true; kind: 'settings'; sid: string; cliModel?: string; effort?: string; mode?: string }
  /**
   * A stop the cloud companion sent while it led (leader.control), noted
   * before it runs: the server takes it as its own stop request (same id) and
   * runs it through its own stop path when it takes the host back, so a phone
   * message is fenced by the same stop on both servers. `by`: who asked for it (sessions/end-cause.ts);
   * none from a companion or a host of before that, which the server records as not known.
   * `idle`: nothing of the session ran when it came, so an earlier stop is the one that ended it.
   */
  | { seq: number; at: number; online?: true; kind: 'stop'; sid: string; stopRequestId: string; requestedAt: string; by?: string; idle?: true }
  /**
   * A stopped session this host resumed itself to hand it a trigger fire no server claimed
   * (deliverTrigger), a person's message (deliverHuman) or another session's (startForMessage, with
   * its `delivery` beside this one). The server's record still says stopped:
   * it looks at the session again and takes the running CLI back.
   */
  /** `words`/`threadId`: a person's message that resumed it (as on `delivery`); `handOff`: a start's, as on `delivery`. */
  | { seq: number; at: number; online?: true; kind: 'resume'; sid: string; taskId?: string; messageId: string; person?: true; words?: string; threadId?: string; handOff?: PeerHandOff }

/**
 * Journal v2 kinds (offline-journal-core.ts). New names on purpose: an old Mac's drain
 * never receives them (it would apply nothing and ack them), so the daemon writes them
 * only for a Mac whose `leader.configure {drains}` lists them.
 */
export type OfflineFieldWrite = { base: unknown; value: unknown }
export type OfflineRecordV2 =
  | { kind: 'task-fields'; op: 'task_update' | 'task_complete'; taskId: string; fields: Record<string, OfflineFieldWrite> }
  | { kind: 'task-create'; taskId: string; fields: Record<string, unknown>; placement: { parentTaskId?: string; project?: string; inheritedProject?: string; groupId?: string; tier?: string }; order?: unknown; localOnly?: true; notLocal?: true; private?: true; createdByKey?: string; createKey?: string }
  | { kind: 'task-move'; taskId: string; anchor: { after?: string; before?: string } | null; tier?: string; base?: unknown }
  | { kind: 'board'; op: string; args: Record<string, unknown>; postId?: string }
  | { kind: 'note'; path: string; noteId?: string; mode: 'put' | 'create' | 'delete'; baseHash: string | null; baseBlob: string | null; oursBlob: string | null }
  /**
   * A task's MEMORY.md append while away (offline-merge/apply-agent-memory.ts), for a Mac that drains
   * `agent-memory`: an older Mac's drain never asks for the kind, so its records wait here, never lost.
   */
  | { kind: 'agent-memory'; taskId: string; mode: 'append'; content: string }
  /** A paired device removed itself while the Mac was away (WP10): the Mac revokes it on drain. */
  | { kind: 'device-revoke'; deviceId: string; name?: string }
  /**
   * What a person did to a session here through the companion while it led (session-act-core.ts): an
   * interrupt (`spoke`: his next words ended it), or a queued message removed or reworded. For a Mac
   * that drains `session-act`; it does the same once, by `actId` (offline-merge/apply-session-act.ts).
   */
  | { kind: 'session-act'; act: 'interrupt' | 'spoke' | 'queue-remove' | 'queue-edit'; sid: string; actId: string; requestedAt: string; rowId?: string; text?: string; by?: string }
  /**
   * A session's start of a task this host made, which this host could not run: the Mac starts it after
   * the drain (offline-merge/asked-starts.ts), for a Mac that drains `start-asked`; task_start's arguments.
   */
  | { kind: 'start-asked'; taskId: string; args: Record<string, unknown>; unproven?: true; callerHost?: string }
  /**
   * A new ask started on this host while the Mac was away (WP12, host-start-core.ts): the Mac adopts it on drain.
   * `routine`: a claude-code routine's run this host started (clock-host-start-v1), not an ask (no agent).
   * `run: 'task'`: a plain session of a task made on this host while the Mac was away (host-start-core.ts
   * planTask), not an ask; written only for a Mac whose drains list `task-start`. `primaryTask`: of a task the
   * Mac made itself; `given`: the companion gave its start to this host (start-given-core.ts), handed only to a
   * Mac whose drains list `start-given` (offline-journal-core.ts lineKindOf).
   */
  | { kind: 'session'; sid: string; taskId: string; host: string; cwd: string; agentId?: string; model?: string; effort?: string; mode: string; title: string; startedAt: number; firstMessage?: string
    routine?: { id: string; slotMs: number }; run?: 'task'; primaryTask?: true; given?: true }
  /**
   * A session's letter to the user (human_inbox_send) while the Mac was away: the op's
   * arguments but the body, which is the blob `bodyBlob`; the Mac sends it with this id.
   */
  | { kind: 'letter'; letterId: string; format: 'markdown' | 'html'; args: Record<string, unknown>; bodyBlob: string }

/** Every record a drain may hand out: the v1 shapes plus the v2 bookkeeping and kinds. */
export type OfflineJournalRecord = (OfflineRecord | (OfflineRecordV2 & { seq: number; at: number; online?: true })) & {
  v?: 2; opId?: string; rev?: number; actor?: import('./offline-journal-core.js').JournalActor; supersedes?: number
}

/** The v1 field names a gateway task_update overlays (unchanged), and the queueable set of journal v2. */
/** `text` within `max`, ended at a line; a cut always says so, and how to read the rest. */
function cutNamed(text: string, max: number): string {
  if (text.length <= max) return text
  const note = '\n\n(Not here, no room in this hook: the rest of what is open for your task. Read it before you act on it: walnut tools call open_items \'{}\')'
  const room = max - note.length
  const end = text.lastIndexOf('\n', room)
  return `${text.slice(0, end > room / 2 ? end : room).trimEnd()}${note}`
}

/** Said by the main compaction hook while the server is away: his words come from its record (core/sessions/user-words-readback.ts). */
const WORDS_AWAY_LINE = 'Walnut cannot be reached now, so what the user said in this task is not read back here; it comes whole, in his own words, '
  + 'with your next message once Walnut answers. Your summary may leave out some of it: before you change something he set, wait for that, or read it with '
  + 'walnut tools call open_items \'{"words":"all"}\' when Walnut is back.'

const QUEUEABLE_TASK_FIELDS = [
  'title', 'status', 'phase', 'priority', 'project', 'group_id', 'due_date', 'start_date', 'end_date', 'pinned', 'tags',
  'summary', 'description', 'note', 'sprint', 'unread', 'focus_tier', 'pin_order', 'depends_on', 'wait_until', 'parent_task_id', 'watched_at', 'background_at',
]
export { QUEUEABLE_TASK_FIELDS }

type GatewayResult = { ok: true; result: Record<string, unknown> } | { ok: false; error: { code: string; message: string; retryAfterMs?: number; detail?: unknown } }
/**
 * When a write is offered to the hold (holdWrite): `nothing_took`, this daemon's own away answer or
 * the companion took nothing; `nobody_leads` and `kept_local`, as follower-gateway-core.ts HoldAbout.
 */
export type HoldWhen = 'nothing_took' | 'nobody_leads' | 'kept_local'

// noticeLeftOut: the line went without its instruction notice, which the server's path just gave (daemon-core.ts createNoticeOnce).
/** `code`: why a stopped session was not started (daemon-session-resume.ts), for the logs. `mayHaveRun`: a relay sent and never answered (hub_timeout): it may have been written there, so it is never sent again blindly. `notWritten`: nothing of it went in, for certain (offline-host-core.ts notDelivered); with neither, nobody knows. */
export type DeliverResult = { ok: true; noticeLeftOut?: true } | DeliverFailure
export interface DeliverFailure { ok: false; reason: string; mayHaveRun?: true; code?: string; notWritten?: true }

/**
 * An answer relayed to its asker's host (followerRelayReply, opReply): where it went, under which
 * message id (a retry of the call finds it by that id: answerSentHere), and the follower call's op
 * id when it has one (handleFollowerPeer answers a retry of that op id from it).
 */
interface RelayedSettle { opId?: string; relayed: { toSessionId: string; messageId: string; host: string } }

/** A trigger this host runs (the daemon's wire def, trigger-check-core.ts TriggerDef). */
export interface OfflineTrigger {
  id: string
  name: string
  everyMs: number
  check: { run: string; cwd?: string; timeoutSeconds?: number }
  deliver?: { home: string; taskId: string; prompt?: string }
  [key: string]: unknown
}

/** What the daemon knows of an armed trigger right now. */
export interface OfflineTriggerStatus {
  nextRunAtMs?: number
  running?: boolean
  consecutiveErrors?: number
  lastRunAtMs?: number
  lastFireAtMs?: number
  pendingFires?: number
}

/**
 * The daemon's trigger table, for the trigger ops this host answers while its
 * Walnut is away (the checks run here anyway: docs/plan/walnut-trigger.md).
 */
export interface OfflineTriggerTable {
  /**
   * The triggers this daemon runs now. `home`: the Walnut whose set holds it; absent
   * for a set that named none (an older server), whose `deliver.home` says whose it is.
   */
  armed(): Array<{ home?: string; def: OfflineTrigger; status: OfflineTriggerStatus }>
  /** Run a check once and read or write no state (`triggers.test`); rejects with the daemon's refusal. */
  test(check: { run: string; cwd?: string; timeoutSeconds?: number }, triggerId?: string, home?: string): Promise<Record<string, unknown>>
  /** A create, pause, resume or delete was made here: arm and disarm by `triggerHolds()` now. */
  changed(): void
  /** A session's working directory, for a test or a create that names none. */
  cwdOf?(sid: string): string | undefined
  /**
   * The daemon's own check of a wire def (trigger-check-core.ts validateTriggerDef), so a
   * trigger created here is refused at once rather than journaled and never armed.
   * Absent: trigger_create needs the server.
   */
  validate?(def: OfflineTrigger): { ok: true } | { ok: false; error: string }
}

/**
 * The last trigger write made here per id that the server has not taken yet.
 * `created`: the trigger itself was created here (the server has no routine of that id yet).
 * `updated`: it was changed here (trigger_update), so `def` runs in place of the server's.
 * `keepsState`: only changed here, never switched on or off here, so the server's set still
 * says whether it runs (`on` is what it was when changed, for the lists here).
 */
export interface TriggerHold { home: string; on: boolean; deleted?: boolean; created?: true; def?: OfflineTrigger; updated?: true; keepsState?: true }

export interface OfflineHostDeps {
  fs: typeof import('node:fs')
  path: typeof import('node:path')
  /** Directory for slice-<key>.json / journal-<key>.json. */
  dir: string
  now: () => number
  /**
   * Runs `run` once, `ms` from now, on the runtime's own clock (cleared when it stops). With it a
   * home's changed copy is written to its file at most once per SLICE_WRITE_GAP_MS (persistSlice);
   * absent, every changed copy is written at once.
   */
  later?: (run: () => void, ms: number) => unknown
  /**
   * Given: a home's copy is written off the event loop through it (writeSliceNow,
   * state-file-writer-core.ts). A process manager inside its server gives it, and its stop gives
   * up what is still out (abandon), so a stopped runtime writes nothing; one on a host of its own
   * writes at once.
   */
  offLoopWrites?: StateFileWriter
  randomHex: (bytes: number) => string
  /** Short stable file key for a home (a hash; homes are paths). */
  keyOf: (home: string) => string
  /**
   * The home a Walnut is kept under here (walnut-scope-core.ts canonical): a slice of a home
   * that became another's alias is not that Walnut's copy. Absent: every home is its own.
   */
  canonical?: (home: string) => string
  kit: EnvelopeKit
  /** The send rules the server runs (core/sessions/send-rules.ts createSendRules): reply default, wake, deadlines, refusals. */
  rules: SendRules
  log: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void
  /** The daemon runs a live CLI for this sid. */
  isLive: (sid: string) => boolean
  /**
   * The worker of an ACP session lives here, and this host gives it a message itself while no server answers
   * (engine-direct.ts). `deliver`, `resume`, `reached`, `turnActive` and `streamOffset` then
   * mean that worker for its sid. Absent: such a session is the server's alone.
   */
  engineLive?: (sid: string) => boolean
  /** The companion that leads this Walnut said such sessions are reached here (leader-core.ts engineDirect). Absent or false: they are the server's alone. */
  engineDirect?: (home: string) => boolean
  /** The Walnut whose start or resume runs this sid here, by this host's own record of the spawn; '' when none is recorded. */
  spawnedFor?: (sid: string) => string
  /** The sid is mid-turn right now (its fold says a turn is open). */
  turnActive: (sid: string) => boolean
  /**
   * The tool the session's CLI waits on the human for (a permission prompt), or
   * null. A message to it is the server's to park until the prompt is answered.
   * Absent: this host never delivers a message itself while the server answers.
   */
  pendingPrompt?: (sid: string) => string | null
  /** The answer, as a notice quotes it, of the turn whose result line ends at stream offset `v` and says `last`: with the
   *  replies a Stop hook's note sent it on past (sessions/stream-kept-replies.ts). Absent: `last` alone. */
  quoteAnswer?: (sid: string, last: string, v?: number) => Promise<{ text: string; clipped?: boolean } | undefined>
  /** The session's stream size now (the byte offset result lines carry as `v`). */
  streamOffset: (sid: string) => number | undefined
  /** Write one user message into the session's FIFO, with a turn-opening marker (send-markers-v1). */
  /** `resend`: the same message may have gone before (a trigger fire): the daemon writes nothing when its line record says it did. */
  deliver: (sid: string, text: string, messageId: string, o?: { resend?: boolean; named?: boolean }) => Promise<DeliverResult>
  /**
   * Start a stopped session of this Walnut again (`--resume`, its last spawn's
   * command) with `text` as its first message. Refuses what this host cannot
   * prove it ran for that Walnut. Absent: a trigger fire for a stopped session
   * waits for the server, as before.
   */
  resume?: (home: string, sid: string, text: string, messageId: string, taskId: string) => Promise<DeliverResult>
  /**
   * The line of that message id was written whole into a process of the session before (its write
   * record on disk): a daemon killed after the write and before its journal record answers a retry
   * from it. Absent: not known, as before.
   */
  reached?: (sid: string, messageId: string) => Promise<boolean>
  /** The calls this host relayed to the leader that make something (leader-had-core.ts). Absent: none known. */
  leaderHad?: Pick<LeaderHadBook, 'message' | 'write' | 'sameCall'> & Partial<Pick<LeaderHadBook, 'key'>>
  /** The sessions the leader started here for a task of `home` and when, by the spawn journal (daemon-spawn-journal.ts), the newest last. Absent: not known. */
  startedForTask?: (home: string, taskId: string) => Array<{ sid: string; at: number }>
  /** How many live sessions this host's memory allows (lib/memory-live-limit.ts), for a message that would start one more. Absent: no limit. */
  liveLimit?: () => number
  /**
   * The machine's own places (start-places.ts), and the limit the companion that leads `home` gave them in
   * its claim (leader-core.ts liveLimit; undefined: none, so `liveLimit` decides as before). Absent: none.
   */
  places?: StartPlaces & { limit: (home: string) => number | undefined }
  /** A journal grew while a server of that home is connected: ask it to drain. */
  onJournal?: (home: string) => void
  /** A server of that home is connected and answering (not silent, not replaced by the companion). */
  serverAnswers?: (home: string) => boolean
  /**
   * Hand text for a session on ANOTHER host to the server leading this Walnut
   * while its primary is away (the cloud companion, docs/plan/walnut-control-plane.md).
   * Absent, or answering not ok, when nobody leads: the caller is told the
   * primary is needed, as before.
   */
  relay?: (home: string, req: { toHost: string; toSid: string; text: string; messageId: string; requestId?: string; reply?: boolean; fromSessionId?: string }) => Promise<DeliverResult>
  /** Board checks and the copy's overlay; absent: board ops need the server. */
  boards?: BoardOffline
  /** This host's copy of the notes, memory and skills (host-replica-core.ts); absent: those reads need the server. */
  replica?: HostReplica
  /** The post-compaction block's wording (open-items-text.ts); absent: open_items needs the server. */
  openItems?: OpenItemsText
  /** Keyword search of this host's copy (offline-search-core.ts); absent: search needs the server. */
  search?: OfflineSearch
  /** The triggers this daemon runs; absent: the trigger ops need the server. */
  triggers?: OfflineTriggerTable
  /** The letter store's rules (letter-check.ts); absent: a letter to the user needs the server. */
  letters?: LetterCheck
  /** How much a MEMORY.md holds (agent-memory-room.ts), the Mac's own rule; absent: the Mac checks an entry's length at replay. */
  memoryRoom?: AgentMemoryRoom
  /** A trigger's short label (trigger-label.ts); absent: a trigger created here is named by its description's start. */
  labels?: TriggerLabels
  /** How a trigger's `watches` reads (trigger-watches.ts): the source twin passes its inlined copy. */
  watches?: TriggerWatches
  /** Which session here takes a trigger fire (host-trigger-target.ts): the source twin passes its inlined copy. */
  triggerTarget?: typeof pickHostTriggerTarget
  /**
   * The journal store (offline-journal-core.ts, journal v2). The twins build it (it also
   * migrates v1 journals and answers offline.blob); createOfflineHost builds one in `dir`
   * when absent.
   */
  journal?: import('./offline-journal-core.js').OfflineJournal
  /**
   * Which calls are a command or a copy on a host, and their words (away-host-answers-core.ts). The
   * factory reads nothing at module scope, so the twins pass it; createOfflineHost fills it in. Absent:
   * such a call takes the plain "needs the server" path, as before this rule.
   */
  hostActs?: { of: typeof hostActsOf; words: typeof hostActsWords }
  /** The stops that stand over a home's sessions (session-stop-facts.ts), given as hostActs is. Absent: none is known. */
  sessionStopsOf?: typeof sessionStopsOf
  /** The cloud companion leads this Walnut here as this machine's own Walnut server (its claim said so, leader-book). Absent: never. */
  ledByOwnServer?: (home: string) => boolean
  /** A person's words with the note of the card they came from (core/org/card-note.ts), given as hostActs is. Absent: the words alone, as before. */
  cardNote?(text: string, sent: CardSent): string
  /** The label of a test run's call (lib/test-run-label.ts), given as hostActs is. Absent: any value is one. */
  testRunLabel?: typeof parseTestRunLabel
  /** The request id a message names (src/lib/op-call-id.ts), given as hostActs is. Absent: a fresh id, as before. */
  requestIdOf?: typeof requestIdOfMessage
  /** The requests this host's sessions opened at a leader (opened-requests-core.ts), given as hostActs is. Absent: only a list names them, as before. */
  openedRequests?: typeof createOpenedRequests
  /**
   * The v2 kinds the leading Mac drains (`leader.configure {drains}`), or null for a Mac
   * that sent none: then only v1 kinds are written, and only the v1 prefix is drainable.
   */
  drainsOf?: (home: string) => string[] | null
  /** Pending records per Walnut before a write is refused (default OFFLINE_MAX_RECORDS). */
  maxRecords?: number
  /** Pending delivery and resume records per Walnut that keep a person's words, the newest (default 500, deliverHuman). */
  maxKeptWords?: number
}

/** A message the leader routes to a session of this host (`leader.deliver`). */
export type LeaderDelivery =
  | {
    kind: 'peer'
    /** The sender, on another host. */
    from: { sid: string; taskId?: string; title?: string; host: string }
    /** A task id (or unique prefix) or a session id on this host. */
    to: string
    text: string
    title?: string
    expect_reply?: boolean
    reply_timeout?: number
    /** A COMPLETE target takes the message only forced, with a reason. */
    force?: boolean
    reason?: string
    messageId?: string
    /**
     * The leader lets a session stopped here be started with this message (`leader-deliver-start-v1`,
     * startForMessage), by the rules of a message of this host's own. Absent (an older leader): refused,
     * and the sender's host keeps the message for the primary, as before.
     */
    start?: boolean
  }
  | {
    kind: 'text'
    /** A session of this Walnut on this host. */
    toSid: string
    /** Already built (a reply envelope, a Walnut notice) by the host it came from. */
    text: string
    messageId?: string
    requestId?: string
    reply?: boolean
    fromSessionId?: string
    /** As a peer's `start`, for an answer (`reply`) alone: a notice starts nothing. */
    start?: boolean
  }

/**
 * A sender's words escaped as the server's queue escapes them (core/hints/hint-format.ts
 * escapeHintTags, inlined because this file runs in the daemon): only Walnut's own
 * `<system-reminder>` blocks then read as hints, and display gives the words back as typed.
 */
export function escapeSenderWords(text: string): string {
  if (!/system-reminder/i.test(text)) return text
  return text.replace(/(<|&(?:amp;)*lt;)(\/?)(system-reminder)/gi, (_m, open: string, slash: string, name: string) =>
    `${open === '<' ? '&lt;' : `&amp;${open.slice(1)}`}${slash}${name}`)
}

export function createOfflineHostCore(deps: OfflineHostDeps) {
  /** The score dimensions a reply's `score` carries (peers/structured-reply.ts SCORE_DIMENSIONS). */
  const OFFLINE_SCORE_DIMS = ['function', 'ux', 'ui'] as const

  /**
   * `score` of a reply as the server reads it (structured-reply.ts readScore / scoreProblem): an
   * object of function / ux / ui (any key case) or the text "n/n/n", each 0..10, one decimal.
   * undefined when none was given; null when it is unusable (the server answers 400 for it).
   */
  function offlineScoreOf(v: unknown): Partial<Record<(typeof OFFLINE_SCORE_DIMS)[number], number>> | null | undefined {
    if (v === undefined || v === null) return undefined
    const num = (x: unknown): number | undefined => {
      const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x.trim().replace(/\s*\/\s*10$/, '')) : NaN
      return Number.isFinite(n) && n >= 0 && n <= 10 ? Math.round(n * 10) / 10 : undefined
    }
    let raw: Record<string, unknown>
    if (typeof v === 'string') {
      const parts = v.trim().split(/\s*[/,|]\s*/)
      if (parts.length !== 3) return null
      raw = { function: parts[0], ux: parts[1], ui: parts[2] }
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      raw = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k.toLowerCase(), x]))
      if (Object.keys(raw).some((k) => !(OFFLINE_SCORE_DIMS as readonly string[]).includes(k))) return null
    } else return null
    const out: Partial<Record<(typeof OFFLINE_SCORE_DIMS)[number], number>> = {}
    for (const d of OFFLINE_SCORE_DIMS) {
      if (raw[d] === undefined) continue
      const n = num(raw[d])
      if (n === undefined) return null
      out[d] = n
    }
    return Object.keys(out).length ? out : null
  }

  const { fs, path, kit, rules } = deps
  // The same as the module's escapeSenderWords: the factory body reaches nothing at
  // module scope.
  const escapeSenderWords = (text: string): string => {
    if (!/system-reminder/i.test(text)) return text
    return text.replace(/(<|&(?:amp;)*lt;)(\/?)(system-reminder)/gi, (_m, open: string, slash: string, name: string) =>
      `${open === '<' ? '&lt;' : `&amp;${open.slice(1)}`}${slash}${name}`)
  }
  // matchIdRef / refNamesId of src/lib/id-ref.ts, inlined for the same reason: the
  // item whose id IS the reference wins, and only when none does is it a prefix.
  const matchIdRef = <T,>(items: readonly T[], ref: string, idOf: (item: T) => string): T[] => {
    const byPrefix: T[] = []
    for (const item of items) {
      const id = idOf(item)
      if (id === ref) return [item]
      if (ref && id.startsWith(ref)) byPrefix.push(item)
    }
    return byPrefix
  }
  const refNamesId = (ref: string | null | undefined, id: string, exactExists: boolean): boolean =>
    !!ref && (id === ref || (!exactExists && id.startsWith(ref)))
  // OFFLINE_MAX_RECORDS (module scope, so the twins and the journal store share it): not
  // referenced here, the factory body is inlined as text.
  const MAX_RECORDS = deps.maxRecords ?? 10_000
  /** A person's words kept on pending delivery and resume records, per Walnut: past it the oldest record keeps no words (keptWordsBound). */
  const MAX_KEPT_WORDS = deps.maxKeptWords ?? 500
  const MAX_ARGS_BYTES = 256 * 1024
  const WRITE_BUDGET = 30
  const WRITE_WINDOW_MS = 60_000
  /** Waits before running a write again that another process's journal lock refused (whenUnlocked). */
  const LOCK_RETRY_MS = [100, 300, 900]
  const DRAIN_BATCH = 200
  const QUEUED_OPS = ['task_update', 'task_complete']
  /** The reads the companion answers for its own machine that would show what is held here, by what they would show (withHeldHere). */
  const HELD_NOT_SHOWN: Readonly<Record<string, ReadonlyArray<'tasks' | 'letter' | 'agent-memory'>>> = {
    org_get: ['tasks'], api: ['tasks', 'letter', 'agent-memory'], human_inbox_list: ['letter'], agent_memory_read: ['agent-memory'],
  }
  /**
   * The held calls (holdWrite) that change what a read of the same task shows, by op: the reads, and the words
   * for one of them. A task's note added to while the server is away read back as it was, with no word of it.
   */
  const HELD_CALL_READ_BY: Readonly<Record<string, { reads: readonly string[]; what: string }>> = {
    task_note_write: { reads: ['task_get', 'task_get_bulk'], what: 'an addition to the note' },
    agent_memory_write: { reads: ['agent_memory_read'], what: 'a change of its MEMORY.md folder' },
    agent_skill_write: { reads: ['agent_skill_read'], what: 'a change of its skills' },
    brief_write: { reads: ['task_get', 'task_get_bulk'], what: 'a change of its brief' },
    board_set: { reads: ['board_get'], what: 'a change of its Board' }, board_edit: { reads: ['board_get'], what: 'a change of its Board' },
    board_post: { reads: ['board_get'], what: 'a post on its Board' }, board_post_delete: { reads: ['board_get'], what: 'a post taken off its Board' },
    board_project_set: { reads: ['board_get'], what: 'a change of its Board' }, board_lanes_set: { reads: ['board_get'], what: 'a change of its Board\'s lanes' },
    board_card_set: { reads: ['board_get'], what: 'a change of a card on its Board' },
  }
  /**
   * The ops held while nothing can take them (holdWrite), by when the hold is asked (HoldWhen) and the
   * drains kind the Mac must take beside `held-op`; the Mac's twin list: offline-handover.ts HELD_OPS.
   *   a message, a memory write   only where nothing took it (held-op)
   *   the set-up calls            a usage_watch write anywhere, a kept-local trigger_create (held-setup)
   *   own-task writes             (held-own-task) anywhere, where their route has no away row for any
   *                               task; as a kept-local refusal only, where this host answers the rest;
   *                               a task note's append anywhere (its replace is answered on this host)
   *   an approval ask             (held-ask) anywhere, as a note of the step only (holdAwayAsk): the
   *                               leader tells the session to take it again, nothing of it is replayed
   * Never held: task_create and folder_create (their caller needs the new id now), a MEMORY.md replace
   * refused as kept local (away-op-decisions.ts says why, the hold ratchet checks it).
   */
  const OWN = 'held-own-task'
  const ASK = 'held-ask'
  const HELD_WHEN: Readonly<Record<string, Partial<Record<HoldWhen, string>>>> = {
    // kept_local: a message to a task the Mac keeps local, never the companion's (replica/away-sends.ts).
    task_send: { nothing_took: 'held-op', kept_local: 'held-op' },
    session_send: { nothing_took: 'held-op', kept_local: 'held-op' },
    agent_memory_write: { nothing_took: 'held-op', kept_local: OWN },
    usage_watch: { nothing_took: 'held-setup', nobody_leads: 'held-setup', kept_local: 'held-setup' },
    trigger_create: { kept_local: 'held-setup' },
    agent_skill_write: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    brief_write: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    board_post_delete: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    board_remind: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    board_lanes_set: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    board_card_set: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    thread_create: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    thread_update: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    thread_split: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    thread_file: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    thread_move: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    thread_parent: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    org_report: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    task_watch: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    // An append adds one entry, so run later it overwrites nothing (2026-12-21: refused in the first away
    // window after the companion fix, the only call that was). The leader dates the entry at its replay;
    // the entry itself says when it was written (atCallTime). A Mac that drains held-own-task but predates
    // this row runs it through its queued-write path (newer change wins): never the case in practice, as a
    // host's Walnut server comes from its Mac's own build.
    task_note_write: { nothing_took: OWN, nobody_leads: OWN, kept_local: OWN },
    board_set: { kept_local: OWN },
    board_edit: { kept_local: OWN },
    board_post: { kept_local: OWN },
    board_project_set: { kept_local: OWN },
    approval_request: { nothing_took: ASK, nobody_leads: ASK, kept_local: ASK },
  }
  const HELD_OPS = Object.keys(HELD_WHEN)
  /** The usage_watch actions that write, the only ones held (a read is answered as before). */
  const USAGE_WATCH_WRITES = ['set', 'exempt', 'drop', 'ship']
  const given = (v: unknown): boolean => v !== undefined
  const text = (v: unknown): boolean => typeof v === 'string' && v.trim() !== ''
  /**
   * Which calls of each held op write: only those are held (holdWrite). A read, or a call with nothing
   * to write, whose answer is its whole point, is never held: it is refused as before, and the caller
   * knows it got nothing (round 1 review of the own-task writes: `org_report {}` builds a report and
   * was held as "nothing to redo"). `true`: the op has no read form. An op held with no entry here is
   * never held (tests/replica/away-hold-ratchet.test.ts reads each op's read samples against it).
   */
  const HELD_CALL_WRITES: Readonly<Record<string, true | ((a: Record<string, unknown>) => boolean)>> = {
    task_send: true,
    session_send: true,
    agent_memory_write: true,
    usage_watch: (a) => typeof a.action === 'string' && USAGE_WATCH_WRITES.indexOf(a.action) !== -1,
    trigger_create: true,
    agent_skill_write: (a) => a.delete === true || given(a.description) || given(a.content) || given(a.edits),
    brief_write: (a) => typeof a.content === 'string' || (Array.isArray(a.edits) && a.edits.length > 0),
    board_post_delete: true,
    board_remind: true,
    board_lanes_set: true,
    board_card_set: (a) => given(a.lane) || given(a.summary) || given(a.waiting_on),
    thread_create: true,
    // Its id alone (and the node it is on) changes nothing: the receipt would be all it does.
    thread_update: (a) => Object.keys(a).some((k) => k !== 'id' && k !== 'thread_id' && k !== 'task'),
    thread_split: true,
    thread_file: true,
    thread_move: true,
    thread_parent: true,
    // Alone (or with `of`, `since`) it only builds the report: sent or scheduled, it writes.
    org_report: (a) => a.send === true || text(a.at),
    // Neither `every` nor `off`: the op refuses it, nothing to keep.
    task_watch: (a) => a.off === true || text(a.every),
    // Only an append: a replace is answered on this host, and one it refuses (its content carries the
    // kept entries' header) would replace words the session could not read meanwhile.
    task_note_write: (a) => a.mode === 'append' && text(a.content),
    board_set: true,
    board_edit: true,
    board_post: true,
    board_project_set: (a) => ['title', 'status', 'tasks', 'summary', 'latest', 'next', 'waiting', 'meta'].some((k) => given(a[k])) || a.delete === true,
    // An ask that says what it asks for (the op refuses one that does not).
    approval_request: (a) => text(a.what),
  }
  /**
   * How a held op's executor reads a key (src/ops/arg-hints.ts), as this host has no op registry: a
   * key's spelling, case, `_` and `-` aside, is the key (`waitingOn` is `waiting_on`, `TaskId` is
   * `task`), and an op's other names below (its renamedInput, by spelling too), each only into a key
   * the call did not set. The write test reads a call so (round 2 review: `agent_skill_write {name,
   * text}` is a whole write, `thread_update {threadId}` alone writes nothing; round 3: by spelling).
   */
  const spelling = (k: string): string => k.toLowerCase().replace(/[_-]/g, '')
  /** The keys this host reads in a held call: those of HELD_CALL_WRITES, atCallTime and holdWrite. */
  const HELD_READ_KEYS = [
    'task', 'id', 'action', 'description', 'content', 'edits', 'delete', 'lane', 'summary', 'waiting_on', 'send', 'at', 'since',
    'off', 'every', 'title', 'status', 'tasks', 'latest', 'next', 'waiting', 'meta', 'snooze', 'mode', 'file', 'wait', 'wait_until',
    'in_reply_to',
  ]
  const HELD_ARG_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    agent_memory_write: { text: 'content' },
    agent_skill_write: { text: 'content' },
    thread_create: { summary: 'reply' },
    // A thread op's own `id` is its thread (arg-hints SUBJECT_NAMES).
    thread_update: { thread: 'id', threadid: 'id', summary: 'reply' },
    thread_split: { into: 'merge_into' },
    task_note_write: { note: 'content' },
  }
  function readAs(name: string, key: string): string {
    const s = spelling(key)
    return HELD_ARG_ALIASES[name]?.[s] ?? (s === 'taskid' ? 'task' : HELD_READ_KEYS.find((k) => spelling(k) === s) ?? key)
  }
  /** The keys this host itself sets or drops in a held call (atCallTime, holdWrite), each one its op declares. */
  const HELD_SET_KEYS = ['at', 'since', 'snooze', 'mode', 'file', 'id', 'wait', 'wait_until']
  /**
   * The call as its op reads it; `setOnly`: only a spelling of a key of HELD_SET_KEYS, put under that
   * key in the record (the executor reads it so), every other key kept as given.
   */
  function asOpReads(name: string, a: Record<string, unknown>, setOnly = false): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    const to = (k: string): string => {
      const r = readAs(name, k)
      return !setOnly || (spelling(r) === spelling(k) && HELD_SET_KEYS.includes(r)) ? r : k
    }
    // A key set under its own name wins: the executor renames only into a key the call did not set.
    for (const [k, v] of Object.entries(a)) if (to(k) === k) out[k] = v
    // Else the other name is dropped from the reading (its value is the same, or the op refuses the call); the record keeps it.
    for (const [k, v] of Object.entries(a)) {
      const t = to(k)
      if (t === k) continue
      if (!Object.hasOwn(out, t)) out[t] = v
      else if (setOnly) out[k] = v
    }
    return out
  }
  const DURATION_RE = /^(\d+(?:\.\d+)?)\s*(m|h|d)$/i
  const durationMs = (v: unknown): number | null => {
    const d = typeof v === 'string' ? DURATION_RE.exec(v.trim()) : null
    return d ? Number(d[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000 } as Record<string, number>)[d[2]!.toLowerCase()]! : null
  }
  /**
   * A time the op would take from "now" is the call's, not the replay's (round 1 review): set or
   * converted to the absolute form the op takes, on the leader's clock as this host last measured it.
   * The one change made to a caller's arguments besides what must not replay. False: the call names a
   * time this host cannot turn into the leader's (an `org_report` at "08:00" reads the leader's local
   * clock): not held.
   */
  function atCallTime(home: string, name: string, args: Record<string, unknown>): boolean {
    const now = deps.now() + (leaderOffsets.get(home) ?? 0)
    const iso = (ms: number) => new Date(ms).toISOString()
    // When the user said it (thread_file's `at`, default now).
    if (name === 'thread_file' && !text(args.at)) args.at = iso(now)
    // A snooze for a while: from the call (parseSnoozeUntil takes an ISO time too).
    if (name === 'thread_update' && durationMs(args.snooze) !== null) args.snooze = iso(now + durationMs(args.snooze)!)
    // A note append is dated when the leader replays it (task-manager addNote): the entry says when
    // the session wrote it, so a reader of the note by date is not told the replay time alone.
    if (name === 'task_note_write' && args.mode === 'append' && typeof args.content === 'string' && args.content.trim()) {
      args.content = `${args.content.replace(/\s+$/, '')}\n\n(written ${iso(now)} on this host while the Walnut server was away)`
    }
    if (name === 'org_report') {
      if (text(args.at) && /^\d{1,2}:\d{2}$/.test(String(args.at).trim())) return false
      if (durationMs(args.at) !== null) args.at = iso(now + durationMs(args.at)!)
      if (durationMs(args.since) !== null) args.since = iso(now - durationMs(args.since)!)
      // Unset, `since` is the time he asked (scheduled) or 12 hours before it (sent now).
      if (!text(args.since)) args.since = iso(text(args.at) ? now : now - 12 * 3_600_000)
    }
    return true
  }
  /** A held op that is a message (a message id, the delivery words); the rest are writes. */
  const isMessageOp = (name: string): boolean => name === 'task_send' || name === 'session_send'
  /**
   * Inputs task_update retired (its `retiredInput` in src/ops/tasks.ts): dropped, never a
   * reason to refuse, as the server's executor drops them (an older session still sends
   * wait_report with a park; 2026-10-05 such a replay was refused and lost).
   */
  // waiting_on is no task field: the server's park gate reads it online (sessions/outside-wait.ts)
  // and a queued park is checked again at replay, so it is dropped here, never a refusal.
  const RETIRED_TASK_INPUTS = ['wait_report', 'waiting_on']
  /**
   * What a close says beyond its phase and its score (task_complete's result, evidence and
   * not_done, and the force, reason and user_words of the close gate) rides no away record: a
   * close that says any of them needs the server, never queued with them dropped. The host
   * replica answers the same (replica/write-port.ts taskComplete); away-op-fields.test.ts holds
   * this list to task_complete's own input, so a new input is decided here before it ships.
   */
  const CLOSE_NEEDS_SERVER = ['result', 'evidence', 'not_done', 'force', 'reason', 'user_words']
  /** A value that says something: an empty text or list and a false flag say nothing. */
  const saysSomething = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0)
  /** The fields a task write may queue (task-outbox whitelist plus phase, parent, pinned, focus tier). */
  const QUEUEABLE = [
    'title', 'status', 'phase', 'priority', 'project', 'group_id', 'due_date', 'start_date', 'end_date', 'pinned', 'tags',
    'summary', 'description', 'note', 'sprint', 'unread', 'focus_tier', 'pin_order', 'depends_on', 'wait_until', 'parent_task_id', 'watched_at', 'background_at',
  ]
  const OFFLINE_OPS: Array<{ name: string; title: string; description: string; readonly: boolean; signature: string }> = [
    { name: 'task_get', title: 'Get one task (offline copy)', description: 'A task of a session on this host, from the copy the Walnut server last pushed.', readonly: true, signature: 'id' },
    { name: 'task_list', title: 'List tasks on this host (offline copy)', description: 'Tasks of the sessions on this host, their parents and children.', readonly: true, signature: '[q] [limit]' },
    { name: 'session_list', title: 'List sessions on this host', description: 'This Walnut\'s sessions on this host and whether each is running.', readonly: true, signature: '' },
    { name: 'task_send', title: 'Message a task on this host', description: 'Delivered by this host directly; the target must be running here. Replies and notices work as usual.', readonly: false, signature: 'to text [expect_reply] [reply_timeout] [in_reply_to] [force reason] [messageId]' },
    { name: 'request_get', title: 'Read a reply-request status', description: 'Requests this host holds.', readonly: true, signature: 'id' },
    { name: 'task_update', title: 'Update a task (queued)', description: 'Saved here and applied when the Walnut server reconnects.', readonly: false, signature: 'id ...fields' },
    { name: 'task_complete', title: 'Complete a task (queued)', description: 'Saved here and applied when the Walnut server reconnects.', readonly: false, signature: 'id' },
  ]
  if (deps.boards) {
    OFFLINE_OPS.push(
      { name: 'board_get', title: 'Read your team\'s Board (copy on this host)', description: 'The Board this host keeps for its teams, with the writes made here since.', readonly: true, signature: '[task]' },
      { name: 'board_set', title: 'Write the whole Board (applied here, sent later)', description: 'Applied to this host\'s copy now and to Walnut when the server reconnects.', readonly: false, signature: '[task] html [version]' },
      { name: 'board_edit', title: 'Edit the Board in place (applied here, sent later)', description: 'Exact-string edits, as online; applied to this host\'s copy now and to Walnut when the server reconnects.', readonly: false, signature: '[task] edits [version]' },
      { name: 'board_post', title: 'Post in a Board thread (applied here, sent later)', description: 'Applied to this host\'s copy now and to Walnut when the server reconnects.', readonly: false, signature: '[task] thread text' },
      { name: 'board_project_set', title: 'Set a Board project (applied here, sent later)', description: 'Applied to this host\'s copy now and to Walnut when the server reconnects.', readonly: false, signature: '[task] id ...fields' },
    )
  }
  if (deps.search) {
    OFFLINE_OPS.push({ name: 'search', title: 'Search Walnut (copy on this host)', description: 'Keyword search of the tasks and sessions this host keeps, and its copy of the memory; the server\'s semantic ranking and its transcripts need the server.', readonly: true, signature: 'q [types] [limit]' })
  }
  if (deps.openItems) {
    OFFLINE_OPS.push({ name: 'open_items', title: 'What is still open for your task (copy on this host)', description: 'Unfinished subtasks and pending reply requests, as this host\'s copy has them; also what Walnut puts into your context after a compaction.', readonly: true, signature: '[hook]' })
  }
  // The checks run on this host, so it answers for them itself (create, pause, resume
  // and delete take effect here at once and reach Walnut when the server is back).
  const TRIGGER_WRITE_OPS = ['trigger_create', 'trigger_pause', 'trigger_resume', 'trigger_delete', 'trigger_update']
  if (deps.triggers) {
    OFFLINE_OPS.push(
      { name: 'trigger_list', title: 'List the triggers this host runs', description: 'The triggers this host checks for this Walnut, with their last check and next run, as this host has them now.', readonly: true, signature: '' },
      { name: 'trigger_test', title: 'Test a check script on this host', description: 'Run a check once here and report what it printed and whether it would fire; reads and writes no state.', readonly: false, signature: 'run [cwd] [timeoutSeconds] [id]' },
      { name: 'trigger_pause', title: 'Pause a trigger this host runs (applied here, sent later)', description: 'This host stops checking it now; Walnut records the pause when the server reconnects.', readonly: false, signature: 'id' },
      { name: 'trigger_resume', title: 'Resume a trigger paused on this host (applied here, sent later)', description: 'Only a trigger paused here while the server was away; this host checks it again now.', readonly: false, signature: 'id' },
      { name: 'trigger_delete', title: 'Delete a trigger this host runs (applied here, sent later)', description: 'This host stops checking it now; Walnut deletes it when the server reconnects.', readonly: false, signature: 'id' },
    )
  }
  OFFLINE_OPS.push({ name: 'walnut_status', title: 'Walnut status (this host, server away)', description: 'That the Walnut server is not answering this host, how old this host\'s copy is, and what this host answers meanwhile.', readonly: true, signature: '' })
  const OFFLINE_NAMES = OFFLINE_OPS.map((o) => o.name).join(', ')
  /** Reads this host answers from its slice: safe to answer here when the server does not (nothing to apply twice). */
  const READ_OPS = OFFLINE_OPS.filter((o) => o.readonly).map((o) => o.name)
  /** A letter to the user, saved here: only for a Mac that drains `letter` (an older one never would send it). */
  const LETTER_OP = {
    name: 'human_inbox_send', title: 'Send the human a letter (saved here, sent later)',
    description: 'Checked as online and saved on this host; it reaches the user\'s inbox, with its id, when the Walnut server is back. A payload over 1 MB (one that rides in a file) needs the server.',
    readonly: false, signature: 'subject type markdown|html [text] [actions] [task_refs] [pin]',
  }
  /** A trigger armed here: only for a Mac that replays it under the id this host gave it. */
  const TRIGGER_CREATE_OP = {
    name: 'trigger_create', title: 'Create a trigger on this host (runs here now, sent later)',
    description: 'This host starts checking it at once and delivers its fires into sessions here; Walnut records it, with the same id, when the server reconnects. A template trigger, or one for a task or host this host does not hold, needs the server.',
    readonly: false, signature: 'run every prompt description [name] [session] [cwd] [timeoutSeconds] [maxFiresPerDay] [wait] [wait_until] [watches]',
  }
  function createsTriggers(home: string): boolean {
    return !!deps.triggers && typeof deps.triggers.validate === 'function' && drainsKind(home, 'trigger-create')
  }
  /** The ops this host answers for `home` (tools.list, walnut_status): a letter or a new trigger only when the leading Mac drains it. */
  /** A task's MEMORY.md append while away: for a Mac that drains `agent-memory` (offline-merge/apply-agent-memory.ts). */
  const AGENT_MEMORY_OP = {
    name: 'agent_memory_write', title: 'Append to a task\'s MEMORY.md (saved here, applied later)',
    description: 'mode append only: the entry is saved on this host and added to the task\'s MEMORY.md, after what it holds then, when the Walnut server is back. replace and memory folder files need the server.',
    readonly: false, signature: 'content [task] [mode=append]',
  }

  function awayOps(home: string): typeof OFFLINE_OPS {
    const extra = [
      ...(deps.letters && drainsKind(home, 'letter') ? [LETTER_OP] : []),
      ...(createsTriggers(home) ? [TRIGGER_CREATE_OP] : []),
      ...(drainsKind(home, 'agent-memory') ? [AGENT_MEMORY_OP] : []),
    ]
    return extra.length ? OFFLINE_OPS.concat(extra) : OFFLINE_OPS
  }

  /** How long a drained-but-unacked row is left to the server before this host acts on it again. */
  const HANDOVER_GRACE_MS = 60_000
  /** A home's changed copy is written to its file at most this often (persistSlice). */
  const SLICE_WRITE_GAP_MS = 5 * 60_000

  const slices = new Map<string, HostSlice>()
  /**
   * The session ids a copy lists, made once per list (a new copy brings a new one): a follower's
   * read asks ownerOf for every session of the journal, and a walk of 9,000 rows for each held the
   * loop about 0.3 s a time. So a copy's `sessions` is never changed in place.
   */
  const listedSids = new WeakMap<OfflineSliceSession[], Set<string>>()
  function lists(slice: HostSlice, sid: string): boolean {
    let sids = listedSids.get(slice.sessions)
    if (!sids) { sids = new Set(slice.sessions.map((s) => s.sid)); listedSids.set(slice.sessions, sids) }
    return sids.has(sid)
  }
  /** The asOf last written per home: an unchanged copy's newer asOf is written at most once a day. */
  const writtenAsOf = new Map<string, number>()
  /** When each home's copy was last written to its file, and the homes whose newer copy waits for its gap to end. */
  const sliceWrittenAt = new Map<string, number>()
  const sliceDue = new Set<string>()
  const journal = deps.journal!
  const writes = new Map<string, number[]>()
  /** Rows the server is taking right now (drained, not yet acked): no notice from here. */
  const handingOver = new Map<string, number>()
  /**
   * Held closes (holdOwnClose) the leading Mac's drain took, by home, until acked. The Mac may keep
   * one waiting apart (offline-handover.ts waitApart: what the session shipped is not read yet) while
   * the records after it drain on; it then holds this host away no more (pendingHandover; round 2
   * review, N1: it kept every session here journaling and holding for minutes after the Mac was back).
   * Still one record here: a close while the Mac is away again finds it (heldCloseOf). In memory:
   * after a restart it holds the host away again until the next drain takes it.
   */
  const heldClosesTaken = new Map<string, Set<number>>()
  /**
   * Records the leading Mac read and leaves here until something else reaches it (`offline.ack` `waits`): a
   * session started here for a task another place recorded, and what it did (offline-handover.ts). That
   * can last as long as the other place is away, so they hold this host away for that session's own
   * calls alone (pendingHandover): what it does goes on being kept behind them, in order. By seq, with
   * the record's op id (a journal may start its numbers again). In memory, as heldClosesTaken.
   */
  const leftWaiting = new Map<string, Map<number, string>>()
  /** The requests this host's sessions opened at a leader, until the leader's list names or settles them (opened-requests-core.ts). */
  const openedRequests = deps.openedRequests?.({ now: deps.now })

  function fail(code: string, message: string, extra?: { retryAfterMs?: number; detail?: unknown }): GatewayResult {
    return { ok: false, error: { code, message, ...(extra ?? {}) } }
  }

  function ok(result: Record<string, unknown>): GatewayResult {
    return { ok: true, result }
  }

  function file(kind: 'slice' | 'journal', home: string): string {
    return path.join(deps.dir, `${kind}-${deps.keyOf(home)}.json`)
  }

  function writeAtomic(target: string, value: unknown): void {
    try {
      fs.mkdirSync(deps.dir, { recursive: true, mode: 0o700 })
      const tmp = `${target}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 })
      fs.renameSync(tmp, target)
    } catch (err) {
      deps.log('warn', 'offline host: persist failed', { file: target, error: (err as Error).message })
    }
  }

  function readJson<T>(target: string): T | null {
    try { return JSON.parse(fs.readFileSync(target, 'utf8')) as T } catch { return null }
  }

  /** Load every persisted slice (the journal store loads its journals itself, slice or not). */
  function load(): void {
    let names: string[] = []
    try { names = fs.readdirSync(deps.dir) } catch { return }
    for (const name of names) {
      if (!name.startsWith('slice-') || !name.endsWith('.json')) continue
      const slice = readJson<HostSlice>(path.join(deps.dir, name))
      if (!slice || slice.v !== 1 || typeof slice.home !== 'string') continue
      // A copy its home sent before this host knew the home as another's alias: that Walnut's own is kept.
      if (deps.canonical && deps.canonical(slice.home) !== slice.home) continue
      // Read again after the boot migration copied slices here: a copy a Mac sent since wins.
      const mine = slices.get(slice.home)
      if (mine && Number(mine.asOf ?? 0) >= Number(slice.asOf ?? 0)) continue
      slices.set(slice.home, slice)
      writtenAsOf.set(slice.home, Number(slice.asOf ?? 0))
    }
  }

  /** The request rows and settled copies kept beside the records (a live object). */
  function journalOf(home: string): { rows: Record<string, OfflineRequestRow>; settledCopies: string[] } {
    return journal.state(home) as { rows: Record<string, OfflineRequestRow>; settledCopies: string[] }
  }

  function persistJournal(home: string): void {
    journal.persist(home)
  }

  /** The pending records of a home, in seq order (folded: one per op). */
  function recordsOf(home: string): OfflineJournalRecord[] {
    return journal.records(home) as unknown as OfflineJournalRecord[]
  }

  /** The kinds the leading Mac drains, or null for a Mac that sent none. */
  function drainsOf(home: string): string[] | null {
    try { return deps.drainsOf ? deps.drainsOf(home) : null } catch { return null }
  }

  function drainsKind(home: string, kind: string): boolean {
    const kinds = drainsOf(home)
    return !!kinds && kinds.indexOf(kind) !== -1
  }

  // Distributive over the union: an `Omit` of the whole union would collapse it.
  type NewRecord = OfflineRecord extends infer R ? R extends OfflineRecord ? Omit<R, 'seq' | 'at' | 'online'> : never : never

  /**
   * Save one record. A refusal (full disk, a lost lock, a daemon that no longer owns its
   * dir) is answered, never swallowed: a queued write tells its caller (journal_unwritable).
   */
  function append(
    home: string, record: NewRecord | (OfflineRecordV2 & Record<string, unknown>), online = false,
    opts: { actor?: import('./offline-journal-core.js').JournalActor; opId?: string; coalesce?: boolean; limit?: boolean; admit?: () => GatewayResult | null } = {},
  ): import('./offline-journal-core.js').AppendResult {
    const kind = (record as { kind: string }).kind
    if (kind === 'row' || kind === 'settle') journal.markDirty(home)
    // A delivery this host led with the routing notice tells the server it was said.
    if (kind === 'delivery') {
      const mid = (record as { messageId?: unknown }).messageId
      const due = typeof mid === 'string' ? routedMids.get(mid) : undefined
      if (due) { routedMids.delete(mid as string); (record as { routingTold?: string }).routingTold = due }
    }
    const callerSid = (record as { callerSid?: unknown }).callerSid
    const actor = opts.actor ?? (typeof callerSid === 'string' && callerSid ? { kind: 'session' as const, sid: callerSid } : undefined)
    const r = journal.append(home, record as unknown as Record<string, unknown>, {
      online, coalesce: opts.coalesce === true, ...(actor ? { actor } : {}), ...(opts.opId ? { opId: opts.opId } : {}),
      ...(opts.limit ? { limit: true } : {}),
      ...(opts.admit ? { admit: opts.admit as () => { ok: false; error: { code: string; message: string; retryAfterMs?: number } } | null } : {}),
    })
    if (!r.ok) {
      // A lock another process holds is logged per try by whenUnlocked and by the journal.
      if (r.code === 'journal_unwritable' && r.why !== 'locked') deps.log('error', 'offline host: journal write refused', { home, kind, code: r.code, why: r.why, error: r.message })
      if (r.code === 'queue_full') noteFull(home, kind)
      return r
    }
    notePeak(home)
    if (!r.duplicate) { try { deps.onJournal?.(home) } catch { /* a notify failure never loses the record */ } }
    return r
  }

  // ── how full the journal came (Walnut Health hears it with the next drain: offline.drain `fill`) ──
  /** Per Walnut, since the drain that last reported it: the most records waiting at once, and writes refused as full. */
  const fill = new Map<string, { peak: number; refused: number }>()
  const fillOf = (home: string) => { const f = fill.get(home) ?? { peak: 0, refused: 0 }; fill.set(home, f); return f }
  function notePeak(home: string): void {
    const f = fillOf(home)
    const n = journal.size(home)
    if (n > f.peak) {
      // Logged once as it crosses 80%: the Mac is told at its next drain, nobody can be before.
      if (f.peak < MAX_RECORDS * 0.8 && n >= MAX_RECORDS * 0.8) deps.log('warn', 'offline host: the journal for the Walnut server is nearly full', { home, records: n, max: MAX_RECORDS })
      f.peak = n
    }
  }
  function noteFull(home: string, kind: string): void {
    const f = fillOf(home)
    f.refused++
    // Never a silent refusal: the caller hears queue_full, and the log says so once per 100.
    if (f.refused % 100 === 1) deps.log('error', 'offline host: the journal for the Walnut server is full; writes are refused until it drains', { home, kind, refused: f.refused, max: MAX_RECORDS })
  }

  function refusal(r: import('./offline-journal-core.js').AppendResult): GatewayResult | null {
    if (r.ok) return null
    return fail(r.code, r.message, { ...(r.retryAfterMs !== undefined ? { retryAfterMs: r.retryAfterMs } : {}), ...(r.why ? { detail: { why: r.why } } : {}) })
  }

  const lockRefused = (r: GatewayResult): boolean =>
    !r.ok && r.error.code === 'journal_unwritable' && (r.error.detail as { why?: unknown } | undefined)?.why === 'locked'

  /**
   * One queued write, run again off the loop while another process holds the journal lock
   * (LOCK_RETRY_MS, about 1.3 s in all): the lock's sync spin keeps its 250 ms bound, since
   * it holds this daemon's loop, and the caller's answer waits instead. CI run 39591505260:
   * two daemons on one journal on a loaded runner, and one write was refused. A locked
   * refusal is thrown before anything is written (and before the write budget is charged),
   * so running the write again never makes a second record. Only `why: 'locked'`: a full
   * disk or a lost dir answers at once.
   */
  async function whenUnlocked(home: string, op: string, run: () => GatewayResult): Promise<GatewayResult> {
    const t0 = Date.now()
    let r = run()
    for (const ms of LOCK_RETRY_MS) {
      if (!lockRefused(r)) return r
      deps.log('warn', 'offline host: the journal is locked by another process; trying the write again', { home, op, waitedMs: Date.now() - t0, retryInMs: ms })
      await new Promise((resolve) => setTimeout(resolve, ms))
      r = run()
    }
    if (lockRefused(r)) deps.log('error', 'offline host: the journal stayed locked; write refused', { home, op, waitedMs: Date.now() - t0 })
    return r
  }

  function configure(slice: HostSlice): { changed: boolean } {
    if (!slice || slice.v !== 1 || typeof slice.home !== 'string' || !slice.home) throw new Error('host.slice: bad slice')
    const prev = slices.get(slice.home)
    const late = Object.entries(prev?.left ?? {}).filter(([, at]) => at > Number(slice.asOf ?? 0))
    if (late.length) { asSent.set(slice.home, slice); slice = withoutLeft(slice, Object.fromEntries(late)) }
    else asSent.delete(slice.home)
    const changed = !prev || prev.hash !== slice.hash
    slices.set(slice.home, slice)
    takenByOwnServer.delete(slice.home)
    // One started here is the copy's from the first copy that lists it: kept beside it, it would still be
    // this Walnut's session once a later copy lets go of it (a task that moved away).
    for (const s of slice.sessions) hostStarted.get(slice.home)?.delete(s.sid)
    if (changed) persistSlice(slice.home)
    else persistAsOf(slice)
    // A settle made offline for a server-owned copy is spoken for once the server
    // stops listing that request as pending: drop the local marker with it.
    // A journal on disk for this Walnut (one migrated, or written by another process) is its own.
    journal.adopt(slice.home)
    const j = journalOf(slice.home)
    const pending = new Set(slice.requests.map((r) => r.id))
    openedRequests?.heardAt(slice.home, slice.asOf)
    openedRequests?.told(slice.home, { asOf: Number(slice.asOf ?? 0), pending })
    if (j.settledCopies.length) {
      // One no list names stays marked while its settle still waits here (the server does not know of
      // the answer yet), and while openedRequests holds it (this copy was made before it was opened).
      const waiting = new Set(recordsOf(slice.home).flatMap((r) => (r.kind === 'settle' ? [r.requestId] : [])))
      const kept = j.settledCopies.filter((id) => pending.has(id) || waiting.has(id) || !!openedRequests?.find(slice.home, id))
      if (kept.length !== j.settledCopies.length) { j.settledCopies = kept; persistJournal(slice.home) }
    }
    return { changed }
  }

  /** By home, the copy as the server sent it while this host reads it without the sessions that left: the next delta is made against it. */
  const asSent = new Map<string, HostSlice>()

  /** A copy without the sessions in `left`. Its hash is no copy's the server sent, so a probe for that one is refused. */
  function withoutLeft(slice: HostSlice, left: Record<string, number>): HostSlice {
    return { ...slice, left, hash: `${slice.hash.replace(/~left$/, '')}~left`, sessions: slice.sessions.filter((s) => left[s.sid] === undefined) }
  }

  /**
   * `sid`'s task runs in another session now (a switch or a move, `at` on the server's clock): nothing for the task starts
   * it here again while the server is away. One small command, on the file at once, where a whole copy waits: for its
   * pace, for a fresh link's first seconds, for a slow link. A copy made later than `at` says whose the session is.
   * False: not noted, for there is no copy to note it on (one may be on its way) or a later one still names it.
   */
  function sessionLeft(home: string, sid: string, at: number): boolean {
    const held = slices.get(home)
    if (held && Number(held.asOf ?? 0) > at) return !held.sessions.some((s) => s.sid === sid)
    hostStarted.get(home)?.delete(sid)
    if (!held) return false
    if (!held.left) asSent.set(home, held)
    slices.set(home, withoutLeft(held, { ...held.left, [sid]: at }))
    writeSliceNow(home)
    return true
  }

  /** The copy the server sent last for `home` (a delta is made against it, host-slice-delta-v1), or undefined. */
  function heldSlice(home: string): HostSlice | undefined {
    return home ? asSent.get(home) ?? slices.get(home) : undefined
  }

  /**
   * This daemon holds exactly the copy `hash` for `home` (a probe, host-slice-probe-v1).
   * Holding it, the copy is as fresh as the Mac's probe: `asOf` moves to its time.
   */
  function holdsSlice(home: string, hash: string, asOf?: unknown): boolean {
    const held = home && hash ? slices.get(home) : undefined
    if (!held || held.hash !== hash) return false
    if (typeof asOf === 'number' && Number.isFinite(asOf) && asOf > Number(held.asOf ?? 0)) { held.asOf = asOf; persistAsOf(held) }
    openedRequests?.heardAt(home, asOf)
    openedRequests?.told(home, { asOf: Number(held.asOf ?? 0), pending: new Set(held.requests.map((r) => r.id)) })
    return true
  }

  /**
   * The Walnuts this host keeps a copy of that are still in use: a server of it was bound
   * here lately (`served`, the week served-walnuts keeps), or its copy was sent or
   * confirmed within `maxAgeMs` (30 days). Older is a Walnut nothing keeps here (a test
   * run's), which says nothing about who calls. Of two or more, those that hold something (a
   * session, task or request) win over an empty one (2026-11-13: an empty copy a test left made two
   * fresh copies, and 90% of the host's outside calls answered "no server"); a Walnut whose own
   * copy is empty (no session here this week) is kept when it is the only fresh one.
   */
  function freshHomes(served?: (home: string) => boolean, now: number = deps.now(), maxAgeMs: number = 30 * 24 * 60 * 60 * 1000): string[] {
    const out: string[] = []
    const holding: string[] = []
    for (const [home, slice] of slices) {
      if (!((served && served(home)) || now - Number(slice.asOf ?? 0) <= maxAgeMs)) continue
      out.push(home)
      if ((slice.sessions?.length ?? 0) + (slice.tasks?.length ?? 0) + (slice.requests?.length ?? 0) > 0) holding.push(home)
    }
    return out.length > 1 && holding.length > 0 ? holding : out
  }

  function persistAsOf(slice: HostSlice): void {
    const at = Number(slice.asOf ?? 0)
    const last = writtenAsOf.get(slice.home)
    if (last !== undefined && at - last < 24 * 60 * 60 * 1000) return
    // A changed copy already waiting for its gap carries this asOf when it is written.
    if (!sliceDue.has(slice.home)) writeSliceNow(slice.home)
  }

  /**
   * The copy held for `home`, to its file now. With `offLoopWrites` (a process manager inside its
   * server, whose thread is the web server's) it is written off the event loop, the newest copy
   * only, one write at a time per file (2026-12-15: a stall flight record of the Mac's server had
   * 248 ms of one hold in this write's writeFileSync, writeAtomic < writeSliceNow). A stop
   * (flushSlices) writes what is queued synchronously, giving up the write still out first; a
   * runtime without it writes at once. The JSON.stringify of the copy still runs on this thread (about 1.2 MB on a busy
   * Mac): not moved.
   */
  function writeSliceNow(home: string): void {
    sliceDue.delete(home)
    const slice = slices.get(home)
    if (!slice) return
    const target = file('slice', home)
    const writer = deps.offLoopWrites
    if (!writer) writeAtomic(target, slice)
    else {
      void writer.write(target, { text: JSON.stringify(slice), mkdir: true, failMsg: 'offline host: persist failed', meta: { file: target } })
    }
    sliceWrittenAt.set(home, deps.now())
    writtenAsOf.set(home, Number(slice.asOf ?? 0))
  }

  /** A slice file of this host (the off-loop writer holds other files too). */
  function isSliceFile(f: string): boolean {
    return path.dirname(f) === deps.dir && path.basename(f).startsWith('slice-')
  }

  /** Resolves once no slice write is queued or out (tests). */
  async function slicesWritten(): Promise<void> {
    await deps.offLoopWrites?.landed({ match: isSliceFile })
  }

  /**
   * A home's changed copy goes to its file: at once when the last write is SLICE_WRITE_GAP_MS old
   * (or the runtime gave no clock), else once, when that gap ends, as the copy held then.
   *
   * Why (2026-12-10): the copy is one JSON file of every task, session and request of a Walnut
   * (1.2 MB on the maintainer's Mac) and a change of any row rewrote all of it: 36 times in ten
   * minutes there, 6 GB a day. Nothing reads the file but this module's own load at start (every
   * answer comes from the copy in memory), so a write that waits loses nothing while the process
   * lives; a stop writes what waits (flushSlices). After a crash the file is at most one gap
   * older than the copy was, and the server's next copy or probe replaces it as before. Only a
   * process manager inside its server is given the clock: there a crash ends both, and the server
   * that starts sends its whole copy at once. One of its own on a host writes every change at
   * once, as before: it may answer for hours with its server away, from the file a crash left.
   */
  function persistSlice(home: string): void {
    const last = sliceWrittenAt.get(home)
    // Never longer than one gap: a clock set back must not hold the write for the time it lost.
    const wait = last === undefined || !deps.later ? 0 : Math.min(last + SLICE_WRITE_GAP_MS - deps.now(), SLICE_WRITE_GAP_MS)
    if (wait <= 0) return writeSliceNow(home)
    if (sliceDue.has(home)) return
    sliceDue.add(home)
    deps.later!(() => { if (sliceDue.has(home)) writeSliceNow(home) }, wait)
  }

  /** The copies still waiting for their gap, written now (a stop, an exit). Returns how many. */
  function flushSlices(): number {
    const homes = [...sliceDue]
    for (const home of homes) writeSliceNow(home)
    // Off the loop those are queued now, beside any copy whose write is still queued or out: all of
    // them are written now, synchronously (the process may end next).
    deps.offLoopWrites?.flushSync(isSliceFile)
    return homes.length
  }

  /**
   * `from` became an alias of `to` (walnut-scope-core.ts declareMove): everything kept here
   * under `from` is `to`'s now, since every later command names `to` (OFFLINE_HOST_STATE lists
   * each map and what this does with it). The copy `from` sent is `to`'s when it is newer, under
   * `to`'s own name; its file stays where it is (the boot load leaves it out), so nothing an
   * older daemon reads moves. The records journaled under `from` before the declared move
   * reached this host move into `to`'s journal (offline-journal-core.ts foldHome: crash-safe,
   * each op id once), where `to`'s drain hands them to the server. Such records are real: a
   * follower's message or reply (follower.peer) and a local session's task_send or reply need
   * only `from`'s copy, which its server can push before its leader.configure, so a delivery,
   * a request row or a settle can land under `from`; the v2 kinds (follower.op) need `from`'s
   * leader record (drainsKind), which exists only once the move is declared. A call still in
   * flight under `from` reads `to`'s journal view afterwards (the store's viewOf).
   */
  function foldHome(from: string, to: string): { moved: number; skipped: number; error?: string } {
    if (!from || !to || from === to) return { moved: 0, skipped: 0 }
    const slice = slices.get(from)
    if (slice) {
      slices.delete(from)
      asSent.delete(from)
      const mine = slices.get(to)
      if (!mine || Number(slice.asOf ?? 0) >= Number(mine.asOf ?? 0)) configure({ ...slice, home: to })
    }
    writtenAsOf.delete(from)
    sliceWrittenAt.delete(from)
    sliceDue.delete(from)
    // The held closes a drain of `from` took move with its records under new seqs: `to`'s next drain takes them again.
    heldClosesTaken.delete(from)
    leftWaiting.delete(from)
    openedRequests?.foldHome(from, to)
    const folded = journal.foldHome(from, to)
    // Sessions started here for `from`: acked ones are known only to this overlay until the Mac's next copy lists them.
    const started = hostStarted.get(from)
    if (started) {
      const m = hostStarted.get(to) ?? new Map<string, OfflineSliceSession>()
      for (const [sid, row] of started) if (!m.has(sid)) m.set(sid, row)
      hostStarted.set(to, m)
      hostStarted.delete(from)
    }
    const f = fill.get(from)
    if (f) {
      const t = fillOf(to)
      t.peak = Math.max(t.peak, f.peak, journal.size(to))
      t.refused += f.refused
      fill.delete(from)
    }
    // `to`'s own clock reading wins: it is the leader that acks `to`'s records.
    const offset = leaderOffsets.get(from)
    if (offset !== undefined && !leaderOffsets.has(to)) leaderOffsets.set(to, offset)
    leaderOffsets.delete(from)
    leaderAckAt.delete(from)
    const waits = noteAwait.get(from)
    if (waits) {
      const m = noteAwait.get(to) ?? new Map<string, number>()
      for (const [k, at] of waits) if (!m.has(k)) m.set(k, at)
      noteAwait.set(to, m)
      noteAwait.delete(from)
    }
    const tookFields = takenByOwnServer.get(from)
    if (tookFields) {
      const mine = takenByOwnServer.get(to) ?? new Map<string, Record<string, unknown>>()
      for (const [id, fields] of tookFields) mine.set(id, { ...fields, ...mine.get(id) })
      takenByOwnServer.set(to, mine)
      takenByOwnServer.delete(from)
    }
    // What the leader took under `from` is in no journal any more: dropped here, a read would miss it until the next copy.
    const taken = threadsTaken.get(from)
    if (taken) {
      const both = [...taken, ...(threadsTaken.get(to) ?? [])].sort((a, b) => Number(a.ackLeaderAt) - Number(b.ackLeaderAt))
      threadsTaken.set(to, both.slice(-THREADS_TAKEN_MAX))
      threadsTaken.delete(from)
    }
    // A view built from records `to` did not hold yet.
    noteViews.delete(from)
    noteViews.delete(to)
    // Keyed `<Walnut's home>\n<id>` (walnutOf): an entry made under `from` before the alias goes under `to`,
    // where a lookup by either name now looks (a hand-off ended under `from` finds its claim).
    for (const map of [onlineClaims, peerInFlight, humanInFlight, answering, resuming] as Array<Map<string, unknown>>) {
      for (const [k, v] of [...map]) {
        if (!k.startsWith(`${from}\n`)) continue
        map.delete(k)
        const moved = `${to}\n${k.slice(from.length + 1)}`
        if (!map.has(moved)) map.set(moved, v)
      }
    }
    if (folded.moved > 0) {
      // A trigger pause or delete journaled under `from` holds now (triggerHolds reads `to`'s records).
      if (deps.triggers) { try { deps.triggers.changed() } catch (err) { deps.log('warn', 'offline host: triggers did not follow a home fold', { error: (err as Error).message }) } }
      // A server of `to` connected now drains what came in.
      try { deps.onJournal?.(to) } catch { /* a notify failure never loses the record */ }
    }
    return folded
  }

  function hasHome(home: string | undefined): boolean {
    return !!home && slices.has(home)
  }

  /** The Walnut whose copy lists this session (at most one: session ids are UUIDs). */
  function ownerOf(sid: string): string | undefined {
    for (const [home, slice] of slices) if (lists(slice, sid)) return home
    for (const [home, started] of hostStarted) if (started.has(sid)) return home
    return undefined
  }

  /** The Walnut whose copy names an ACP session by its worker's runtime id (its journal's name). */
  function runtimeOwnerOf(runtimeId: string): string | undefined {
    if (!runtimeId) return undefined
    for (const [home, slice] of slices) if (slice.sessions.some((s) => s.runtimeId === runtimeId)) return home
    return undefined
  }

  // ── Sessions started here while the Mac was away (WP12, replica-start-v1) ──
  // The slice overlay: a `session` record makes the session this Walnut's on this host
  // (ownerOf, the gateway, follower.send) before the Mac has adopted it, and after its
  // ack until the Mac's next slice lists it. Kept in memory; the pending records rebuild it.
  const hostStarted = new Map<string, Map<string, OfflineSliceSession>>()
  function noteStarted(home: string, s: { sid: string; taskId?: string; title?: string }): void {
    const m = hostStarted.get(home) ?? new Map<string, OfflineSliceSession>()
    m.set(s.sid, { sid: s.sid, ...(s.taskId ? { taskId: s.taskId } : {}), ...(s.title ? { title: s.title } : {}) })
    hostStarted.set(home, m)
  }
  function startedOf(home: string): OfflineSliceSession[] {
    for (const r of recordsOf(home)) if (r.kind === 'session' && !hostStarted.get(home)?.has(r.sid)) noteStarted(home, r)
    const listed = new Set((slices.get(home)?.sessions ?? []).map((s) => s.sid))
    const m = hostStarted.get(home)
    if (!m) return []
    // The Mac's slice lists it now: the slice row wins and this one goes.
    for (const sid of [...m.keys()]) if (listed.has(sid)) m.delete(sid)
    return [...m.values()]
  }
  /**
   * Every session of this Walnut on this host: the copy's, newest first, then the ones started here that it
   * does not list yet. Whoever looks for a session of this host reads this, never the copy's list alone: a
   * session started here is one of this host's to all who ask (tests/providers/started-here-is-a-session.test.ts).
   */
  function sessionsHere(home: string): OfflineSliceSession[] {
    return (slices.get(home)?.sessions ?? []).concat(startedOf(home))
  }
  /**
   * Whether this Walnut's copy names the session, or a `session` record journaled here
   * does (pending, or acked and not yet in the Mac's next copy). Reads the journal, so it
   * holds across a daemon restart, unlike the in-memory overlay alone.
   */
  function knowsSession(home: string, sid: string): boolean {
    if (!sid) return false
    return sessionsHere(home).some((s) => s.sid === sid)
  }

  /** Who asked for a host-started session, or why its record could not be kept (`ahead`: checkSession). */
  function sessionActor(home: string, sid: string, by: unknown, ahead?: number): { ok: true; actor: import('./offline-journal-core.js').JournalActor } | { ok: false; refused: GatewayResult } {
    if (!slices.get(home)) return { ok: false, refused: fail('not_found', 'this host holds no copy for that Walnut') }
    // Who asked: the paired device the replica names (the Mac drops a record of a device
    // no longer paired); absent, the session itself.
    const actor = by === undefined ? { kind: 'session' as const, sid } : actorOf(by, home)
    if (actor === 'older') return { ok: false, refused: fail('needs_leader', 'your Mac runs an older Walnut that cannot take a session a plugin job started later; it needs your Mac', { detail: { why: 'mac_too_old' } }) }
    if (!actor) return { ok: false, refused: fail('bad_request', 'follower.start: bad actor') }
    if (actor.kind === 'device' && !drainsKind(home, 'device-actor')) return { ok: false, refused: fail('needs_leader', 'your Mac runs an older Walnut that cannot take a new ask later; it needs your Mac', { detail: { why: 'mac_too_old' } }) }
    if (!drainsKind(home, 'session')) return { ok: false, refused: fail('needs_leader', 'your Mac runs an older Walnut that cannot take a new ask later; it needs your Mac', { detail: { why: 'mac_too_old' } }) }
    const denied = ahead === undefined ? roomFor(home) : noRoom(home, ahead)
    if (denied) return { ok: false, refused: denied }
    return { ok: true, actor }
  }

  /**
   * Whether a host-started session's record would be kept (noteSession's checks), journaling nothing: the twin
   * asks before it starts a CLI. `ahead`: only a check, with the places its records would take (its task's
   * create too, when that is still to be made); a full journal is then no refused write.
   */
  function checkSession(home: string, sid: string, by?: unknown, person = false, ahead?: number): GatewayResult {
    const a = sessionActor(home, sid, by, ahead)
    if (!a.ok) return a.refused
    // A person's own start (their device, or `person` where no device can be named) passes a full machine, and is counted.
    return (person || a.actor.kind === 'device' ? null : noPlaceFor(home, sid)) ?? ok({ checked: true, sid })
  }

  /**
   * Whether a plain session of a task made here may start (`run: 'task'`): its `session`
   * record would be kept, for a Mac that adopts it as the task's own (`task-start` in its
   * drains; an older Mac would take it for an ask). Journals nothing.
   */
  function checkTaskStart(home: string, sid: string, by?: unknown, person?: boolean, ahead?: number): GatewayResult {
    if (slices.get(home) && !drainsKind(home, 'task-start')) {
      return fail('needs_leader', 'your Mac runs an older Walnut that cannot take a session started here later; it needs your Mac', { detail: { why: 'mac_too_old' } })
    }
    return checkSession(home, sid, by, person, ahead)
  }

  /** How long before its last copy was made the leader may have started a session that copy does not name yet; two clocks apart too. */
  const STARTED_BEFORE_COPY_MS = 60_000
  /**
   * A start of task `taskId` (the write `opId`) where the leader started a session for it here just before
   * it went away, and no list names it yet: this Walnut's from now on. The very create that made the task,
   * asked again: that session is its start (`ok`). Any other start may be the one that made it, or bring
   * words of its own: nobody here can tell, so it is told the session (`detail.sessionId`), which takes its
   * words as the task's own from then on. Null: nothing of it ran here, so it starts here.
   *
   * One the leader had and no session shows, by the call or by the key of the create it is the start of: the
   * leader may be in the middle of it. It starts here all the same where that stays one session: the leader
   * takes this host's for its own (`one-start`), and it would start it here (`placed`: the start names a machine
   * or a folder, so no load moves it). Else it is told that, and waits for the leader.
   *
   * A session from before the leader's last copy, which names it for no task, is none of this task's now.
   *
   * One of another engine (`engine`: its worker, by one-start-core.ts) is judged before any of that: while its worker
   * is here the task has its session, whoever asks and under whatever call, and this host can go on in none. Its
   * worker gone, or the session taken off the task since (the copy names it with another task or none), it stands in
   * the way of the leader's own start alone.
   */
  function taskStarted(home: string, taskId: string, opId: unknown, title?: string, o: { placed?: boolean; engine?: { sid: string; here: boolean } } = {}): GatewayResult | null {
    const copy = slices.get(home)
    const last = (deps.startedForTask?.(home, taskId) ?? [])
      .filter((s) => s.at >= (copy?.asOf ?? 0) - STARTED_BEFORE_COPY_MS || copy?.sessions.some((x) => x.sid === s.sid && x.taskId === taskId)).slice(-1)[0]?.sid
    const made = recordsOf(home).find((r) => r.kind === 'task-create' && (r as { taskId?: unknown }).taskId === taskId) as { opId?: unknown; createKey?: unknown } | undefined
    /** This start is the one of the very create that made the task here. */
    const first = !!made && deps.leaderHad?.sameCall(made.opId, opId) === true
    if (last) noteStarted(home, { sid: last, taskId, ...(title ? { title } : {}) })
    if (last && first) {
      deps.log('info', 'offline host: the leader started this task here before it went away; no second session', { home, taskId, sid: last })
      return ok({ sid: last, taskId })
    }
    if (last) {
      deps.log('info', 'offline host: a start the leader may have made is not made again', { home, taskId, sid: last })
      return fail('start_unconfirmed', `Your Mac started task ${taskId} here before it went away, and this may be that start: session ${last}. Nothing was started now. `
        + 'Read it with task_history. If it does not have your words, send them to the task with task_send, or start the task again as a new call with a message: it goes on in that session.', { detail: { sessionId: last, taskId } })
    }
    const leaderHad = deps.leaderHad?.write(opId) || (first && made?.createKey !== undefined && deps.leaderHad?.key?.(made.createKey) === true)
    const copied = o.engine && copy?.sessions.find((x) => x.runtimeId === o.engine!.sid || x.sid === o.engine!.sid)
    const engineHasIt = o.engine?.here === true && (!copied || copied.taskId === taskId)
    if (!leaderHad && !engineHasIt) return null
    if (o.engine) {
      deps.log('info', 'offline host: the leader started this task here on another engine; no second session', { home, taskId, runtimeId: o.engine.sid, here: o.engine.here })
      return fail('start_unconfirmed', `Your Mac started task ${taskId} here on another engine before it went away. Nothing was started now; once your Mac answers, read it with task_get.`, { detail: { taskId } })
    }
    const yields = drainsKind(home, 'one-start')
    if (yields && o.placed) {
      deps.log('info', 'offline host: a start the leader had is made here; the leader takes this session for its own', { home, taskId })
      return null
    }
    deps.log('info', 'offline host: a start the leader may have made is not made again', { home, taskId })
    return fail('start_unconfirmed', `Your Mac had this start of task ${taskId} before it went away, and no session of it shows here: it may still start it. Nothing was started now. `
      + 'Once your Mac answers, send the very same call again (it runs at most once). '
      + (yields ? `If that cannot wait, start the task as a new call that names its machine: task_start {"id":"${taskId}","host":"<this machine>"}.`
        : 'If that cannot wait, start the task as a new call; your Mac may then start a second session of it.'))
  }

  /** The sessions of a task on this host: the copy's, and the ones started here that it does not list yet. */
  function sessionsOfTask(home: string, taskId: string): string[] {
    return sessionsHere(home).filter((s) => s.taskId === taskId).map((s) => s.sid)
  }

  /** The runs of tasks started here whose record the leader has not taken yet (`run: 'task'`). */
  function startedRuns(home: string): Array<Extract<OfflineRecordV2, { kind: 'session' }>> {
    return recordsOf(home).filter((r) => r.kind === 'session' && (r as { run?: unknown }).run === 'task') as unknown as Array<Extract<OfflineRecordV2, { kind: 'session' }>>
  }

  /**
   * Those runs as the companion that leads this machine hears of them (leader-start-core.ts sessions): each of a
   * task the primary's copy here holds, or one this journal made, with that task's records (`made`, as they are
   * kept: a reader folds them, offline-merge/task-row-fold.ts). A run of any other task is left out: the primary
   * keeps such a task to itself, and says so to this machine by its absence. One the companion itself gave to this
   * machine it knows already, whatever this copy holds.
   */
  function runsForLeader(home: string): Array<{ run: Extract<OfflineRecordV2, { kind: 'session' }>; made?: Array<Record<string, unknown>> }> {
    const runs = startedRuns(home)
    if (runs.length === 0) return []
    const copied = new Set((slices.get(home)?.tasks ?? []).map((t) => t.id))
    const wanted = new Set(runs.filter((r) => r.given !== true).map((r) => r.taskId).filter((id) => !copied.has(id)))
    const madeOf = new Map<string, Array<Record<string, unknown>>>()
    for (const rec of wanted.size ? recordsOf(home) : []) {
      const r = rec as unknown as Record<string, unknown> & { kind: string; args?: { id?: unknown } }
      const id = r.kind === 'op' ? r.args?.id : r.taskId
      if (typeof id !== 'string' || !wanted.has(id)) continue
      if (r.kind === 'task-create') madeOf.set(id, [r])
      else if (r.kind === 'task-fields' || r.kind === 'task-move' || r.kind === 'op') madeOf.get(id)?.push(r)
    }
    return runs.flatMap((run) => (copied.has(run.taskId) || run.given === true ? [{ run }] : madeOf.has(run.taskId) ? [{ run, made: madeOf.get(run.taskId)! }] : []))
  }

  /**
   * Whether a claude-code routine's run may be started here (clock-host-start-v1): its
   * `task-create` and `session` records would be kept, for a Mac that adopts a routine's
   * session (`routine-run` in its drains; an older Mac would take it for an ask). Journals nothing.
   */
  function checkRoutineRun(home: string, sid: string): GatewayResult {
    return routineRoom(home) ?? checkSession(home, sid)
  }

  function routineRoom(home: string): GatewayResult | null {
    if (!slices.get(home)) return fail('not_found', 'this host holds no copy for that Walnut')
    if (!drainsKind(home, 'task-create') || !drainsKind(home, 'session') || !drainsKind(home, 'routine-run')) {
      return fail('needs_leader', 'your Mac runs an older Walnut that cannot take a routine run started here; it waits for your Mac', { detail: { why: 'mac_too_old' } })
    }
    return roomFor(home)
  }

  /**
   * Journal the task a routine run starts on (clock-host-start-v1), under the routine as
   * its actor (`{kind:'trigger', id}`: the Mac files it with a person's defaults, which the
   * fields set: not pinned). `opId` is derived from the run, so a retry is the same record.
   */
  function noteRoutineTask(
    home: string, rec: { taskId: string; fields: Record<string, unknown>; placement: { project?: string } }, opId: string, jobId: string,
  ): GatewayResult {
    const room = routineRoom(home)
    if (room) return room
    if (!OP_ID_RE.test(opId) || !OP_ID_RE.test(rec.taskId) || typeof jobId !== 'string' || !jobId) return fail('bad_request', 'routine task: bad ids')
    const bad = Object.keys(rec.fields).filter((k) => QUEUEABLE.indexOf(k) === -1)
    if (bad.length) return fail('bad_request', `routine task: ${bad.join(', ')} cannot be queued`)
    const record = { kind: 'task-create' as const, taskId: rec.taskId, fields: rec.fields, placement: { ...(typeof rec.placement?.project === 'string' ? { project: rec.placement.project } : {}) }, localOnly: true as const }
    const saved = append(home, record as OfflineRecordV2 & Record<string, unknown>, false, { actor: { kind: 'trigger', id: jobId }, opId, limit: true })
    if (!saved.ok) return refusal(saved) ?? fail('journal_unwritable', 'the routine task was not saved')
    deps.log('info', 'offline host: a routine run made its task here while the Mac is away', { home, taskId: rec.taskId, jobId, seq: saved.seq, ...(saved.duplicate ? { duplicate: true } : {}) })
    return ok({ queued: true, offline: true, kind: 'task-create', seq: saved.seq, taskId: rec.taskId, ...(saved.duplicate ? { duplicate: true } : {}) })
  }

  /**
   * Journal a host-started session (the twin calls this once its CLI runs).
   * Written only for a Mac that drains `session`; an older one: needs_leader mac_too_old.
   */
  function noteSession(home: string, rec: Extract<OfflineRecordV2, { kind: 'session' }>, opId?: string, by?: unknown): GatewayResult {
    const a = sessionActor(home, rec.sid, by)
    if (!a.ok) return a.refused
    const actor = a.actor
    const saved = append(home, rec as OfflineRecordV2 & Record<string, unknown>, false, { actor, ...(opId ? { opId } : {}), limit: true })
    if (!saved.ok) return refusal(saved) ?? fail('journal_unwritable', 'the session record was not saved')
    noteStarted(home, rec)
    deps.log('info', 'offline host: a session started here while the Mac is away', { home, sid: rec.sid, taskId: rec.taskId, seq: saved.seq })
    return ok({ queued: true, offline: true, kind: 'session', seq: saved.seq, sid: rec.sid, taskId: rec.taskId })
  }

  /** A session's own close held whole for the leader (holdOwnClose): an `op` record marked held that names the task it closes. */
  function isHeldCloseRecord(r: { kind: string; held?: unknown; closes?: unknown }): boolean {
    return r.kind === 'op' && r.held === true && typeof r.closes === 'string'
  }

  /**
   * Records made while the server was away that it has not taken yet: while any
   * exist the gateway answers here. A record made while it answered (`online`)
   * holds nothing back: the server drains it before it answers a relayed call. `sid`: the session whose
   * call asks; what waits on the server for a session's task counts for that session alone (leftWaiting),
   * and so does what that session wrote since (the server leaves it behind the session's own record).
   */
  function pendingHandover(home: string | undefined, sid?: string): boolean {
    if (!home) return false
    // Only what the leading Mac can drain counts: a record parked for a newer Mac never
    // pins the gateway (or the follower) away. Nor does a held close its drain took (heldClosesTaken).
    // By its seq AND its shape: a journal that starts its numbers again while this process lives
    // must not have a new record read as a close already taken (round 3 review, R3-2).
    const taken = heldClosesTaken.get(home)
    const waits = leftWaiting.get(home)
    const records = journal.drainableRecords(home, drainsOf(home))
    const waiting = (r: (typeof records)[number]) => waits?.get(r.seq) === String(r.opId ?? '')
    const waitingSids = new Set(waits?.size ? records.filter((r) => r.kind === 'session' && waiting(r)).map((r) => String((r as { sid?: unknown }).sid)) : [])
    return records.some((r) => {
      if (r.online || (taken?.has(r.seq) && isHeldCloseRecord(r))) return false
      const by = (r as { callerSid?: unknown }).callerSid ?? (r.actor?.kind === 'session' ? r.actor.sid : undefined)
      return !(waiting(r) || (typeof by === 'string' && waitingSids.has(by))) || (!!sid && r.kind === 'session' && r.sid === sid)
    })
  }

  /**
   * The answer to a call of a session started here whose record the leader, back, has not taken yet: it
   * waits for its task, so neither side answers for it for a minute or so. What this host holds while nobody
   * leads (a message, a memory write) is held now too, and drains behind the session's own record; for
   * the rest the caller hears what is so, not that nobody is there (2026-12-31 review). Any other call: `r`.
   */
  function whileTakenOver(home: string, callerSid: string, capability: string, payload: Record<string, unknown>, r: GatewayResult): GatewayResult {
    if (r.ok || (r.error.code !== 'hub_unreachable' && r.error.code !== 'needs_leader')) return r
    if (!startedRuns(home).some((s) => s.sid === callerSidOf(home, callerSid))) return r
    const held = r.error.code === 'hub_unreachable' ? holdWrite(home, callerSid, capability, payload) : null
    if (held?.ok && (held.result as { held?: unknown }).held === true && (held.result as { closes?: unknown }).closes === undefined) {
      const does = isMessageOp(String(payload.name)) ? 'delivers this message' : 'makes this write'
      return ok({ ...held.result, outcome: `Held on this host: your Mac is back and is still taking over what was done here. Once it has this session it ${does}, once. Nothing to redo: do NOT resend.` })
    }
    return held ?? fail('hub_unreachable', 'Your Mac is back and is still taking over what was done here while it was away, this session and its task included. Nothing of this call was done: ask again in a minute.')
  }

  /**
   * The server's next batch. `kinds` (journal-v2): the v2 kinds it applies; absent (an old
   * Mac), only the v1 prefix before the first record it cannot take is handed out. `after`: the
   * records past that seq alone (offline-journal-core.ts drain). `leave`: the seqs that stay here for now
   * (a message on its way to the companion, held-sends-core.ts); `more` then says that one comes later.
   */
  function drain(home: string, kinds?: string[] | null, after?: number, leave?: ReadonlySet<number>): { records: OfflineJournalRecord[]; more: boolean; now: number; error?: string; why?: string; fill: { records: number; max: number; peak: number; refused: number } } {
    const out = journal.drain(home, { kinds: Array.isArray(kinds) ? kinds.filter((k) => typeof k === 'string') : null, batch: DRAIN_BATCH, ...(after !== undefined && after > 0 ? { after } : {}), ...(leave?.size ? { leave: (r) => leave.has(r.seq) } : {}) })
    // The server may notice a row it just imported; this host stays quiet on it
    // meanwhile, or the asker could hear twice.
    for (const r of out.records) if (r.kind === 'row') handingOver.set((r as unknown as { row: OfflineRequestRow }).row.id, deps.now())
    for (const r of out.records) {
      if (!isHeldCloseRecord(r)) continue
      const taken = heldClosesTaken.get(home) ?? new Set<number>()
      taken.add(r.seq)
      heldClosesTaken.set(home, taken)
    }
    // How full the journal came while the Mac was away: the Mac tells Walnut Health (offline-handover.ts).
    // Each reply counts since the last one (the Mac adds its rounds up: journal-fill.ts mergeJournalFill).
    const f = fillOf(home)
    const records = journal.size(home)
    const report = { records, max: MAX_RECORDS, peak: Math.max(f.peak, records), refused: f.refused }
    fill.set(home, { peak: records, refused: 0 })
    return { ...(out as unknown as { records: OfflineJournalRecord[]; more: boolean; now: number; error?: string; why?: string }), fill: report }
  }

  function isHandingOver(id: string): boolean {
    const at = handingOver.get(id)
    if (at === undefined) return false
    if (deps.now() - at < HANDOVER_GRACE_MS) return true
    handingOver.delete(id)
    return false
  }

  /** The companion, leading, changed a session's model or effort here: the server takes it on its next drain. */
  function noteSettings(home: string, sid: string, settings: { cliModel?: string; effort?: string; mode?: string }): void {
    append(home, {
      kind: 'settings', sid,
      ...(settings.cliModel ? { cliModel: settings.cliModel } : {}),
      ...(settings.effort ? { effort: settings.effort } : {}),
      ...(settings.mode ? { mode: settings.mode } : {}),
    })
  }

  /** A stopped ACP session was started here again with a message the companion sent it directly: the server looks at it when it is back. */
  function noteEngineStarted(home: string, sid: string, messageId: string): void {
    const taskId = sessionOf(home, sid)?.taskId
    append(home, { kind: 'resume', sid, ...(taskId ? { taskId } : {}), messageId })
  }

  function noteStop(home: string, sid: string, stop: { id: string; requestedAt: string; by: string | undefined; idle: boolean }): void {
    append(home, { kind: 'stop', sid, stopRequestId: stop.id, requestedAt: stop.requestedAt, ...(stop.by ? { by: stop.by } : {}), ...(stop.idle ? { idle: true as const } : {}) })
  }

  /** The last stop asked for `sid` that its server has not taken yet: what a message sent before it is refused by (engine-direct.ts). */
  function pendingStopOf(home: string, sid: string): string | undefined {
    let last: string | undefined
    for (const r of recordsOf(home)) if (r.kind === 'stop' && r.sid === sid) last = r.stopRequestId
    return last
  }

  /** The leading Mac takes a person's session acts later (session-act-core.ts). */
  function takesSessionActs(home: string): boolean { return drainsKind(home, 'session-act') }

  function noteSessionAct(home: string, act: import('./session-act-core.js').SessionActRecord): boolean {
    return append(home, { kind: 'session-act', ...act }, false, { opId: `${act.act}-${act.actId}` }).ok
  }

  function sessionActs(home: string): Array<import('./session-act-core.js').SessionActRecord> {
    return recordsOf(home).filter((r) => (r as { kind: string }).kind === 'session-act') as unknown as Array<import('./session-act-core.js').SessionActRecord>
  }

  /**
   * The server applied (or gave up on) records: `seqs` names them exactly (journal-v2); a
   * number is an old Mac's `upTo`, which drops only seqs a drain handed it. Then the rows
   * it now owns are dropped too.
   */
  /**
   * The leading server's clock minus this host's, per home, measured at its last ack
   * (`leaderNow`, its Date.now() as it sent the ack, after it applied the records). A
   * host replica puts its own time of an ack on the Mac's clock with it, to compare it
   * with a copy manifest's asOf (overlay.ts). The ack's travel makes it short by that
   * delay, which only moves the replica's estimate later than the Mac's ack: never early.
   */
  const leaderOffsets = new Map<string, number>()
  /** That clock itself at the last ack: what a replica that hears of the ack later compares a copy round with (overlay.ts). */
  const leaderAckAt = new Map<string, number>()
  function ack(home: string, req: number | { seqs?: unknown; upTo?: unknown; leaderNow?: unknown; waits?: unknown }): { remaining: number; ignored?: number[]; error?: string } {
    const asked = typeof req === 'number' ? { upTo: req } : (req ?? {})
    if (typeof asked.upTo !== 'number' && !Array.isArray(asked.seqs)) return { remaining: recordsOf(home).length }
    const leaderNow = (asked as { leaderNow?: unknown }).leaderNow
    if (typeof leaderNow === 'number' && Number.isFinite(leaderNow)) {
      leaderOffsets.set(home, Math.round(leaderNow - deps.now()))
      leaderAckAt.set(home, leaderNow)
      openedRequests?.heardAt(home, leaderNow)
    }
    const r = journal.ack(home, { ...(Array.isArray(asked.seqs) ? { seqs: asked.seqs } : {}), ...(typeof asked.upTo === 'number' ? { upTo: asked.upTo } : {}) })
    // WP11: a note the Mac took stays held here until a copy round from after this ack.
    const ackedAt = typeof leaderNow === 'number' && Number.isFinite(leaderNow) ? leaderNow : deps.now() + (leaderOffsets.get(home) ?? 0)
    notesAcked(home, r.acked as unknown as Array<Record<string, unknown>>, ackedAt)
    threadsAcked(home, r.acked as unknown as OfflineJournalRecord[], ackedAt)
    const handed = new Set<string>()
    for (const x of r.acked) if (x.kind === 'row') handed.add((x as unknown as { row: OfflineRequestRow }).row.id)
    for (const x of r.acked) heldClosesTaken.get(home)?.delete(x.seq)
    const waits = (asked as { waits?: unknown }).waits
    if (Array.isArray(waits)) {
      const named = new Set(waits)
      leftWaiting.set(home, new Map(recordsOf(home).filter((x) => named.has(x.seq)).map((x) => [x.seq, String((x as { opId?: unknown }).opId ?? '')])))
    } else for (const x of r.acked) leftWaiting.get(home)?.delete(x.seq)
    // A row whose latest state the server took is the server's now; a later
    // record for it (written during the handover) keeps it here one more round.
    const stillOwed = new Set(recordsOf(home).filter((x) => x.kind === 'row').map((x) => (x as { row: OfflineRequestRow }).row.id))
    const j = journalOf(home)
    let changed = false
    for (const id of handed) {
      handingOver.delete(id)
      if (!stillOwed.has(id) && id in j.rows) { delete j.rows[id]; changed = true }
    }
    if (changed) persistJournal(home)
    return { remaining: r.remaining, ...(r.ignored.length ? { ignored: r.ignored } : {}), ...(r.error ? { error: r.error } : {}) }
  }

  // ── lookups over the copy ──

  /** The task writes this host's journal holds for the server: the fields written, by task, and the tasks made here. */
  function heldTaskWrites(home: string): { overlay: Map<string, Record<string, unknown>>; created: OfflineSliceTask[] } {
    const overlay = new Map<string, Record<string, unknown>>()
    const created: OfflineSliceTask[] = []
    for (const r of recordsOf(home)) {
      if (r.kind === 'task-create') {
        // A task made here (a host-started ask's own), so its session finds it.
        const p = r.placement ?? {}
        created.push({
          ...(r.fields as Record<string, unknown>), id: r.taskId, title: String((r.fields as { title?: unknown }).title ?? ''),
          ...(p.parentTaskId ? { parent_task_id: p.parentTaskId } : {}),
          ...(p.project !== undefined ? { project: p.project } : p.inheritedProject !== undefined ? { project: p.inheritedProject } : {}),
          ...(p.groupId ? { group_id: p.groupId } : {}), ...(p.tier ? { focus_tier: p.tier } : {}),
        } as OfflineSliceTask)
        continue
      }
      if (r.kind === 'task-fields') {
        const cur = overlay.get(r.taskId) ?? {}
        for (const [k, w] of Object.entries(r.fields ?? {})) cur[k] = (w as OfflineFieldWrite).value
        overlay.set(r.taskId, cur)
        continue
      }
      if (r.kind === 'task-move') {
        if (r.tier) { const cur = overlay.get(r.taskId) ?? {}; cur.focus_tier = r.tier; overlay.set(r.taskId, cur) }
        continue
      }
      // A close held whole for the server (holdOwnClose) changed nothing yet: the task reads open.
      if (r.kind !== 'op' || r.held === true || QUEUED_OPS.indexOf(r.op) === -1) continue
      const id = String(r.args.id ?? '')
      const cur = overlay.get(id) ?? {}
      if (r.op === 'task_complete') cur.phase = 'COMPLETE'
      else for (const k of ['title', 'description', 'phase', 'note', 'summary']) {
        if (typeof r.args[k] === 'string') cur[k] = r.args[k]
      }
      overlay.set(id, cur)
    }
    return { overlay, created }
  }

  /**
   * The task fields this machine's own Walnut server took from a session here since the server's last
   * copy (noteTakenByOwnServer), by task: they are in its journal, not in this one, and the copy here is
   * older. Read by this process's own answers alone (its open items, the notices it sends), never said to
   * be held here. In memory: the next copy of the server has them.
   */
  const takenByOwnServer = new Map<string, Map<string, Record<string, unknown>>>()

  /** That server took this task write of a session here. */
  function noteTakenByOwnServer(home: string, name: unknown, rawArgs: unknown): void {
    if (!queuesTaskWrite(name) || !rawArgs || typeof rawArgs !== 'object') return
    const args = readAsExecutor(String(name), rawArgs as Record<string, unknown>) ?? rawArgs as Record<string, unknown>
    const task = resolveTask(home, typeof args.id === 'string' ? args.id : '').task
    if (!task) return
    const built = taskFieldsRecord(home, task, String(name), args, null)
    if ('error' in built) return
    const fields = (built.record as { fields: Record<string, OfflineFieldWrite> }).fields
    const mine = takenByOwnServer.get(home) ?? new Map<string, Record<string, unknown>>()
    mine.set(task.id, { ...mine.get(task.id), ...Object.fromEntries(Object.entries(fields).map(([k, w]) => [k, w.value])) })
    takenByOwnServer.set(home, mine)
  }

  /** Whether this process keeps task write `name` in its own journal while nobody leads (opQueued). */
  function queuesTaskWrite(name: unknown): boolean {
    return QUEUED_OPS.indexOf(String(name)) !== -1
  }

  /**
   * The task writes of the sessions here this journal holds, for the companion that has just said it is
   * this machine's own Walnut server: made while nobody led, they belong in its journal, the one the phone
   * reads and the server drains first. Each goes as it is, with the time and the base of each field. Frozen as a drain freezes them, so a later write never folds into
   * one on its way; one it takes is dropped here (ownServerTook), one it does not stays for the server.
   * Left here: what a close said beyond its phase (its score), and a close that is or may be the session's
   * own, which only the server makes (holdOwnClose). `kept`: the ones it did not take before.
   */
  function taskWritesForOwnServer(home: string, kept: ReadonlySet<number>): Array<{ seq: number; opId: string; rev: number; at: number; op: string; taskId: string; sid: string; fields: Record<string, { base: unknown; value: unknown; at: number }> }> {
    const mayGo = (r: OfflineJournalRecord): boolean => {
      const x = r as unknown as { kind: string; op?: unknown; score?: unknown; report?: unknown; online?: boolean; actor?: { kind?: unknown; sid?: unknown }; taskId?: unknown; fields?: Record<string, OfflineFieldWrite> }
      if (x.kind !== 'task-fields' || kept.has(r.seq) || x.online || !queuesTaskWrite(x.op) || x.score !== undefined || x.report !== undefined) return false
      if (x.actor?.kind !== 'session' || typeof x.actor.sid !== 'string' || typeof x.taskId !== 'string' || !x.fields) return false
      const closes = x.fields.phase?.value === 'COMPLETE' || x.fields.status?.value === 'done'
      const own = sessionOf(home, x.actor.sid)?.taskId
      return !closes || (!!own && own !== x.taskId)
    }
    if (!holdsOwnCloses(home) || !recordsOf(home).some(mayGo)) return []
    // A held message is not frozen by it: frozen, it would read as one the server was handed (heldSends).
    const out = journal.drain(home, { kinds: ['task-fields', 'task-create-keyed', 'start-given'], batch: DRAIN_BATCH, leave: isHeldMessage }).records as unknown as OfflineJournalRecord[]
    // A task's writes go in their order: none past one that stays here.
    const stays = new Set<string>()
    return out.filter((r) => {
      const taskId = String((r as { taskId?: unknown }).taskId ?? '')
      if (!stays.has(taskId) && mayGo(r)) return true
      stays.add(taskId)
      return false
    }).map((r) => {
      const x = r as unknown as { seq: number; opId: string; rev?: number; op: string; taskId: string; at: number; actor: { sid: string }; fields: Record<string, OfflineFieldWrite & { at?: number }> }
      return {
        seq: x.seq, opId: x.opId, rev: x.rev ?? 1, at: x.at, op: x.op, taskId: x.taskId, sid: x.actor.sid,
        fields: Object.fromEntries(Object.entries(x.fields).map(([k, w]) => [k, { base: w.base, value: w.value, at: typeof w.at === 'number' ? w.at : x.at }])),
      }
    })
  }

  /**
   * The companion took these (taskWritesForOwnServer): its journal holds them now, this one does not.
   * `leftOut`: the fields of one, by its seq, that a newer write there stands over: this copy does not show them.
   */
  function ownServerTook(home: string, writes: ReadonlyArray<{ seq: number; op: string; taskId: string; fields: Record<string, { value: unknown }> }>, leftOut: Record<string, unknown> = {}): void {
    const { acked } = journal.ack(home, { seqs: writes.map((w) => w.seq) })
    const gone = new Set(acked.map((r) => r.seq))
    for (const w of writes) {
      const over = leftOut[String(w.seq)]
      const stand = Object.entries(w.fields).filter(([k]) => !(Array.isArray(over) && over.indexOf(k) !== -1))
      if (gone.has(w.seq) && stand.length) noteTakenByOwnServer(home, 'task_update', { id: w.taskId, ...Object.fromEntries(stand.map(([k, f]) => [k, f.value])) })
    }
  }

  /** A message held here for the server (holdWrite). */
  function isHeldMessage(r: { kind: string }): boolean {
    const x = r as { kind: string; op?: unknown; args?: unknown; callerSid?: unknown; held?: unknown }
    return x.kind === 'op' && x.held === true && isMessageOp(String(x.op)) && typeof x.callerSid === 'string' && !!x.args && typeof x.args === 'object'
  }
  /** Who a message goes to: the task it names, as this host's copy knows it, else the words it names it by. */
  function messageTarget(home: string, name: string, args: Record<string, unknown>): string {
    const said = asOpReads(name, args).to
    const to = typeof said === 'string' ? said.trim() : ''
    return (to && (resolveTask(home, to).task?.id ?? sessionOf(home, to)?.taskId)) || to
  }
  /**
   * The messages held here (holdWrite) as the calls they were, in their order, for the companion that leads now and
   * may deliver them (held-sends-core.ts). `mayGo` false: it stays for the server. An answer does (the request it
   * closes is in the server's book), and one a drain handed out: the server may have it in line already.
   */
  function heldSends(home: string): HeldSend[] {
    const handed = journal.handedOut(home)
    return recordsOf(home).filter(isHeldMessage).map((r) => {
      const x = r as unknown as { seq: number; op: string; args: Record<string, unknown>; callerSid: string; callId?: unknown; offeredAt?: unknown }
      return {
        seq: x.seq, callerSid: x.callerSid, to: messageTarget(home, x.op, x.args),
        mayGo: asOpReads(x.op, x.args).in_reply_to === undefined && !handed.has(x.seq),
        payload: { name: x.op, args: x.args, ...(typeof x.callId === 'string' ? { callId: x.callId } : {}) },
        ...(typeof x.offeredAt === 'number' ? { offeredAt: x.offeredAt } : {}),
      }
    })
  }
  /** The target of a message a session here sends now; null: the call is no message to someone it names. */
  function targetOfCall(home: string, payload: Record<string, unknown>): string | null {
    if (!isMessageOp(String(payload.name)) || !payload.args || typeof payload.args !== 'object') return null
    return messageTarget(home, String(payload.name), payload.args as Record<string, unknown>) || null
  }
  /**
   * When a held message was offered to the companion (its record's `offeredAt`), written down before it goes; null
   * takes it off. A record with it may have been delivered: the server asks the target's host before it writes it.
   */
  function heldSendOffered(home: string, seq: number, at: number | null): boolean {
    return journal.restate(home, seq, { offeredAt: at ?? undefined })
  }
  /** The companion delivered it: nothing of it is left for the server to do. False: it is still in the journal (not writable now). */
  function heldSendWent(home: string, seq: number): boolean {
    // The journal lets go only of what it handed out: this one record, as a drain of the server's would take it.
    journal.drain(home, { kinds: ['op'], after: seq - 1, batch: 1 })
    return journal.ack(home, { seqs: [seq] }).acked.length === 1
  }

  function tasksWithOverlay(home: string): OfflineSliceTask[] {
    const slice = slices.get(home)
    if (!slice) return []
    const { overlay, created } = heldTaskWrites(home)
    const taken = takenByOwnServer.get(home)
    const copied = taken ? slice.tasks.map((t) => (taken.has(t.id) ? { ...t, ...taken.get(t.id) } as OfflineSliceTask : t)) : slice.tasks
    const base = copied.concat(created.filter((c) => !slice.tasks.some((t) => t.id === c.id)))
    return base.map((t) => (overlay.has(t.id) ? { ...t, ...overlay.get(t.id), queued_offline: true } as OfflineSliceTask : created.indexOf(t) !== -1 ? { ...t, queued_offline: true } as OfflineSliceTask : t))
  }

  function resolveTask(home: string, ref: string): { task?: OfflineSliceTask; error?: GatewayResult } {
    const id = ref.trim()
    const tasks = tasksWithOverlay(home)
    const exact = tasks.find((t) => t.id === id)
    if (exact) return { task: exact }
    const hits = id.length >= 4 ? matchIdRef(tasks, id, (t) => t.id) : []
    if (hits.length === 1) return { task: hits[0] }
    if (hits.length > 1) {
      return { error: fail('ambiguous_peer', `"${id}" matches ${hits.length} tasks on this host`, { detail: { candidates: hits.map((t) => ({ id: t.id, shortId: t.id, title: t.title })) } }) }
    }
    return {}
  }

  function sessionOf(home: string, sid: string): OfflineSliceSession | undefined {
    return slices.get(home)?.sessions.find((s) => s.sid === sid) ?? startedOf(home).find((s) => s.sid === sid)
  }

  /**
   * A session this host delivers into itself: a CLI live in its registry, and never one the copy
   * marks ACP (its runner is the server's ACP worker; a CLI under its id is a stray, 2026-11-10):
   * that one counts by its worker, and only while no server answers (engineHere).
   * Every same-host delivery decision reads this, never deps.isLive alone (tests/providers/acp-never-native-ratchet.test.ts).
   */
  function liveHere(home: string, sid: string): boolean {
    if (engineHere(home, sid) && deps.engineLive!(sid)) return true
    return deps.isLive(sid) && !sessionOf(home, sid)?.acp
  }

  /** An ACP session this host gives a message to itself: no server answers its Walnut now, this daemon has the way, and the companion's claim said to use it. */
  function engineHere(home: string, sid: string): boolean {
    return !!deps.engineLive && deps.engineDirect?.(home) === true && sessionOf(home, sid)?.acp === true && !deps.serverAnswers?.(home)
  }

  /** The ACP session `sid` names in a copy here, and the worker that runs it (engine-direct.ts). */
  function engineOf(sid: string): { home: string; sid: string; runtimeId: string } | null {
    for (const [home, slice] of slices) {
      const s = slice.sessions.find((x) => x.sid === sid)
      if (s) return s.acp ? { home, sid, runtimeId: s.runtimeId ?? sid } : null
    }
    return null
  }

  /** This Walnut's sessions whose CLI this host delivers into now (liveHere): a trigger fire's candidates for the host's own server. */
  function liveSessionsOf(home: string): string[] {
    return [...new Set(sessionsHere(home).filter((s) => !s.acp).map((s) => s.sid))].filter((sid) => liveHere(home, sid))
  }

  /** The session a gateway caller sid names: an ACP session's runtime id becomes its record id. */
  function callerSidOf(home: string, sid: string): string {
    try {
      if (!sid.startsWith('acp-') || sessionOf(home, sid)) return sid
      return slices.get(home)?.sessions.find((s) => s.runtimeId === sid)?.sid ?? sid
    } catch { return sid }
  }

  /** sid -> the due key this host already led a delivery with (instruction-notice.ts). */
  const routingTold = new Map<string, string>()
  /** messageId -> due key, until that delivery's record is journaled (append). */
  const routedMids = new Map<string, string>()

  /**
   * The text a session spawned before its instructions changed gets: led by the notice while the
   * server says it is due and this host has not delivered it under that key.
   * `restate` (the compaction hook) states it whatever was said before.
   */
  function withTaskRouting(home: string, sid: string, text: string, restate = false, person = false): { text: string; due?: string } {
    const row = sessionOf(home, sid)
    const policy = row?.taskRoutingPolicy
    const due = row?.taskRoutingDue
    // A slash command runs only when the raw input starts with "/".
    if (!policy || !due || text.trimStart().startsWith('/')) return { text }
    if (!restate && routingTold.get(sid) === due) return { text }
    let rest = text.trimStart()
    while (rest.startsWith('<walnut-message ')) {
      const end = rest.indexOf('</walnut-message>')
      if (end < 0) break
      const envelope = rest.slice(0, end + '</walnut-message>'.length)
      if (envelope === policy) return { text }
      rest = rest.slice(end + '</walnut-message>'.length).trimStart()
    }
    if (text.trimEnd().endsWith(`\n\n${policy}`)) return { text }
    // A person's words lead his line, the notice after them (core/sessions/person-words-first.ts).
    const routed = person ? `${text.replace(/\s+$/, '')}\n\n${policy}` : `${policy}\n\n${text}`
    return restate ? { text: routed } : { text: routed, due }
  }

  function markRouted(sid: string, messageId: string, due: string): void {
    routingTold.set(sid, due)
    routedMids.set(messageId, due)
    if (routedMids.size > 200) routedMids.delete(routedMids.keys().next().value as string)
  }

  /**
   * The text with the session's reply tail after it, never on a slash command. A tail line is
   * left out when the text already holds a line of its kind (same opening 12 characters, so a
   * leader's text that carries the full rich instruction does not also get the reminder).
   */
  function withReplyTail(home: string, sid: string, text: string): string {
    const tail = sessionOf(home, sid)?.replyTail
    if (!tail || text.trimStart().startsWith('/')) return text
    // Message-hint blocks (core/hints/hint-format.ts) go whole, once.
    if (tail.includes('<system-reminder>')) return text.includes(tail) ? text : `${text}\n\n${tail}`
    const kinds = new Set(text.split('\n').map((l) => l.trim().slice(0, 12)))
    const missing = tail.split('\n').map((l) => l.trim()).filter((l) => l && !kinds.has(l.slice(0, 12)))
    return missing.length ? `${text}\n\n${missing.join('\n\n')}` : text
  }

  /**
   * A person stopped this session (core/sessions/person-stop.ts): nothing goes into it here but their own
   * words, which end the stop for this host at once (the leader hears of them from the record). Every
   * write into a session here passes one of the two functions below, so the rule stands once. The caller
   * leaves the message to the leader, whose queue holds it.
   */
  const spokenSince = new Map<string, string>()
  function heldForPerson(home: string, sid: string, person: boolean | undefined): DeliverResult | null {
    const stop = sessionOf(home, sid)?.personStop
    if (!stop || spokenSince.get(sid) === stop) return null
    if (person) {
      spokenSince.set(sid, stop)
      if (spokenSince.size > 200) spokenSince.delete(spokenSince.keys().next().value as string)
      return null
    }
    deps.log('info', 'offline host: a person stopped this session; the message is left to the leader', { home, sid })
    // As HELD_FOR_PERSON (host-trigger-target.ts), written out: this factory also runs from its text, with no imports.
    return { ok: false, reason: 'the user stopped this session', notWritten: true }
  }

  async function deliverWithTaskRouting(home: string, sid: string, text: string, messageId: string, o?: { resend?: boolean; person?: boolean }): Promise<DeliverResult> {
    const held = heldForPerson(home, sid, o?.person)
    if (held) return held
    const routed = withTaskRouting(home, sid, withReplyTail(home, sid, text), false, o?.person)
    // `named`: a person's line goes under the uuid its message id gives. A page whose answer was lost sends it
    // to the server again under that uuid: found there, or skipped by the CLI that holds it.
    const how = o?.resend ? { resend: true } : o?.person ? { named: true } : undefined
    const delivered = how ? await deps.deliver(sid, routed.text, messageId, how) : await deps.deliver(sid, routed.text, messageId)
    // A notice the daemon left out (the server's path gave it) is the server's to record.
    if (delivered.ok && routed.due && !delivered.noticeLeftOut) markRouted(sid, messageId, routed.due)
    return delivered
  }

  async function resumeWithTaskRouting(home: string, sid: string, text: string, messageId: string, taskId: string, person = false): Promise<DeliverResult> {
    const held = heldForPerson(home, sid, person)
    if (held) return held
    const routed = withTaskRouting(home, sid, withReplyTail(home, sid, text), false, person)
    const resumed = await whileResuming(home, sid, () => deps.resume!(home, sid, routed.text, messageId, taskId))
    if (resumed.ok && routed.due) markRouted(sid, messageId, routed.due)
    return resumed
  }

  /**
   * The server's expect_reply default (core/sessions/reply-direction.ts): a note up the org reports and
   * asks for no reply. This copy carries the parent links, not org roles, so here "up" is the sender's
   * own leaders; a note to Main or a project's VP keeps the old default (both run beside the server).
   */
  function reportsUp(home: string, fromTaskId: string | undefined, toTaskId: string | undefined): boolean {
    if (!fromTaskId || !toTaskId || fromTaskId === toTaskId) return false
    const byId = new Map(tasksWithOverlay(home).map((t) => [t.id, t] as const))
    const seen = new Set<string>()
    for (let t = byId.get(fromTaskId); t?.parent_task_id && !seen.has(t.id); t = byId.get(t.parent_task_id)) {
      seen.add(t.id)
      if (t.parent_task_id === toTaskId) return true
    }
    return false
  }

  /** A caller is named by its TASK's title, the session's own only without one (as the server: peers/sender-name.ts). */
  function callerIdentity(home: string, sid: string): { title: string; taskId?: string } {
    const row = sessionOf(home, sid)
    const taskId = row?.taskId
    const title = (taskId ? slices.get(home)?.tasks.find((t) => t.id === taskId)?.title?.trim() : undefined) || row?.title || ''
    return { title, taskId }
  }

  function asOf(home: string): string {
    const at = slices.get(home)?.asOf
    return typeof at === 'number' ? new Date(at).toISOString() : 'unknown'
  }

  function offlineNote(home: string): string {
    return `The Walnut server is not reachable from this host right now; this host answered from its copy as of ${asOf(home)}.`
  }

  /** `home` names the ops this host answers for that Walnut (a letter, say); without it, the fixed list. */
  function needsServer(what: string, home?: string): GatewayResult {
    const names = home === undefined ? OFFLINE_NAMES : awayOps(home).map((o) => o.name).join(', ')
    return fail('hub_unreachable', `${what} needs the Walnut server, which is not answering this host right now. Meanwhile this host still answers: ${names}.`)
  }

  const recentWrites = (callerSid: string): number[] => (writes.get(callerSid) ?? []).filter((t) => deps.now() - t < WRITE_WINDOW_MS)

  /** The write limit's refusal of one more write now, or null. It counts nothing: a check asks it alone. */
  function overLimit(callerSid: string): GatewayResult | null {
    const recent = recentWrites(callerSid)
    return recent.length < WRITE_BUDGET ? null
      : fail('throttled', 'too many offline writes, slow down', { retryAfterMs: WRITE_WINDOW_MS - (deps.now() - recent[0]) })
  }

  function admitWrite(callerSid: string): GatewayResult | null {
    const over = overLimit(callerSid)
    if (over) return over
    writes.set(callerSid, [...recentWrites(callerSid), deps.now()])
    return null
  }

  /** Room for `need` more records, or the refusal a full journal gives, counted as a refused write (noteFull). */
  function roomFor(home: string, need = 1): GatewayResult | null {
    const full = noRoom(home, need)
    if (full) noteFull(home, 'room')
    return full
  }

  /** The same, for a check: nothing was asked to be kept, so nothing is counted. */
  function noRoom(home: string, need = 1): GatewayResult | null {
    if (journal.size(home) + need <= MAX_RECORDS) return null
    return fail('queue_full', `this host already holds ${MAX_RECORDS} records for the Walnut server; wait for it to reconnect`, { retryAfterMs: 60_000, detail: { why: 'journal_full' } })
  }

  function messageId(given: unknown): string {
    return typeof given === 'string' && /^qm-[A-Za-z0-9-]{1,64}$/.test(given) ? given : `qm-offline-${deps.randomHex(8)}`
  }

  /**
   * The message id a call's own call id names (src/lib/op-call-id.ts messageIdOfCall, inlined: this
   * factory body references nothing at module scope), or '' with none: a retry of the same call
   * then carries the same message id, here, at the companion and on the asker's host.
   */
  function messageIdOfCallId(rawCallId: unknown): string {
    const callId = typeof rawCallId === 'string' && /^oc-[A-Za-z0-9_-]{8,48}$/.test(rawCallId) ? rawCallId : ''
    return callId ? `qm-host-${callId.slice(3).split('_').join('-')}` : ''
  }

  /** A request's deadline as the server sets it (send-rules.ts): by its target's kind (a lead or Main answers for its teams). */
  function replySecs(home: string, secs: unknown, implicit: boolean, toTaskId: string | undefined): number {
    const target = toTaskId ? tasksWithOverlay(home).find((t) => t.id === toTaskId) : undefined
    return rules.clampReplyTimeoutSecs(typeof secs === 'number' ? secs : undefined, implicit, rules.replyKindOf(target?.org_role))
  }

  /** Whether a delivered send opens a request, by the server's rule (send-rules.ts opensRequest; up the org it reports). */
  function opensRequest(home: string, args: Record<string, unknown>, fromTaskId: string | undefined, toTaskId: string | undefined): boolean {
    const input = rules.ruleInputOf(args)
    return rules.opensRequest(input, rules.directionDecides(input) && reportsUp(home, fromTaskId, toTaskId))
  }

  // ── ops ──

  /** What this host can say of a task's run: its own processes, or that the copy names no session of it. One that runs elsewhere is not known here. */
  function runStateHere(home: string, task: OfflineSliceTask): 'running' | 'stopped' | 'not_started' | 'unknown' {
    const here = sessionsHere(home).filter((s) => s.taskId === task.id || s.sid === task.session_id)
    if (here.some((s) => liveHere(home, s.sid))) return 'running'
    // An ACP session's process is its server's own: this host's list says nothing of it.
    if (here.length) return here.some((s) => s.acp) ? 'unknown' : 'stopped'
    return task.session_id ? 'unknown' : 'not_started'
  }

  function opTaskGet(home: string, args: Record<string, unknown>): GatewayResult {
    const ref = typeof args.id === 'string' ? args.id : ''
    if (!ref) return fail('bad_request', 'task_get needs "id"')
    const { task, error } = resolveTask(home, ref)
    if (error) return error
    if (!task) return needsServer(`Task ${ref} is not in this host's offline copy; reading it`)
    return ok({
      task: { ...task, execution: { state: runStateHere(home, task) } },
      offline: true, as_of: asOf(home),
      outcome: `Task phase: ${task.phase ?? 'unknown'} (offline copy). ${offlineNote(home)}`,
      next: 'Nothing else is required.',
    })
  }

  function opTaskList(home: string, args: Record<string, unknown>): GatewayResult {
    const q = typeof args.q === 'string' ? args.q.trim().toLowerCase() : ''
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(500, Math.floor(args.limit)) : 50
    const all = tasksWithOverlay(home).filter((t) => !q || t.title.toLowerCase().includes(q) || t.id.startsWith(q))
    return ok({
      scope: 'this-host', offline: true, as_of: asOf(home),
      count: Math.min(limit, all.length), total: all.length, truncated: all.length > limit,
      tasks: all.slice(0, limit),
      hint: `${offlineNote(home)} Only tasks of this host's sessions (and their parents and children) are listed.`,
    })
  }

  /**
   * An answer of the companion for its own machine (it is this machine's Walnut server, and is asked
   * first), with what this process still holds for the server: the companion knows none of it.
   *   a task, a list of them   each row shows the fields written here, and only those: the rest of a row
   *                            is the companion's, newer than the slice here; a task made here is told too
   *   any other read of the    says what is held here and is not in it (HELD_NOT_SHOWN)
   *   same data
   */
  function withHeldHere(home: string, payload: Record<string, unknown>, answer: Record<string, unknown>): Record<string, unknown> {
    return withHeldCalls(home, String(payload.name ?? ''), withHeldFields(home, payload, answer))
  }

  function withHeldFields(home: string, payload: Record<string, unknown>, answer: Record<string, unknown>): Record<string, unknown> {
    const name = String(payload.name ?? '')
    const args = (payload.args && typeof payload.args === 'object' ? payload.args : {}) as Record<string, unknown>
    const said = HELD_NOT_SHOWN[name] && (name !== 'api' || String(args.method ?? '').toUpperCase() === 'GET') ? HELD_NOT_SHOWN[name] : null
    if (said) return withHeldNote(home, answer, said)
    if (name !== 'task_get' && name !== 'task_get_bulk' && name !== 'task_list') return answer
    const { overlay, created } = heldTaskWrites(home)
    if (overlay.size === 0 && created.length === 0) return answer
    const asked = (Array.isArray(args.fields) ? args.fields : String(args.fields ?? '').split(',')).map((f) => String(f).trim()).filter(Boolean)
    /** `every`: the row is the whole task, so a field it leaves out as unset is shown; else only what the row shows or the call named. */
    const lay = (row: Record<string, unknown>, every = false): Record<string, unknown> => {
      const held = overlay.get(String(row.id ?? ''))
      if (!held) return row
      const shown = Object.entries(held).filter(([k]) => every || k in row || asked.indexOf(k) !== -1)
      return { ...row, ...Object.fromEntries(shown), queued_offline: true }
    }
    const madeRow = (t: OfflineSliceTask) => ({ id: t.id, title: t.title, phase: t.phase ?? 'TODO', project: t.project ?? null, ...overlay.get(t.id), queued_offline: true })
    if (name === 'task_get') {
      const task = answer.task && typeof answer.task === 'object' ? answer.task as Record<string, unknown> : null
      // With `fields` the answer is the row itself: its id and what was asked.
      if (!task) {
        const row = lay(answer)
        const absent = Array.isArray(row.absent) ? row.absent.filter((f) => !(String(f) in row)) : null
        if (row === answer || absent === null) return row
        const { absent: _none, ...rest } = row
        return absent.length ? { ...rest, absent } : rest
      }
      const held = overlay.get(String(task.id ?? ''))
      if (!held) return answer
      return {
        ...lay(answer), task: lay(task, true),
        ...(typeof held.phase === 'string' && typeof answer.outcome === 'string' ? { outcome: `Task phase: ${held.phase} (set on this machine, which keeps the change for the Walnut server).` } : {}),
      }
    }
    const rows = Array.isArray(answer.tasks) ? answer.tasks as Array<Record<string, unknown>> : null
    if (!rows) return answer
    if (name === 'task_list') {
      const listed = new Set(rows.map((r) => r.id))
      const madeHere = created.filter((t) => !listed.has(t.id)).map(madeRow)
      const shown = { ...answer, tasks: rows.map((r) => lay(r)), ...(madeHere.length ? { made_on_this_machine: madeHere } : {}) }
      // The companion picked and ordered the rows by its own values: a task changed here may belong
      // in the list and be missing, or be listed for a value it no longer has.
      const missing = [...overlay].filter(([id]) => !listed.has(id) && !madeHere.some((t) => t.id === id)).map(([id, f]) => `${id} (${Object.keys(f).join(', ')})`)
      if (!missing.length) return shown
      return { ...shown, not_in_this_answer: `Changed on this machine, which keeps the change for the Walnut server, and may belong in this list: ${missing.slice(0, 10).join('; ')}${missing.length > 10 ? `; and ${missing.length - 10} more` : ''}. task_get shows each as changed.` }
    }
    // An id the companion does not know may be a task made here.
    let found = 0
    const tasks = rows.map((r) => {
      const made = r.error !== undefined ? created.find((t) => t.id === r.id) : undefined
      if (!made) return lay(r)
      found++
      return madeRow(made)
    })
    return { ...answer, tasks, ...(found && typeof answer.errors === 'number' ? { errors: answer.errors - found } : {}) }
  }

  /**
   * A task change on its way to the companion that sets a field back to what it was before a write this
   * process still holds (one the companion did not take over, taskWritesForOwnServer): refused, with the op
   * that takes it. The companion would keep it in its own journal, and of one machine's two journals the
   * server takes the companion's first: it would find the field unchanged and the older write would then
   * win. task_update of the field alone goes to this journal then, in order (daemon-standalone.ts asks
   * this first). Any other value wins there by its time. Null: nothing of the kind.
   */
  function heldFieldRefusal(home: string, payload: Record<string, unknown>): GatewayResult | null {
    const args = (payload.args && typeof payload.args === 'object' ? payload.args : {}) as Record<string, unknown>
    let id: unknown = payload.name === 'task_update' ? args.id : undefined
    let sets: unknown = args
    if (payload.name === 'api' && String(args.method ?? '').toUpperCase() === 'PATCH') {
      id = /^(?:\/api)?\/(?:v1\/)?tasks\/([^/?]+)\/?(?:\?.*)?$/.exec(String(args.path ?? ''))?.[1]
      sets = args.body
    }
    if (typeof id !== 'string' || id.length < 4 || !sets || typeof sets !== 'object') return null
    const said = (v: unknown): string => JSON.stringify(v === null || v === undefined || (Array.isArray(v) && !v.length) ? '' : v)
    const back = new Set<string>()
    for (const r of recordsOf(home)) {
      if (r.kind !== 'task-fields' || r.taskId.indexOf(id) !== 0) continue
      for (const [k, w] of Object.entries(r.fields ?? {})) {
        if (k in sets && said((sets as Record<string, unknown>)[k]) === said((w as OfflineFieldWrite).base)) back.add(k)
      }
    }
    if (!back.size) return null
    const names = [...back].join(', ')
    return fail('bad_request', `This machine still holds an earlier change of ${names} of task ${id} for the Walnut server, and this call would be taken before it. Nothing was changed. Set ${names} back with a task_update of its own: that keeps the order.`)
  }

  /** `answer` with one line naming what is held here of `kinds` and is not in it; as it is when nothing is. */
  function withHeldNote(home: string, answer: Record<string, unknown>, kinds: ReadonlyArray<'tasks' | 'letter' | 'agent-memory'>): Record<string, unknown> {
    const parts: string[] = []
    if (kinds.indexOf('tasks') !== -1) {
      const { overlay, created } = heldTaskWrites(home)
      const names = [...overlay].map(([id, f]) => `task ${id} (${Object.keys(f).join(', ')})`).concat(created.filter((t) => !overlay.has(t.id)).map((t) => `task ${t.id} (made here: "${t.title}")`))
      if (names.length) parts.push(names.slice(0, 20).join('; ') + (names.length > 20 ? `; and ${names.length - 20} more tasks` : ''))
    }
    for (const [kind, words] of [['letter', 'to the user'], ['agent-memory', 'to MEMORY.md']] as const) {
      const n = kinds.indexOf(kind) !== -1 ? recordsOf(home).filter((r) => r.kind === kind).length : 0
      if (n) parts.push(`${n} ${kind === 'letter' ? n === 1 ? 'letter' : 'letters' : n === 1 ? 'addition' : 'additions'} ${words}`)
    }
    return parts.length ? { ...answer, not_in_this_answer: `Written on this machine and kept here for the Walnut server, so not in this answer: ${parts.join('; ')}. It is saved: do not write it again.` } : answer
  }

  /**
   * A read of a task's own texts, by this host or by the companion for it, with a line naming the held calls
   * that change what it shows (HELD_CALL_READ_BY): their words are the server's to apply, so they are not in it.
   */
  function withHeldCalls(home: string, name: string, answer: Record<string, unknown>): Record<string, unknown> {
    if (!Object.values(HELD_CALL_READ_BY).some((h) => h.reads.includes(name))) return answer
    const held = recordsOf(home).flatMap((r) => (r.kind === 'op' ? [r as OfflineJournalRecord & { op: string; args?: unknown; callerSid?: string; held?: boolean }] : [])).filter((r) => r.held === true && HELD_CALL_READ_BY[String(r.op)]?.reads.includes(name))
    if (!held.length) return answer
    const rows = [answer.task, answer, ...(Array.isArray(answer.tasks) ? answer.tasks : []), ...(Array.isArray(answer.items) ? answer.items : [])]
    const shown = new Set(rows.flatMap((r) => { const o = r && typeof r === 'object' ? r as Record<string, unknown> : {}; return [o.id, o.task_id] }).filter((v): v is string => typeof v === 'string' && !!v))
    const byTask = new Map<string, string[]>()
    for (const r of held) {
      const args = asOpReads(String(r.op), (r.args && typeof r.args === 'object' ? r.args : {}) as Record<string, unknown>)
      const ref = [args.id, args.task, args.task_id].find((v): v is string => typeof v === 'string' && !!v) ?? sessionOf(home, String(r.callerSid ?? ''))?.taskId
      const [id, another] = ref === undefined ? [] : matchIdRef([...shown], ref, (x) => x).filter((x) => x === ref || ref.length >= 8)
      if (id && !another) byTask.set(id, [...(byTask.get(id) ?? []), HELD_CALL_READ_BY[String(r.op)]!.what])
    }
    if (!byTask.size) return answer
    const parts = [...byTask].map(([id, what]) => `task ${id}: ${[...new Set(what)].map((w) => { const n = what.filter((x) => x === w).length; return n > 1 ? `${w} (${n} times)` : w }).join(', ')}`)
    const said = `Written on this machine and kept here for the Walnut server, so not in this answer: ${parts.join('; ')}. It is saved: do not write it again.`
    return { ...answer, not_in_this_answer: typeof answer.not_in_this_answer === 'string' ? `${answer.not_in_this_answer} ${said}` : said }
  }

  /** `search` from this host's copy: its tasks (with the writes made here), its sessions, its memory copy. */
  function opSearch(home: string, args: Record<string, unknown>): GatewayResult {
    const slice = slices.get(home)
    const tasks = tasksWithOverlay(home) as Array<OfflineSliceTask & { note?: string; summary?: string }>
    const titleOf = new Map(tasks.map((t) => [t.id, t.title]))
    const sessions = sessionsHere(home).filter((x) => !x.aside).map((x) => ({
      id: x.sid, title: x.title, taskId: x.taskId, taskTitle: x.taskId ? titleOf.get(x.taskId) : undefined,
    }))
    const memory = deps.replica ? deps.replica.memoryDocs(home) : []
    const r = deps.search!.run({ q: args.q, types: args.types, limit: args.limit, tasks, sessions, memory })
    if (!r.ok) return fail('bad_request', r.error)
    const kept = 'the tasks and sessions of this host' + (memory.length > 0 && r.types.indexOf('memory') !== -1 ? ' and its copy of the memory' : '')
    return ok({
      results: r.results, queryTokens: r.tokens, offline: true, degraded: 'offline-keyword', as_of: asOf(home),
      outcome: `${r.results.length} result${r.results.length === 1 ? '' : 's'} from a keyword search of ${kept}. Tasks of other hosts and session transcripts need the server. ${offlineNote(home)}`,
      next: r.results.length > 0 ? 'Open a task with task_get; search notes with note_search.' : 'Try fewer or other words, or note_search for the notes.',
    })
  }

  /** A change of a note is kept on this host now: it holds the notes, and the leading Walnut takes one later. */
  function notesChangeHere(home: string): boolean {
    return !!deps.replica && deps.replica.has(home, 'notes') && drainsKind(home, 'note')
  }

  function opSessionList(home: string): GatewayResult {
    const slice = slices.get(home)
    const sessions = sessionsHere(home).map((s) => ({
      id: s.sid, shortId: s.sid.slice(0, 8), title: s.title ?? null, taskId: s.taskId ?? null,
      host: slice?.host ?? null, status: deps.isLive(s.sid) ? 'running' : 'stopped',
    }))
    return ok({ sessions, offline: true, as_of: asOf(home), hint: `${deps.ledByOwnServer?.(home) ? 'Only the sessions of this machine are listed; the ones on other machines are not known here now. ' : ''}${offlineNote(home)}` })
  }

  /**
   * This Walnut's sessions on this host as the copy names them, for the server
   * this daemon started (follower.sessions, while nobody leads): each one's task
   * as the overlay has it. Lane and environment sessions are left out; how each
   * one runs right now is the daemon's to add.
   */
  function sessionsOf(home: string): { host: string; asOf: string; sessions: Array<{ sid: string; title?: string; taskId?: string; taskTitle?: string; taskPhase?: string }> } | null {
    const slice = slices.get(home)
    if (!slice) return null
    const tasks = new Map(tasksWithOverlay(home).map((t) => [t.id, t]))
    return {
      host: slice.host,
      asOf: asOf(home),
      sessions: sessionsHere(home).filter((s) => !s.aside).map((s) => {
        const task = s.taskId ? tasks.get(s.taskId) : undefined
        return {
          sid: s.sid,
          ...(s.title ? { title: s.title } : {}),
          ...(s.taskId ? { taskId: s.taskId } : {}),
          ...(task ? { taskTitle: task.title, ...(task.phase ? { taskPhase: task.phase } : {}) } : {}),
        }
      }),
    }
  }

  /**
   * A request as this host holds it: its own row, else the slice's, else one its own session opened at
   * the leader that no list has named yet (`opened`, opened-requests-core.ts), read as a slice's row is.
   */
  function findRequest(home: string, id: string): { own?: OfflineRequestRow; copy?: OfflineSliceRequest; opened?: true } {
    const own = journalOf(home).rows[id]
    if (own) return { own }
    const copy = slices.get(home)?.requests.find((r) => r.id === id)
    if (copy) return { copy }
    const opened = openedRequests?.find(home, id)
    return opened ? { copy: opened, opened: true } : {}
  }

  /**
   * A leader (the server, or the companion while it leads) answered a call this host relayed for one
   * of its sessions: the request it opened is known here from now on; what the call closed or answered
   * is not this host's to answer any more.
   */
  function noteLeaderAnswer(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>, result: Record<string, unknown>): void {
    try {
      if (!openedRequests || !home || capability !== 'tools.call') return
      openedRequests.closedBy(home, payload, (ref, taskId) => namesOwnTask(home, taskId, ref))
      openedRequests.forget(home, [result.repliedTo, ...(Array.isArray(result.answered) ? result.answered : [])].filter((x): x is string => typeof x === 'string'))
      const o = openedRequests.openedByAnswer(payload, result)
      const from = o ? callerSidOf(home, rawCallerSid) : ''
      if (!o || !from || from === 'external') return
      const fromTaskId = callerIdentity(home, from).taskId
      const at = deps.now()
      const row: Parameters<typeof openedRequests.note>[1] = {
        id: o.id, fromSessionId: from, ...(fromTaskId ? { fromTaskId } : {}), ...(o.toSessionId ? { toSessionId: o.toSessionId } : {}), ...(o.toTaskId ? { toTaskId: o.toTaskId } : {}),
        preview: kit.requestPreview(o.words), status: 'pending', createdAt: new Date(at).toISOString(),
        deadlineAt: at + replySecs(home, o.args.reply_timeout, o.args.expect_reply === undefined, o.toTaskId) * 1000,
        ...(o.carries ? { carries: true as const } : {}),
      }
      openedRequests.note(home, row)
      deps.log('info', 'offline host: a request a leader opened for a session here is known', { home, requestId: o.id, from, op: payload.name })
    } catch (err) {
      deps.log('warn', 'offline host: a leader\'s answer could not be read for a request', { home, error: (err as Error).message })
    }
  }

  /** An answer relayed to the leader is the leader's from the moment it goes: it may arrive though no word comes back. */
  function noteAnswerRelayed(home: string, capability: string, payload: Record<string, unknown>): void {
    if (openedRequests && home && capability === 'tools.call') openedRequests.forget(home, openedRequests.answeredByCall(payload))
  }

  /**
   * The reply line under a new request, naming the same asker's other open requests to the same
   * target (the server's sameAskerOpen): one answer settles all, read once. From what this host
   * holds: its own rows, and the copy's still unsettled ones.
   */
  function replyTrailer(home: string, row: OfflineRequestRow): string {
    const j = journalOf(home)
    const same = (r: { id: string; fromSessionId: string; toSessionId?: string; toTaskId?: string; status: string }) =>
      r.id !== row.id && r.status === 'pending' && r.fromSessionId === row.fromSessionId
      && ((!!r.toSessionId && r.toSessionId === row.toSessionId) || (!!row.toTaskId && r.toTaskId === row.toTaskId))
    const open = new Map<string, string>()
    for (const r of Object.values(j.rows)) if (same(r)) open.set(r.id, r.createdAt)
    for (const r of slices.get(home)?.requests ?? []) if (same(r) && !j.settledCopies.includes(r.id) && !open.has(r.id)) open.set(r.id, r.createdAt)
    const alsoOpen = [...open.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id]) => id)
    return kit.buildReplyTrailer(row, alsoOpen.length ? { alsoOpen } : undefined)
  }

  function opRequestGet(home: string, args: Record<string, unknown>): GatewayResult {
    const id = typeof args.id === 'string' ? args.id : ''
    if (!/^rq-[a-f0-9]{6,}$/.test(id)) return fail('bad_request', 'request_get needs an rq-… id')
    const { own, copy } = findRequest(home, id)
    if (!own && !copy) return needsServer(`Request ${id} is not held by this host; reading it`)
    const settled = !own && journalOf(home).settledCopies.includes(id)
    const request = own ?? { ...copy!, ...(settled ? { status: 'replied' } : {}) }
    const pending = request.status === 'pending'
    return ok({
      request, offline: true,
      outcome: pending ? 'Still pending: the other session has not answered yet.' : `This request is ${request.status}.`,
      next: pending ? 'Do not poll this; the answer arrives in your session on its own.' : 'Nothing else is required.',
    })
  }

  /**
   * What is still open for the caller's task (core/sessions/open-items.ts), from
   * the copy: its unfinished subtasks, the requests it waits on and the ones it
   * owes, its Board. The compact hook (`hook: 'compact'`) gets the SessionStart
   * hook's JSON, as from the server, so a compaction while the server is away
   * still puts the list back into the session's context.
   */
  function opOpenItems(home: string, callerSid: string, args: Record<string, unknown>): GatewayResult {
    const MAX_SUBTASKS = 20
    const MAX_REQUESTS = 10
    const now = deps.now()
    const ownId = callerIdentity(home, callerSid).taskId
    const tasks = tasksWithOverlay(home)
    const task = ownId ? tasks.find((t) => t.id === ownId) : undefined
    const items: OpenItemsInput = { subtasks: [], moreSubtasks: 0, waitingOn: [], askedOfYou: [] }
    if (task) {
      items.task = { id: task.id, title: task.title }
      // A stored parent id may be a legacy short prefix of the parent's id.
      const ids = new Set(tasks.map((t) => t.id))
      const children = tasks
        .filter((t) => t.id !== task.id && refNamesId(t.parent_task_id, task.id, ids.has(t.parent_task_id ?? '')) && t.phase !== 'COMPLETE')
        .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
      items.subtasks = children.slice(0, MAX_SUBTASKS).map((t) => ({ id: t.id, title: t.title, phase: t.phase ?? 'TODO' }))
      items.moreSubtasks = children.length - items.subtasks.length
      const j = journalOf(home)
      const pending: Array<{ id: string; fromSessionId: string; toSessionId?: string; toTaskId?: string; preview: string; createdAt: string }> = [
        ...Object.values(j.rows).filter((r) => r.status === 'pending'),
        ...(slices.get(home)?.requests ?? []).filter((r) => !j.rows[r.id] && j.settledCopies.indexOf(r.id) === -1),
      ]
      const newest = (a: { createdAt: string }, b: { createdAt: string }) => b.createdAt.localeCompare(a.createdAt)
      items.waitingOn = pending.filter((r) => r.fromSessionId === callerSid).sort(newest).slice(0, MAX_REQUESTS)
        .map((r): OpenWait => ({ id: r.id, to: r.toTaskId ?? (r.toSessionId ? `session ${r.toSessionId.slice(0, 8)}` : 'unknown'), preview: r.preview, createdAt: r.createdAt }))
      items.askedOfYou = pending.filter((r) => r.toSessionId === callerSid || (!!r.toTaskId && r.toTaskId === task.id)).sort(newest).slice(0, MAX_REQUESTS)
        .map((r): OpenAsk => ({ id: r.id, from: sessionOf(home, r.fromSessionId)?.taskId ?? `session ${r.fromSessionId.slice(0, 8)}`, preview: r.preview, createdAt: r.createdAt }))
      const board = deps.boards ? boardWithOverlay(home, task.id) : undefined
      if (board) {
        const msgs = Object.values(board.threads ?? {}).reduce<Array<{ author: string }>>((all, list) => all.concat(list), [])
        items.board = {
          version: board.version, updatedAt: board.updated_at ?? '', threads: Object.keys(board.threads ?? {}).length,
          userMessages: msgs.filter((m) => m.author === 'user').length, marks: Object.keys(board.marks ?? {}).length,
        }
      }
    }
    const text = deps.openItems!.format(items, now)
    // The Stop hook (unanswered-at-stop.ts) is the server's call; this host's copy never holds a turn.
    if (args.hook === 'stop') return ok({})
    // A hook of the instructions' own (the server's instruction-hook-parts.ts): this copy has no parts to give.
    if (args.hook === 'compact' && args.part !== undefined) return ok({})
    // Nor of the user's words: Walnut's record of them is the server's, and they come whole with the next message.
    if (args.hook === 'compact' && (args.words_part !== undefined || args.more_part !== undefined)) return ok({})
    if (args.hook === 'compact') {
      let context = withTaskRouting(home, callerSid, text, true).text
      // Claude Code shows the model only a preview of a hook's text past 10,000 characters (the
      // server's open-items.ts HOOK_CONTEXT_MAX): changes that do not fit come with the next message.
      if (context.length > 9_500) {
        context = ['Walnut changed some of your default instructions since this session started. They are too long to '
          + 'restate here and come in full in front of your next message: where your system prompt differs from them, they win.', text]
          .filter(Boolean).join('\n\n')
      }
      if (args.words_parts !== undefined) context = [WORDS_AWAY_LINE, context].filter(Boolean).join('\n\n')
      context = cutNamed(context, 9_500)
      return ok(context ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } } : {})
    }
    return ok({
      ...items, text, offline: true, as_of: asOf(home),
      outcome: `${text ? 'These are still open for your task' : 'Nothing is open for your task'} (this host's copy). ${offlineNote(home)}`,
      next: 'Read one with task_get; answer a request with task_send in_reply_to.',
    })
  }

  /**
   * The server's rule (send-rules.ts admitRetiredLeadRule): a session's new message to a lead that
   * handed its project over is refused with the lead that took it, unless the caller is that lead or
   * it forces with a reason (which then leads the text). The text to deliver, or the refusal.
   */
  function admitRetiredLead(home: string, callerSid: string, targetTaskId: string | undefined, args: Record<string, unknown>, text: string): { text: string } | { error: GatewayResult } {
    const lead = targetTaskId ? tasksWithOverlay(home).find((t) => t.id === targetTaskId) : undefined
    const now = lead?.handed_over_to
    if (!lead || !now || callerIdentity(home, callerSid).taskId === now.id) return { text }
    const project = (lead.project ?? '').trim()
    const r = rules.admitRetiredLeadRule({
      message: kit.handedOverPointer({ id: lead.id, title: lead.title, project }, now),
      detail: { taskId: lead.id, currentLeadTaskId: now.id, project },
      retired: { lead: { id: lead.id, title: lead.title, ...(lead.phase ? { phase: lead.phase } : {}) } },
    }, rules.ruleInputOf(args), text)
    return 'error' in r ? { error: fail(r.error.code, r.error.message, r.error.detail ? { detail: r.error.detail } : undefined) } : r
  }

  /** This copy's view of a task (queued completions included): is it COMPLETE? */
  function completeTask(home: string, taskId: string | undefined): OfflineSliceTask | undefined {
    if (!taskId) return undefined
    const task = tasksWithOverlay(home).find((t) => t.id === taskId)
    return task?.phase === 'COMPLETE' ? task : undefined
  }

  /**
   * The server's rule (session-send-core.ts admitCompleteTarget), with the same
   * kit function: a session's message to a COMPLETE task needs force + reason.
   * Returns the text to deliver, or the refusal.
   */
  function admitCompleteTarget(home: string, taskId: string | undefined, args: Record<string, unknown>, text: string, mode: 'send' | 'reply'): { text: string } | { error: GatewayResult } {
    const task = completeTask(home, taskId)
    if (!task) return { text }
    const check = kit.checkCompleteTarget({ id: task.id, title: task.title }, args, mode)
    if (!check.ok) return { error: fail(check.code, check.message, { detail: { taskId: task.id, phase: 'COMPLETE' } }) }
    deps.log('info', 'offline host: a complete task is reopened by a forced message', { home, taskId: task.id, mode, reason: check.reason })
    return { text: check.text(text) }
  }

  /** A target with no session here: a COMPLETE task (usually nothing running) says it is complete, else `error`. */
  function completeOr(home: string, taskId: string | undefined, args: Record<string, unknown>, text: string, error: GatewayResult): GatewayResult {
    const complete = admitCompleteTarget(home, taskId, args, text, 'send')
    return 'error' in complete ? complete.error : error
  }

  /**
   * A request this host answered: settled in its copy and journaled, with the reply's score (the
   * server keeps it on the replier's task). `online`: answered while the server answers (handleLocal).
   */
  function settleHere(home: string, id: string, own: OfflineRequestRow | undefined, replierTaskId: string | undefined, rawScore: unknown, online = false, relay?: RelayedSettle): void {
    const given = offlineScoreOf(rawScore)
    const score: OfflineReplyScore | undefined = given && replierTaskId ? { ...given, at: new Date(deps.now()).toISOString(), taskId: replierTaskId } : undefined
    // An answer this host relayed to another host (followerRelayReply): its settle record carries the
    // call's op id and where it went, so a retry of the call is answered from it (handleFollowerPeer).
    const via = relay ? { relayed: relay.relayed } : {}
    const opts = relay?.opId ? { opId: relay.opId } : {}
    if (own) {
      // Open, or settled here without an answer (the turn end's notice, overdue, withdrawn: the
      // server's answersLate): the answer settles it, so the Mac's drain reads it replied too.
      if (answerableHere(home, id, own)) {
        own.status = 'replied'
        own.settledAt = new Date(deps.now()).toISOString()
        append(home, { kind: 'row', row: { ...own }, ...(score ? { score } : {}), ...via }, online, opts)
      }
    } else if (answerableHere(home, id, undefined)) {
      journalOf(home).settledCopies.push(id)
      append(home, { kind: 'settle', requestId: id, status: 'replied', ...(score ? { score } : {}), ...via }, online, opts)
    }
  }

  /**
   * Whether an answer to request `id` still settles it here: this host's own row open, or settled
   * without an answer (the turn end's notice, overdue, withdrawn: the server's answersLate), or a
   * copy this host never answered. Inlined, not imported: this factory body references nothing at
   * module scope. A request answered here once is the server's to answer again (it says "late", or
   * reads the same words as a repeat).
   */
  function answerableHere(home: string, id: string, own: OfflineRequestRow | undefined): boolean {
    if (own) return own.status === 'pending' || own.status === 'notified' || own.status === 'expired' || own.status === 'withdrawn'
    return !journalOf(home).settledCopies.includes(id)
  }

  /**
   * The record of an answer to request `id` this host already sent under message id `mid`: the
   * delivery it wrote here, or the settle of one it relayed to the asker's host. A retry of the
   * same call carries the same message id (its call id names it: messageIdOfCallId here, away-sends.ts
   * sendMessageIdOf), so it is answered from this record and never sent, held or replayed again.
   */
  function answerSentHere(home: string, id: string, mid: string): Record<string, unknown> | undefined {
    const ours = (m: unknown, to: unknown) => m === mid || (typeof to === 'string' && m === partMid(mid, to))
    for (const r of recordsOf(home) as unknown as Array<Record<string, unknown>>) {
      const relayed = r.relayed && typeof r.relayed === 'object' ? r.relayed as Record<string, unknown> : null
      const rowId = r.row && typeof r.row === 'object' ? (r.row as { id?: unknown }).id : undefined
      if (relayed && ours(relayed.messageId, relayed.toSessionId) && (r.requestId === id || rowId === id)) return r
      if (r.kind === 'delivery' && r.reply === true && (r.requestId === id || (Array.isArray(r.also) && r.also.includes(id))) && ours(r.messageId, r.toSessionId)) return r
    }
    return undefined
  }

  /**
   * The message id of one asker's part of an answer to a list (`mid`: the call's own). Named by the asker,
   * never by its place in the list: a retry after a restart finds fewer of the ids listed, and a counted
   * place would be another asker's then, whose record or queue would answer for this one (2026-12-27).
   * Its twin: replica/away-replies.ts partMid.
   */
  function partMid(mid: string, asker: string): string {
    return `${partBase(mid)}${askerTag(asker)}`
  }
  /** What every part of the call `mid` starts with: the id itself, or, too long to carry a tag, its hash. */
  function partBase(mid: string): string {
    return `qm-${mid.length <= 50 ? mid.slice(3) : createHash('sha256').update(mid).digest('hex').slice(0, 40)}-`
  }
  function askerTag(asker: string): string { return asker.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) }

  /** The answer to request `id` held here for the leader, not taken yet: its replay reaches the asker. */
  function answerHeldHere(home: string, id: string): Record<string, unknown> | undefined {
    return (recordsOf(home) as unknown as Array<Record<string, unknown>>).find((r) => {
      if (r.kind !== 'op' || r.held !== true || !isMessageOp(String(r.op)) || !r.args || typeof r.args !== 'object') return false
      const to = asOpReads(String(r.op), r.args as Record<string, unknown>).in_reply_to
      return Array.isArray(to) ? to.includes(id) : to === id
    })
  }

  /**
   * What an answer to request `id` under message id `mid` hears while the leader is away without being
   * sent, or null: it may go. Every away answer asks it right before answerOnce, with no wait in
   * between, whichever way it came (opReply, follower.peer) and whether its asker runs here, is
   * started for it, came up while it waited, or runs on another host. `sent`: this very answer went already.
   */
  function answeredBefore(home: string, id: string, mid: string): { sent: Record<string, unknown> } | { refused: GatewayResult } | null {
    const sent = answerSentHere(home, id, mid)
    if (sent?.unsure === true || brokenOff.has(mid)) return { refused: startMayHaveRun('answer') }
    if (sent) return { sent }
    const held = answerHeldHere(home, id)
    if (held) {
      const m = String((held.args as { messageId?: unknown }).messageId ?? '')
      if (m && (m === mid || mid.startsWith(partBase(m)))) return { refused: ok(heldAnswerOf(home, String(held.op), held, true)) }
      return { refused: fail('already_answered', `An answer to request ${id} is held on this host already and reaches its asker once the Walnut server is back, so this second answer was not sent. `
        + 'Nothing else is required; if it says something new, send it as a plain message (to) instead.') }
    }
    if (answerableHere(home, id, journalOf(home).rows[id])) return null
    return { refused: fail('already_answered', `Request ${id} was answered from this host already while the Walnut server is away, so this second answer was not sent. `
      + 'Nothing else is required; if it says something new, send it as a plain message (to) instead.') }
  }

  /** What a call answering `id` hears when this host gave that answer already (answeredBefore), or null: it may go. */
  function answeredHere(home: string, id: string, mid: string): GatewayResult | null {
    const before = answeredBefore(home, id, mid)
    if (!before) return null
    if ('refused' in before) return before.refused
    const { sent } = before
    const relayed = sent.relayed && typeof sent.relayed === 'object' ? sent.relayed as Record<string, unknown> : null
    deps.log('info', 'offline host: an answer asked again, sent once', { home, requestId: id, messageId: mid, seq: sent.seq })
    return ok({
      delivery: 'queued', offline: true, duplicate: true, targetSessionId: (relayed ? relayed.toSessionId : sent.toSessionId) ?? null, repliedTo: id, messageId: mid,
      ...(relayed ? { viaLeader: true, host: relayed.host ?? null } : {}),
      outcome: `This answer to ${id} was sent once already; it was not sent again. Do NOT resend.`,
      next: 'Nothing else is required.',
    })
  }

  /** The answer to request `id` this host is writing or relaying right now (answerOnce). */
  const answeringNow = (home: string, id: string) => answering.get(`${walnutOf(home)}\n${id}`)

  /** Whether this host gave request `id` an answer already, under message id `mid` or by another call, or holds one. */
  function hasAnswer(home: string, id: string, mid: string): boolean {
    return !!answerSentHere(home, id, mid) || !!answerHeldHere(home, id) || !answerableHere(home, id, journalOf(home).rows[id])
  }

  /**
   * One answer to the requests `ids`, about to be held for the leader: `open`, those it still answers
   * (its replay would reach the asker of any other a second time), or `said`, what the call hears when
   * this host answered every one of them, or is answering it now.
   */
  function openOfAnswer(home: string, ids: readonly string[], mid: string): { open: string[] } | { said: GatewayResult } {
    // One that may have reached its asker with no record of it (the start broke off and its record was
    // taken; relayed with no word back) is never held: it would reach the asker again.
    const mayHave = (id: string) => {
      const { own, copy } = findRequest(home, id)
      const row = own ?? copy
      return [mid, ...(row ? [partMid(mid, row.fromSessionId)] : [])].some((m) => brokenOff.has(m) || relayGone.has(`${id}\n${m}`))
    }
    const open = ids.filter((id) => !answeringNow(home, id) && !hasAnswer(home, id, mid) && !mayHave(id))
    if (open.length) return { open }
    if (ids.every(mayHave)) return { said: startMayHaveRun('answer') }
    // What is held says so before what was sent: that part has not gone.
    const said = answeredHere(home, ids.find((id) => answerHeldHere(home, id)) ?? ids.find((id) => answerSentHere(home, id, mid)) ?? ids[0]!, mid)
    if (said && (said.ok || said.error.code !== 'already_answered' || ids.length === 1)) return { said }
    return { said: said ? fail('already_answered', repliesAnsweredElsewhereWords(ids)) : fail('already_answering', answeringWords(ids.join(', '))) }
  }

  /**
   * Requests an answer is being written or relayed for now, keyed <Walnut's home>\n<request id>: a
   * second answer meanwhile (another call, another op id) would pass answerableHere too, since the
   * first settles only once its write or relay returns, so it is refused (answeringWords) instead of
   * reaching the asker twice (opReply, followerRelayReply). A retry of the SAME call (the same
   * message id) meanwhile is not refused (the refusal would point at an answer its caller lost): it
   * waits for the first run to end and answers 'again', so its caller runs once more from the top and
   * is answered as a later retry is (from the first's record, duplicate).
   */
  const answering = new Map<string, { mid: string; done: Promise<unknown> }>()
  async function answerOnce(home: string, id: string, mid: string, run: () => Promise<GatewayResult>): Promise<GatewayResult | 'again'> {
    const key = `${walnutOf(home)}\n${id}`
    const busy = answering.get(key)
    if (busy && busy.mid === mid) { await busy.done.catch(() => undefined); return 'again' }
    if (busy) return fail('already_answering', answeringWords(id))
    const entry: { mid: string; done: Promise<unknown> } = { mid, done: Promise.resolve() }
    answering.set(key, entry)
    // A fold meanwhile moved it under the Walnut's other name (foldHome): dropped under both.
    try { const done = run(); entry.done = done; return await done } finally { answering.delete(key); answering.delete(`${walnutOf(home)}\n${id}`) }
  }

  function answeringWords(id: string): string {
    return `Another answer to request ${id} is on its way to its asker from this host right now, so this one was not sent. `
      + 'Do NOT send it again: that call\'s own answer says whether it arrived.'
  }

  /** In a list of askers, the requests another call answered or is answering: told never to be sent again. */
  function repliesAnsweredElsewhereWords(ids: readonly string[]): string {
    return `${ids.join(', ')} already had an answer from this host (sent, or on its way, by another call), so this one was not sent for ${ids.length === 1 ? 'it' : 'them'}. `
      + `Do NOT send it again for ${ids.length === 1 ? 'it' : 'them'}.`
  }

  // ── the mechanics of a peer message this host writes (opTaskSend, localSend, follower.peer) ──

  /**
   * The request row of a message this host delivers, with what only this host knows at the moment
   * it is made: a turn under way (the CLI may take the message into it or queue it for the next, so
   * only the NEXT turn end proves it went unanswered), and the stream offset before the write (the
   * tailer may still be catching up on older lines, a startup result or a finished turn, while the
   * delivery is in flight, and none of those answers this message).
   */
  function requestRow(o: { id: string; fromSessionId: string; toSessionId: string; toTaskId?: string; preview: string; secs: number; online: boolean }): OfflineRequestRow {
    const row: OfflineRequestRow = {
      id: o.id,
      fromSessionId: o.fromSessionId,
      toSessionId: o.toSessionId,
      ...(o.toTaskId ? { toTaskId: o.toTaskId } : {}),
      preview: o.preview,
      status: 'pending',
      createdAt: new Date(deps.now()).toISOString(),
      deadlineAt: deps.now() + o.secs * 1000,
      ...(deps.turnActive(o.toSessionId) ? { skipTurnEnds: 1 } : {}),
      ...(o.online ? { online: true as const } : {}),
    }
    const offset = deps.streamOffset(o.toSessionId)
    if (typeof offset === 'number') row.afterV = offset
    return row
  }

  /**
   * A task's peer note this host wrote, as the server reads it off the journal: its open tag (who
   * sent it, its title and request) and the start of its words, so the worker's leader hears of a
   * direction it was not on (org/direction-notice.ts, via offline-handover.ts). Nothing for other text.
   * The server strips codes from them before it quotes a line; the conflict log keeps only their
   * length (offline-merge/words-at-rest.ts).
   */
  function peerOfText(text: string): { peerOpen: string; peerWords: string } | Record<string, never> {
    const open = /^\s*(<walnut-message\b[^>]*>)/.exec(text)?.[1]
    if (!open || open.length > 2000 || !/\bkind="peer-note"/.test(open)) return {}
    const body = text.slice(text.indexOf(open) + open.length).replace(/<\/walnut-message>[\s\S]*$/, '').trim()
    return { peerOpen: open, peerWords: body.slice(0, 300) }
  }

  /**
   * The tail of every peer message this host writes: the reply line under an ask (naming the same
   * asker's other open requests to this target), the row registered BEFORE the write (the envelope
   * that names it can be read at once), the write, the row dropped again when nothing was written,
   * then `row` and `delivery` journaled. `opId`: the delivery record's (a follower's retry key).
   * `start`: the session is stopped and is started with it (startForMessage); a write that broke off
   * part way is journaled `unsure`, so nothing sends it again.
   */
  async function deliverPeer(home: string, p: { fromSessionId: string; toSessionId: string; toTaskId?: string; envelope: string; messageId: string; row?: OfflineRequestRow; online: boolean; opId?: string; start?: boolean; handOff: PeerHandOff | undefined }): Promise<DeliverResult> {
    // A retry of a message whose record was lost (the daemon killed right after it): its row as it stands now, never a fresh one.
    const known = p.row ? journalOf(home).rows[p.row.id] : undefined
    const row = known && known.messageId === p.messageId && known.toSessionId === p.toSessionId ? known : p.row
    const text = row ? `${p.envelope}\n${replyTrailer(home, row)}` : p.envelope
    // With its message's id from the start: a daemon restarted while the target is being started may find
    // the row on disk (any other write saves it), and the same call asked again is known by that id.
    if (row) { row.messageId = p.messageId; journalOf(home).rows[row.id] = row }
    const delivered = await writeOrStart(home, { sid: p.toSessionId, text, messageId: p.messageId, online: p.online, start: p.start === true })
    const unsure = !delivered.ok && delivered.mayHaveRun === true
    if (!delivered.ok && !unsure) {
      if (row) { delete journalOf(home).rows[row.id]; persistJournal(home) }
      return delivered
    }
    // A resumed session's stream may have been put aside at its start: only what is past the smaller size counts.
    if (row && p.start) {
      const size = deps.streamOffset(p.toSessionId)
      if (typeof size === 'number' && (row.afterV === undefined || size < row.afterV)) row.afterV = size
    }
    // Written into its live CLI: the target has the ask (a silent target's notice reads it).
    if (row && !unsure) row.reachedAt = new Date(deps.now()).toISOString()
    if (row) append(home, { kind: 'row', row: { ...row } }, p.online)
    append(home, { kind: 'delivery', fromSessionId: p.fromSessionId, toSessionId: p.toSessionId, ...(p.toTaskId ? { toTaskId: p.toTaskId } : {}), messageId: p.messageId, ...(row ? { requestId: row.id } : {}), ...peerOfText(p.envelope), ...(unsure ? { unsure: true as const } : {}), ...(p.handOff ? { handOff: p.handOff } : {}) }, p.online, p.opId ? { opId: p.opId } : {})
    return delivered
  }

  /**
   * The tail of every answer this host writes into its asker's session: the write, then the request
   * settled here (this host's own row, or the copy's) with the reply's score, and the delivery
   * journaled. Nothing written: nothing settled.
   */
  async function deliverReply(home: string, p: { fromSessionId: string; toSessionId: string; requestId: string; text: string; messageId: string; replierTaskId?: string; score?: unknown; online: boolean; opId?: string; start?: boolean; also?: readonly string[] }): Promise<DeliverResult> {
    const own = journalOf(home).rows[p.requestId]
    const delivered = await writeOrStart(home, { sid: p.toSessionId, text: p.text, messageId: p.messageId, online: p.online, start: p.start === true })
    // `unsure`: it may be in the asker's session, so it is never sent again; the request stays open (as
    // after a relay with no word back), and its asker still hears at its deadline.
    const unsure = !delivered.ok && delivered.mayHaveRun === true
    if (!delivered.ok && !unsure) return delivered
    if (!unsure) settleHere(home, p.requestId, own, p.replierTaskId, p.score, p.online)
    append(home, { kind: 'delivery', fromSessionId: p.fromSessionId, toSessionId: p.toSessionId, messageId: p.messageId, requestId: p.requestId, reply: true, ...(unsure ? { unsure: true as const, ...(p.also?.length ? { also: [...p.also] } : {}) } : {}) }, p.online, p.opId ? { opId: p.opId } : {})
    return delivered
  }

  // ── a message to a stopped session of this host while the leader is away: it is started with it ──
  // 2026-12: in one 78-minute away window three messages waited for the leader although their target ran
  // on this very host and was only stopped. This host starts such a session for a trigger fire
  // (deliverTriggerTo) and for a person's message (deliverHuman); a message or an answer from another
  // session does it here, for this daemon's own away answer (opTaskSend, opReply) and for the host's own
  // Walnut server (follower.peer {resume}, followerDeliver) alike. Only while the leader is away: both
  // callers are.
  //
  //   which session   the one a trigger fire resumes (stoppedTarget: triggerTargetOf); a message that names
  //                   a session, or an answer to its asker, only when the rule picks that very session
  //   limits          this host's live sessions by its memory, the daemon's own resume limits
  //                   (daemon-session-resume.ts), the journal's room, the caller's write brake
  //   not started     `needs_leader {why: 'not_started'}`, nothing written: the caller holds the call as before
  //   started         journaled `resume` (the server looks at the session again) and as any delivery
  //                   (`row`, `delivery`, `settle`), all kinds every server drains
  //   may be written  journaled `unsure` and told as `hub_timeout`: never held, never sent again

  /** Sessions being started here now, by <Walnut's home>\n<sid>: a second message to one waits for the start, then goes into it. */
  const resuming = new Map<string, Promise<unknown>>()
  /**
   * Messages whose write into a session started for them broke off (startMayHaveRun), the last 200: their
   * `unsure` record leaves with the next drain, and asked again while the leader is still away they are
   * told the same, never held (its replay would send them again) and never written. In memory: a
   * restart after the drain forgets them.
   */
  const brokenOff = new Set<string>()
  /** Answers relayed to another host with no word back, by <request id>\n<message id>, the last 200: sent again it is one message there, held it would be another. */
  const relayGone = new Set<string>()
  function noteRelayGone(ids: readonly string[], mid: string): void {
    for (const id of ids) relayGone.add(`${id}\n${mid}`)
    while (relayGone.size > 200) relayGone.delete(relayGone.values().next().value as string)
  }
  async function whileResuming<T>(home: string, sid: string, run: () => Promise<T>): Promise<T> {
    const key = `${walnutOf(home)}\n${sid}`
    if (resuming.has(key)) return run()
    const leavePlace = deps.places?.hold(sid)
    const done = run()
    resuming.set(key, done)
    try { return await done } finally { leavePlace?.(); resuming.delete(key); resuming.delete(`${walnutOf(home)}\n${sid}`) }
  }
  /**
   * The start of `sid` under way here, to wait for, or null. Asked again after each wait, and never
   * awaited when null: between this look and the start's own mark (whileResuming) nothing else runs, so
   * two messages of one moment never both start it.
   */
  function startUnderWay(home: string, sid: string | undefined): Promise<unknown> | null {
    return (sid ? resuming.get(`${walnutOf(home)}\n${sid}`)?.catch(() => undefined) : undefined) ?? null
  }
  /** startUnderWay of the session a message to `to` would start. */
  function startOf(home: string, to: { taskId?: string; sid?: string }): Promise<unknown> | null {
    const pick = stoppedTarget(home, to)
    return startUnderWay(home, 'why' in pick ? to.sid : pick.sid)
  }

  /** The stopped session of this host a message starts, by the rule of a trigger fire, or why none. */
  function stoppedTarget(home: string, to: { taskId?: string; sid?: string }): { sid: string; taskId?: string; title?: string } | { why: string } {
    const named = to.sid ? sessionOf(home, to.sid) : undefined
    if (to.sid && !named) return { why: 'not a session of this Walnut on this host' }
    const taskId = to.taskId ?? named?.taskId
    const pick = triggerTargetOf(home, taskId, named, true)
    if (!pick.ok) return { why: pick.reason }
    if (to.sid && pick.sid !== to.sid) return { why: 'its task runs in another session now' }
    if (!pick.resume) return { why: 'that session runs already' }
    const title = sessionOf(home, pick.sid)?.title
    return { sid: pick.sid, ...(taskId ? { taskId } : {}), ...(title ? { title } : {}) }
  }

  /**
   * Why this machine takes no start of `sid` nobody but an agent or a clock asked for, or null: its places
   * are taken, by the companion's number while that leads its own machine. Never asked of a person's.
   */
  function machineFull(home: string, sid: string): string | null {
    const limit = deps.places?.limit(home)
    if (limit === undefined || deps.places!.taken(sid) < limit) return null
    return `this machine runs its live session limit (${limit})`
  }
  /** The refusal of a new session on a full machine: the primary's to start, so whoever asked keeps it for that, never "try again". */
  function noPlaceFor(home: string, sid: string): GatewayResult | null {
    const full = machineFull(home, sid)
    return full ? fail('needs_leader', `${full}; it starts once your Mac is back`, { detail: { why: 'machine_full' } }) : null
  }

  /** Why this host starts `sid` for no message of `from` right now, or null. Counts nothing: a call that is then held meets the same limits once, as before. */
  function noRoomToStart(home: string, from: string, sid: string): string | null {
    if (!deps.resume) return 'this host starts no stopped session itself'
    const full = machineFull(home, sid)
    if (full) return full
    // The companion's number, when it gave one, stands for the machine's memory rule.
    const limit = deps.places?.limit(home) === undefined && deps.liveLimit ? deps.liveLimit() : 0
    const starting = [...resuming.keys()].filter((k) => k.startsWith(`${walnutOf(home)}\n`) && !liveHere(home, k.slice(k.indexOf('\n') + 1))).length
    if (limit > 0 && liveSessionsOf(home).length + starting >= limit) return `this host runs its live session limit (${limit})`
    // The most a started message journals: the resume, the request, the delivery.
    if (journal.size(home) + 3 > MAX_RECORDS) return 'this host\'s journal for the Walnut server is full'
    if (overLimit(from)) return 'too many offline writes'
    return null
  }

  const notStarted = (why: string, code?: string) => fail('needs_leader', `${why}; the session was not started here`, { detail: { why: 'not_started', ...(code ? { code } : {}) } })
  /**
   * What a caller hears of a delivery that failed, one rule for every door here (another session's message, an
   * answer, the leader's delivery, the host's own server's request). Nothing went in for certain (`notWritten`: a
   * session the user stopped, one that died first, one of another engine whose turn takes no words, whose budget
   * is paused, whose worker is being taken over): `needs_leader {why: 'not_started'}`, so the caller holds the call as for a session not
   * started, and it goes in later. It may be there: told so, never held. Neither known: `internal`, never held.
   */
  function notDelivered(r: DeliverFailure, what: 'message' | 'answer', start: boolean): GatewayResult {
    if (r.mayHaveRun) return startMayHaveRun(what)
    if (start) return notStarted(r.reason, r.code)
    if (r.notWritten) return fail('needs_leader', `${r.reason}; nothing was written into the session here`, { detail: { why: 'not_started', ...(r.code ? { code: r.code } : {}) } })
    return fail('internal', `delivery failed: ${r.reason}`)
  }
  const isNotStarted = (r: GatewayResult) => !r.ok && r.error.code === 'needs_leader' && (r.error.detail as { why?: unknown } | undefined)?.why === 'not_started'

  /**
   * Start the stopped session `to` names with one message of `from`: `write` sends it (deliverPeer or
   * deliverReply with `start`) and gives the caller's answer. No await between the limits and the
   * start's mark, so two messages never take one place.
   */
  async function startForMessage(home: string, from: string, to: { taskId?: string; sid?: string }, write: (target: { sid: string; taskId?: string; title?: string }) => Promise<GatewayResult>): Promise<GatewayResult> {
    const target = stoppedTarget(home, to)
    if ('why' in target) return notStarted(target.why)
    const full = noRoomToStart(home, from, target.sid)
    if (full) {
      deps.log('info', 'offline host: a stopped session was not started for a message', { home, from, to: target.sid, why: full })
      return notStarted(full)
    }
    const r = await whileResuming(home, target.sid, () => write(target))
    // The caller's write brake counts it now that it went (a call that is held is counted there).
    if (r.ok || r.error.code === 'hub_timeout') admitWrite(from)
    else deps.log('warn', 'offline host: a stopped session could not be started for a message', { home, from, to: target.sid, code: (r.error.detail as { code?: unknown } | undefined)?.code ?? r.error.code })
    return r
  }

  /**
   * One message into its session: the live CLI's FIFO, or, `start`, the stopped session started with it,
   * journaled `resume`. Away, a message whose line is on record as written before (a daemon killed
   * between the write and its journal record, and the call asked again) is not written again.
   */
  async function writeOrStart(home: string, p: { sid: string; text: string; messageId: string; online: boolean; start: boolean }): Promise<DeliverResult> {
    const before = !p.online && deps.reached ? await deps.reached(p.sid, p.messageId).catch(() => false) : false
    if (before) deps.log('info', 'offline host: a message already in its session is not written again', { home, to: p.sid, messageId: p.messageId })
    const taskId = p.start ? sessionOf(home, p.sid)?.taskId ?? '' : ''
    const r: DeliverResult = before ? { ok: true }
      : p.start ? await resumeWithTaskRouting(home, p.sid, p.text, p.messageId, taskId)
        : await deliverWithTaskRouting(home, p.sid, p.text, p.messageId)
    if (p.start && !r.ok && r.mayHaveRun) {
      brokenOff.add(p.messageId)
      if (brokenOff.size > 200) brokenOff.delete(brokenOff.values().next().value as string)
    }
    if (p.start && (r.ok || r.mayHaveRun)) {
      append(home, { kind: 'resume', sid: p.sid, ...(taskId ? { taskId } : {}), messageId: p.messageId })
      deps.log(r.ok ? 'info' : 'warn', 'offline host: a stopped session was started for a message while no server leads', { home, sid: p.sid, taskId, messageId: p.messageId, unsure: !r.ok })
    }
    return r
  }

  /**
   * Message `mid` for session `sid`, asked of this host after the leader had its call (the answer lost, the
   * leader gone): `there`, its line is in the session, by the session's own write records; `unknown`, the
   * leader may have it still (queued there, or on its way), so it is not written here; null: it never had it.
   */
  async function leaderWrote(sid: string, mid: string, handedOver = false): Promise<'there' | 'unknown' | null> {
    if (!deps.leaderHad?.message(mid) && !handedOver) return null
    return deps.reached && await deps.reached(sid, mid).catch(() => false) ? 'there' : 'unknown'
  }

  /**
   * The answer to such a message of session `from`, or null: this host sends it. Asked before anything of the
   * target's start is decided, for it waits. `to`: its session, or its task's, running or stopped here.
   */
  async function leaderSent(home: string, from: string, to: { sid?: string; taskId?: string } | undefined, mid: string, handedOver = false): Promise<GatewayResult | null> {
    if (!handedOver && !deps.leaderHad?.message(mid)) return null
    const pick = to ? stoppedTarget(home, to) : undefined
    const sid = to?.sid || (to?.taskId ? liveOfTask(home, to.taskId) : '') || (pick && 'sid' in pick ? pick.sid : '')
    if (!sid) return null
    const toTaskId = to?.taskId ?? sessionOf(home, sid)?.taskId
    const wrote = await leaderWrote(sid, mid, handedOver)
    if (wrote) deps.log('info', 'offline host: a message the leader had is not written again', { home, from, to: sid, messageId: mid, wrote })
    if (wrote === 'unknown') return leaderMayHaveSent()
    if (!wrote) return null
    return ok({
      delivery: 'queued', offline: true, delivered: true, duplicate: true, targetSessionId: sid, targetTitle: sessionOf(home, sid)?.title ?? null,
      ...(toTaskId ? { targetTaskId: toTaskId } : {}), messageId: mid,
      outcome: 'This message was delivered already, before your Mac went away; it was not sent again. Do NOT resend.',
      next: 'If you asked for a reply, it arrives in your session on its own; do not poll.',
    })
  }
  const leaderMayHaveSent = (): GatewayResult => fail('hub_timeout', 'Your Mac had this message before it went away, and its session does not show it yet: it may still be delivered once your Mac is back. '
    + 'It was not written again here. Do NOT send it as a new message; read the target with task_history, or send the very same call again once your Mac answers.')

  /** What the caller hears of a message whose write into its session (started for it, or running) broke off: it may be there. */
  function startMayHaveRunWords(what: 'message' | 'answer'): string {
    return `The write of this ${what} into the target session on this host broke off: it may have been delivered. `
      + `Do NOT send it again; read the target with task_get or task_history before you ask once more.`
  }
  /** Its answer: never held and never sent again (a retry is answered from the `unsure` record). */
  const startMayHaveRun = (what: 'message' | 'answer'): GatewayResult => fail('hub_timeout', startMayHaveRunWords(what))

  /**
   * What this host did already with the message `mid` of `from`: delivered (its `delivery` record) or held
   * for the server (its `op` record), as the call's answer again; null: nothing. A call answered both
   * by the host's own server and by this daemon (one of them restarting in between) carries one
   * message id on both ways, so its retry is found here whichever way it comes.
   * `reply`: an answer to a request, whose deliveries opReply looks up by request (answerSentHere).
   */
  function doneBefore(home: string, from: string, mid: string, reply: boolean): GatewayResult | null {
    if (brokenOff.has(mid)) return startMayHaveRun(reply ? 'answer' : 'message')
    for (const r of recordsOf(home) as unknown as Array<Record<string, unknown>>) {
      if (r.kind === 'op' && r.held === true && r.callerSid === from && isMessageOp(String(r.op)) && (r.args as { messageId?: unknown } | undefined)?.messageId === mid) {
        return ok(heldAnswerOf(home, String(r.op), r, true))
      }
      if (reply || r.kind !== 'delivery' || r.reply === true || r.messageId !== mid || r.fromSessionId !== from) continue
      deps.log('info', 'offline host: a message asked again, sent once', { home, from, messageId: mid, seq: r.seq })
      if (r.unsure === true) return startMayHaveRun('message')
      const requestId = typeof r.requestId === 'string' ? r.requestId : undefined
      return ok({
        delivery: 'queued', offline: true, duplicate: true, delivered: true, targetSessionId: r.toSessionId, targetTitle: sessionOf(home, String(r.toSessionId))?.title ?? null,
        ...(typeof r.toTaskId === 'string' ? { targetTaskId: r.toTaskId } : {}), ...(requestId ? { requestId } : {}), messageId: mid,
        outcome: 'This message was delivered once already on this host; it was not sent again. Do NOT resend.',
        next: requestId ? `You asked for a reply (${requestId}). Its reply arrives in your session on its own; do not poll.` : 'Nothing to wait for unless its target writes back; do not poll.',
      })
    }
    return null
  }

  /** `run` once per message of `from` while the leader is away: a retry meanwhile waits for the first and is answered from what it did. */
  async function onceByMessage(home: string, from: string, mid: string, reply: boolean, run: () => Promise<GatewayResult>): Promise<GatewayResult> {
    const key = `${walnutOf(home)}\nmid-${from}-${mid}`
    for (let busy = peerInFlight.get(key); busy; busy = peerInFlight.get(key)) await busy.catch(() => undefined)
    const first = doneBefore(home, from, mid, reply)
    if (first) return first
    const running = run()
    peerInFlight.set(key, running)
    try { return await running } finally { dropInFlight(peerInFlight, key, running) }
  }

  /**
   * in_reply_to as a list (the server's performReplies): every id is checked before anything is
   * sent; per asker, its first request carries the answer, naming the others, which settle here
   * with it, so each asker reads it once.
   */
  async function opReplies(home: string, callerSid: string, args: Record<string, unknown>, text: string, ids: readonly string[]): Promise<GatewayResult> {
    const me = callerIdentity(home, callerSid)
    const byAsker = new Map<string, string[]>()
    // One message id per asker's delivery (partMid): a queue that dedups by message id must not take
    // the second asker's answer for a retry of the first's.
    const mid = messageId(args.messageId)
    // Refused because another call answered it, or is answering it now: settled elsewhere, never told to be resent.
    const alreadyAnswered: string[] = []
    let firstElsewhere: GatewayResult | undefined
    for (const id of ids) {
      const { own, copy } = findRequest(home, id)
      const row = own ?? copy
      // Answered here and no longer listed (opReply): the others still get their answer.
      if (!row && hasAnswer(home, id, mid)) { alreadyAnswered.push(id); continue }
      if (!row) return needsServer(`Request ${id} is not held by this host; answering it`)
      if (!(row.toSessionId === callerSid || (!!row.toTaskId && row.toTaskId === me.taskId))) return fail('bad_request', `request ${id} was not addressed to this session`)
      byAsker.set(row.fromSessionId, [...(byAsker.get(row.fromSessionId) ?? []), id])
    }
    let first: GatewayResult | undefined
    let firstFailure: GatewayResult | undefined
    let firstGone: GatewayResult | undefined
    const answered: string[] = []
    const notAnswered: string[] = []
    // Sent through the companion with no word back in time (hub_timeout): it may be in its asker's
    // session already, so it is neither settled nor told to be sent again (relayMayHaveRunWords).
    const mayHaveGone: string[] = []
    if (!byAsker.size) { const all = openOfAnswer(home, ids, mid); if ('said' in all) return all.said }
    for (const [asker, asked] of byAsker) {
      const part = partMid(mid, asker)
      // Those of this asker another call answered are left out of this answer. All answered, or this
      // very answer went already or is on its way (a retry): the first one's record speaks for the group (opReply).
      const sentLead = asked.find((id) => answerSentHere(home, id, part) || answeringNow(home, id)?.mid === part)
      const open = sentLead ? [] : asked.filter((id) => !answeringNow(home, id) && !hasAnswer(home, id, part))
      const group = open.length ? open : sentLead ? [sentLead, ...asked.filter((id) => id !== sentLead)] : asked
      alreadyAnswered.push(...asked.filter((id) => !group.includes(id)))
      const [lead, ...rest] = group
      const named = rest.length ? `${text}\n\n(This one answer also settles ${rest.join(', ')}: nothing more comes for ${rest.length === 1 ? 'it' : 'them'}.)` : text
      const sent = await opReply(home, callerSid, { ...args, in_reply_to: lead, messageId: part }, named, rest)
      if (!sent.ok && sent.error.code === 'hub_timeout') {
        firstGone ??= sent
        mayHaveGone.push(...group)
        continue
      }
      if (!sent.ok && (sent.error.code === 'already_answered' || sent.error.code === 'already_answering')) {
        firstElsewhere ??= sent
        alreadyAnswered.push(...group)
        continue
      }
      // Nothing sent yet: the whole call goes on as it is (to the companion or the server, or held for
      // those with no answer: openOfAnswer).
      if (!sent.ok && !first && !firstGone) return sent
      if (!sent.ok) {
        // Not hidden behind an earlier group's success: told below, by id.
        firstFailure ??= sent
        notAnswered.push(...group)
        continue
      }
      first ??= sent
      answered.push(...group)
      for (const id of rest) settleHere(home, id, findRequest(home, id).own, me.taskId, args.score)
    }
    const why = !firstFailure || firstFailure.ok ? '' : firstFailure.error.message
    const resend = notAnswered.length
      ? `It did NOT settle ${notAnswered.join(', ')}${why ? ` (${why.slice(0, 160)})` : ''}: send the answer again with in_reply_to ${JSON.stringify(notAnswered)} only.`
      : ''
    const gone = mayHaveGone.length ? repliesMayHaveGoneWords(mayHaveGone) : ''
    const elsewhere = alreadyAnswered.length ? repliesAnsweredElsewhereWords(alreadyAnswered) : ''
    // Something may have gone, nothing answered for sure: never a refusal the call is held or sent
    // on for whole (that would answer the asker it reached a second time).
    if (!first || !first.ok) {
      if (!firstGone && firstElsewhere && !firstElsewhere.ok) return fail(firstElsewhere.error.code, elsewhere)
      if (!firstGone || firstGone.ok) return fail('internal', 'nothing answered')
      return fail('hub_timeout', [firstGone.error.message, gone, elsewhere, resend].filter(Boolean).join(' '), { detail: { mayHaveGone, ...(notAnswered.length ? { notAnswered } : {}), ...(alreadyAnswered.length ? { alreadyAnswered } : {}) } })
    }
    if (!notAnswered.length && !mayHaveGone.length && !alreadyAnswered.length) return ok({ ...first.result, answered, next: 'Nothing else is required. Do not answer them again one by one.' })
    return ok({
      ...first.result, answered,
      ...(notAnswered.length ? { notAnswered, notAnsweredWhy: why.slice(0, 300) } : {}),
      ...(mayHaveGone.length ? { mayHaveGone } : {}),
      ...(alreadyAnswered.length ? { alreadyAnswered } : {}),
      next: `${[resend, gone, elsewhere].filter(Boolean).join(' ')} The others are settled: do not answer them again.`,
    })
  }

  /** What a caller reads of answers relayed with no word back in time: they may be there, so they are not sent again. */
  function repliesMayHaveGoneWords(ids: readonly string[]): string {
    return `The answer to ${ids.join(', ')} was sent through the cloud companion but no word came back in time: it may have been delivered. `
      + `Do NOT send it again for ${ids.length === 1 ? 'it' : 'them'}; if the asker says it has nothing, answer once more then.`
  }

  async function opReply(home: string, callerSid: string, args: Record<string, unknown>, text: string, also: readonly string[] = []): Promise<GatewayResult> {
    const id = String(args.in_reply_to)
    const { own, copy } = findRequest(home, id)
    const row = own ?? copy
    const mid = messageId(args.messageId)
    // Answered here and no longer listed: the record of that answer still speaks (answeredHere).
    if (!row) return answeredHere(home, id, mid) ?? needsServer(`Request ${id} is not held by this host; answering it`)
    const me = callerIdentity(home, callerSid)
    const isTarget = row.toSessionId === callerSid || (!!row.toTaskId && row.toTaskId === me.taskId)
    if (!isTarget) return fail('bad_request', `request ${id} was not addressed to this session`)
    // Answered here once already: never written, held or replayed again (a held copy would reach the
    // asker a second time once the Mac replays it). A retry of the same call (its message id) is
    // answered from the first one's record; any other second answer is refused, nothing sent.
    const before = answeredHere(home, id, mid)
    if (before) return before
    // Its asker is being started right now: once that ended, everything above is asked again (it may have an answer by then).
    const busy = startUnderWay(home, row.fromSessionId)
    if (busy) { await busy; return opReply(home, callerSid, args, text, also) }
    const admitted = admitCompleteTarget(home, sessionOf(home, row.fromSessionId)?.taskId, args, text, 'reply')
    if ('error' in admitted) return admitted.error
    // The asker runs elsewhere: only a leader can carry the answer there.
    const remoteHost = liveHere(home, row.fromSessionId) ? undefined : row.fromHost
    const notRunning = () => needsServer(`The asking session (${row.fromSessionId.slice(0, 8)}) is not running on this host; routing the answer`)
    // Stopped here (the request names no other host): started with the answer (startForMessage). A quiet one starts nothing.
    const start = !liveHere(home, row.fromSessionId) && !remoteHost && !rules.holdsQuietly(rules.ruleInputOf(args))
    if (!start && !liveHere(home, row.fromSessionId) && !(remoteHost && deps.relay)) return notRunning()
    const denied = start ? null : admitWrite(callerSid) ?? roomFor(home)
    if (denied) return denied
    const slice = slices.get(home)!
    const wrapped = kit.buildReplyDeliveryText(row, {
      title: me.title, shortId: callerSid.slice(0, 8), host: slice.host, sessionId: callerSid, taskId: me.taskId,
    }, escapeSenderWords(admitted.text), { title: typeof args.title === 'string' ? args.title : undefined })
    const sent = await answerOnce(home, id, mid, async () => {
      if (remoteHost) {
        const relayed = await deps.relay!(home, { toHost: remoteHost, toSid: row.fromSessionId, text: wrapped, messageId: mid, requestId: id, reply: true, fromSessionId: callerSid })
        // Sent and never answered: it may be in the asker's session already, so it is neither held nor settled.
        if (!relayed.ok && relayed.mayHaveRun) { noteRelayGone([id, ...also], mid); return fail('hub_timeout', relayMayHaveRunWords(remoteHost)) }
        if (!relayed.ok) return needsServer(`The asking session runs on ${remoteHost} and the answer could not be routed there (${relayed.reason}); answering it`)
        // The host that writes the text into the asker's session journals the delivery: not this one.
        // Its settle says where it went and under which message id, so a retry finds it (answerSentHere).
        settleHere(home, id, own, me.taskId, args.score, false, { relayed: { toSessionId: row.fromSessionId, messageId: mid, host: remoteHost } })
        return ok({})
      }
      const answer = { fromSessionId: callerSid, toSessionId: row.fromSessionId, requestId: id, text: wrapped, messageId: mid, replierTaskId: me.taskId, score: args.score, online: false, also }
      if (start) {
        return startForMessage(home, callerSid, { sid: row.fromSessionId }, async () => {
          const d = await deliverReply(home, { ...answer, start: true })
          return d.ok ? ok({}) : notDelivered(d, 'answer', true)
        })
      }
      const delivered = await deliverReply(home, answer)
      return delivered.ok ? ok({}) : notDelivered(delivered, 'answer', false)
    })
    // A retry of this same call came while the first ran: asked again, it answers from the first's record.
    if (sent === 'again') return opReply(home, callerSid, args, text, also)
    if (!sent.ok && isNotStarted(sent)) return start ? notRunning() : needsServer(`The asking session takes no message now (${sent.error.message}); routing the answer later`)
    if (!sent.ok) return sent
    deps.log('info', 'offline host: reply delivered', { home, requestId: id, from: callerSid, to: row.fromSessionId, viaLeader: !!remoteHost, started: start })
    return ok({
      delivery: 'queued', offline: true, targetSessionId: row.fromSessionId, repliedTo: id, messageId: mid, ...(start ? { resumed: true } : {}),
      outcome: remoteHost
        ? `Reply delivered to the asking session on ${remoteHost} through the cloud companion, which leads while the Walnut server is away.`
        : start ? `Reply delivered on this host: the asking session was stopped, and was started again with it. ${offlineNote(home)}`
        : `Reply delivered on this host to the asking session. ${offlineNote(home)}`,
      next: 'Nothing else is required.',
    })
  }

  /** The session started here for the task `ref` names, whole or as resolveTask reads a short id. */
  function startedTask(home: string, ref: string): OfflineSliceSession | undefined {
    const byTask = [...new Map(startedOf(home).filter((s) => s.taskId).map((s) => [s.taskId!, s] as const)).values()]
    const hits = ref.length >= 4 ? matchIdRef(byTask, ref, (s) => s.taskId!) : []
    return hits.length === 1 ? hits[0] : undefined
  }

  /** `error` with `stopped`: nothing of the target runs here, and what a message may start here instead (startForMessage). */
  function resolveSendTarget(home: string, to: string): { sid?: string; taskId?: string; title?: string; error?: GatewayResult; stopped?: { taskId?: string; sid?: string } } {
    const slice = slices.get(home)!
    const here = sessionsHere(home)
    const { error, ...found } = resolveTask(home, to)
    if (error) return { error }
    // A task with a session started here that the copy does not name yet: the session says which task it is.
    const madeSince = found.task ? undefined : startedTask(home, to.trim())
    const task = found.task ?? (madeSince?.taskId ? { id: madeSince.taskId, title: madeSince.title ?? madeSince.taskId, session_id: undefined } : undefined)
    if (task) {
      if (task.session_id && sessionOf(home, task.session_id)?.acp && !engineHere(home, task.session_id)) {
        return { error: needsServer(`Task ${task.id} runs on an ACP engine; delivering to it`) }
      }
      const live = here.filter((s) => s.taskId === task.id && liveHere(home, s.sid))
      if (live.length === 0) {
        // Its sessions here are stopped; a task with none here is not this host's to start.
        const one = here.some((s) => s.taskId === task.id)
        return { error: needsServer(`Task ${task.id} has no session running on this host; starting one`), ...(one ? { taskId: task.id, title: task.title, stopped: { taskId: task.id } } : {}) }
      }
      // The session the server picks (session-send-core.ts): the task's current
      // one, else the most recently active (the copy lists sessions newest first).
      const current = live.find((s) => s.sid === task.session_id) ?? live[0]
      return { sid: current.sid, taskId: task.id, title: current.title ?? task.title }
    }
    const ref = to.trim()
    const byId = matchIdRef(here, ref, (s) => s.sid).filter((s) => s.sid === ref || ref.length >= 8)
    if (byId.length === 1) {
      if (!liveHere(home, byId[0].sid)) return { error: needsServer(`Session ${ref} is not running on this host; resuming it`), taskId: byId[0].taskId, title: byId[0].title, stopped: { sid: byId[0].sid } }
      return { sid: byId[0].sid, taskId: byId[0].taskId, title: byId[0].title }
    }
    return { error: needsServer(`"${ref}" is not a session of this Walnut on this host; messages to other hosts`) }
  }

  async function opTaskSend(home: string, callerSid: string, args: Record<string, unknown>): Promise<GatewayResult> {
    // A structured reply answered offline keeps its fields as sections of the text
    // (the server's composeReplyText, peers/structured-reply.ts): nothing of it is lost.
    const list = (v: unknown): string[] => (typeof v === 'string' ? v.split('\n') : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      .map((x) => x.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim()).filter(Boolean)
    const own = typeof args.text === 'string' ? args.text.trim() : ''
    const result = args.in_reply_to !== undefined && typeof args.result === 'string' ? args.result.trim() : ''
    const evidence = args.in_reply_to !== undefined ? list(args.evidence) : []
    const notDone = args.in_reply_to !== undefined ? list(args.not_done) : []
    // A review's score (function / UX / UI out of 10) rides as a line of the text too.
    const sc = args.in_reply_to !== undefined ? offlineScoreOf(args.score) : undefined
    if (sc === null) return fail('bad_request', 'score must be {"function": n, "ux": n, "ui": n} (any of them, each 0..10) or "n/n/n"')
    const score = sc ? OFFLINE_SCORE_DIMS.filter((d) => sc[d] !== undefined)
      .map((d) => `${d === 'function' ? 'function' : d.toUpperCase()} ${sc[d]}/10`).join(', ') : ''
    const text = [own, result && result !== own ? `Result: ${result}` : '',
      evidence.length ? `Evidence:\n${evidence.map((e) => `- ${e}`).join('\n')}` : '',
      notDone.length ? `Not done (partial reply):\n${notDone.map((e) => `- ${e}`).join('\n')}` : '',
      score ? `Score: ${score}` : ''].filter(Boolean).join('\n\n')
    if (!text) return fail('bad_request', 'text must be a non-empty string')
    // An answer for the user is recorded on the asking task by the server, which also keeps it from
    // waking a task that is not running (ask-answer.ts answerReach): never delivered here as a plain message.
    if (args.withdraw_ask === true && args.answers_ask !== true) return fail('bad_request', 'withdraw_ask requires answers_ask: true')
    if (args.answers_ask === true) return needsServer('Answering a task\'s ask of the user in their place (answers_ask)')
    if (args.in_reply_to !== undefined) {
      const ids = Array.isArray(args.in_reply_to) ? [...new Set(args.in_reply_to)] : [args.in_reply_to]
      if (!ids.length || ids.length > 20 || ids.some((id) => typeof id !== 'string' || !/^rq-[a-f0-9]{6,}$/.test(id))) {
        return fail('bad_request', 'in_reply_to must be an rq-… id, or a list of up to 20 of them')
      }
      return ids.length === 1 ? opReply(home, callerSid, { ...args, in_reply_to: ids[0] }, text) : opReplies(home, callerSid, args, text, ids as string[])
    }
    if (typeof args.to !== 'string' || !args.to.trim()) return fail('bad_request', '`to` is required (or pass in_reply_to)')
    // wake=false is a note that asks nothing: it cannot also ask (send-rules.ts).
    const conflict = rules.wakeFalseConflict(rules.ruleInputOf(args))
    if (conflict) return fail(conflict.code, conflict.message)
    const named = resolveTask(home, args.to).task?.id
    const early = admitRetiredLead(home, callerSid, named, args, text)
    if ('error' in early) return early.error
    let target = resolveSendTarget(home, args.to)
    const mid = messageId(args.messageId)
    const before = await leaderSent(home, callerSid, target.sid ? { sid: target.sid } : target.stopped, mid)
    if (before) return before
    // Nothing of it runs here, but a session of it is stopped here: it is started with the message
    // (startForMessage), or, being started for another one right now, gets it once that start ended.
    // A quiet note starts nothing, and goes on as before.
    const mayStart = !rules.holdsQuietly(rules.ruleInputOf(args))
    for (let busy = mayStart && target.stopped ? startOf(home, target.stopped) : null; busy; busy = target.stopped ? startOf(home, target.stopped) : null) {
      await busy
      target = resolveSendTarget(home, args.to)
    }
    const { error: notHere, stopped } = target
    if (notHere && !(stopped && mayStart)) return completeOr(home, named, args, text, notHere)
    const lead = admitRetiredLead(home, callerSid, target.taskId, args, text)
    if ('error' in lead) return lead.error
    if (target.sid === callerSid) return fail('self_send', 'target resolves to the calling session itself')
    const admitted = admitCompleteTarget(home, target.taskId, args, lead.text, 'send')
    if ('error' in admitted) return admitted.error
    const slice = slices.get(home)!
    const me = callerIdentity(home, callerSid)
    const sendTo = async (to: { sid: string; title?: string }, start: boolean): Promise<GatewayResult> => {
      // The server's rule: a session asking another session wants the answer, except a note up to its
      // own leader (a report) and a note that asks nothing (wake false: delivered now, it cannot wait here).
      const row = opensRequest(home, args, me.taskId, target.taskId)
        ? requestRow({ id: deps.requestIdOf?.(mid) ?? `rq-${deps.randomHex(6)}`, fromSessionId: callerSid, toSessionId: to.sid, toTaskId: target.taskId, preview: kit.requestPreview(text), secs: replySecs(home, args.reply_timeout, args.expect_reply === undefined, target.taskId), online: false })
        : undefined
      const envelope = kit.buildPeerWrapper(escapeSenderWords(admitted.text), {
        title: me.title, shortId: callerSid.slice(0, 8), sessionId: callerSid, taskId: me.taskId,
        host: slice.host, ...(row ? { requestId: row.id } : {}),
      }, { title: typeof args.title === 'string' ? args.title : undefined })
      const delivered = await deliverPeer(home, { fromSessionId: callerSid, toSessionId: to.sid, toTaskId: target.taskId, envelope, messageId: mid, row, online: false, handOff: rules.handOffOf(args, !!row), start })
      if (!delivered.ok) return notDelivered(delivered, 'message', start)
      deps.log('info', 'offline host: message delivered', { home, from: callerSid, to: to.sid, requestId: row?.id, messageId: mid, started: start })
      return ok({
        delivery: 'queued', offline: true, targetSessionId: to.sid, targetTitle: to.title ?? null,
        ...(target.taskId ? { targetTaskId: target.taskId } : {}),
        ...(row ? { requestId: row.id } : {}), messageId: mid, ...(start ? { resumed: true } : {}),
        outcome: `Message delivered on this host to ${target.taskId ?? to.sid}${start ? ': its session was stopped, and was started again with it' : ''}. ${offlineNote(home)} Do NOT resend.`,
        next: row
          ? `You asked for a reply (${row.id}). Its reply arrives in your session on its own; do not poll.`
          : 'Its reply arrives in your session on its own; do not poll.',
      })
    }
    if (notHere) {
      const r = await startForMessage(home, callerSid, stopped!, (to) => sendTo({ sid: to.sid, title: to.title ?? target.title }, true))
      // Not started here: to the companion or the hold, in the words of a call this host never took.
      return isNotStarted(r) ? notHere : r
    }
    const denied = admitWrite(callerSid) ?? roomFor(home)
    if (denied) return denied
    const sent = await sendTo({ sid: target.sid!, title: target.title }, false)
    return isNotStarted(sent) ? needsServer(`The target session takes no message now (${sent.ok ? '' : sent.error.message}); delivering it later`) : sent
  }

  // ── same-host messages while the server answers (handleLocal) ──
  //
  // A message between two sessions of this Walnut on this host is this host's
  // to deliver, whether or not the server answers: the server's send ends in
  // this daemon's FIFO write anyway, after a round trip to wherever the server
  // runs. Delivered here, journaled (`online`), and the server is nudged; it
  // drains within moments and owns the request row from then on, as it does
  // after any handover. Only the plain case is taken here, judged on facts this
  // host has: anything it cannot be sure of (a name it resolves differently from
  // the server, a target or asker that is not running here, a target waiting on
  // a permission prompt, a completed parent) is left to the server, unchanged.

  const LOCAL_SEND_OPS = ['task_send', 'session_send']
  const PEER_SEND_WINDOW_MS = 60_000
  const PEER_SEND_MAX = 10
  const PEER_DUP_WINDOW_MS = 300_000
  /** A send its caller gave no id is told from its retry by its words, for this long (core/send-retry.ts RETRY_WINDOW_MS). */
  const PEER_RETRY_WINDOW_MS = 10_000
  /** Per-sender send times, and (sender, target, message id or words) → when it went: the server's own peer throttle rules. */
  const peerSends = new Map<string, number[]>()
  const peerDups = new Map<string, number>()
  /** The arguments whose message id this host made up (localCall): read again, they still have none of their own. */
  const namedHere = new WeakSet<object>()
  const peerDupKey = (sender: string, target: string, mid: string, unnamed?: string): string => `${sender}|${target}|${unnamed === undefined ? mid : `words:${unnamed}`}`

  /** A send that was let in and then wrote nothing: the same one, tried again, is no repeat. */
  function peerSendFailed(sender: string, target: string, mid: string, unnamed?: string): void {
    peerDups.delete(peerDupKey(sender, target, mid, unnamed))
  }

  function admitPeerSend(sender: string, target: string, mid: string, unnamed?: string): GatewayResult | null {
    const now = deps.now()
    const recent = (peerSends.get(sender) ?? []).filter((t) => now - t < PEER_SEND_WINDOW_MS)
    if (recent.length >= PEER_SEND_MAX) {
      peerSends.set(sender, recent)
      return fail('throttled', 'peer send throttled: do not retry in a loop', { retryAfterMs: Math.max(1, recent[0] + PEER_SEND_WINDOW_MS - now) })
    }
    const dupKey = peerDupKey(sender, target, mid, unnamed)
    const window = unnamed === undefined ? PEER_DUP_WINDOW_MS : PEER_RETRY_WINDOW_MS
    const last = peerDups.get(dupKey)
    if (last !== undefined && now - last < window) {
      return fail('throttled', 'the same message was just sent to this session: do not resend', { retryAfterMs: Math.max(1, last + window - now) })
    }
    recent.push(now)
    peerSends.set(sender, recent)
    peerDups.set(dupKey, now)
    for (const [k, at] of peerDups) if (now - at >= PEER_DUP_WINDOW_MS) peerDups.delete(k)
    return null
  }

  /**
   * `to` as this host can name it without doubt: an exact task id, an exact
   * session id, a session id prefix of 8 or more, or a printed `Title [8hex]`
   * handle. A task prefix or a title is the server's to resolve: it sees every
   * task, this copy only some, and a prefix unique here may not be unique there.
   */
  function localTarget(home: string, to: string): { sid: string; taskId?: string; title?: string } | null {
    const slice = slices.get(home)!
    const ref = to.trim()
    const task = tasksWithOverlay(home).find((t) => t.id === ref)
    if (task) {
      // A task whose current session runs on an ACP engine is the server's to deliver to.
      if (slice.sessions.some((s) => s.acp && s.sid === task.session_id)) return null
      const live = slice.sessions.filter((s) => s.taskId === task.id && liveHere(home, s.sid))
      // The server picks the task's current session; with two live, leave it the choice.
      if (live.length !== 1 || live[0].aside) return null
      return { sid: live[0].sid, taskId: task.id, title: live[0].title ?? task.title }
    }
    const printed = /\[([0-9a-f][0-9a-f-]{7,})\]\s*$/i.exec(ref)?.[1]
    const key = (printed ?? ref).toLowerCase()
    if (key.length < 8 || !/^[0-9a-f-]+$/.test(key)) return null
    const hits = matchIdRef(slice.sessions, key, (s) => s.sid.toLowerCase())
    if (hits.length !== 1 || hits[0].aside || !liveHere(home, hits[0].sid)) return null
    // An older session of a task that runs another one here too: the server
    // knows which one the task continues in.
    const taskId = hits[0].taskId
    if (taskId && slice.sessions.filter((s) => s.taskId === taskId && liveHere(home, s.sid)).length !== 1) return null
    return { sid: hits[0].sid, taskId, title: hits[0].title }
  }

  /** The server's answer shape (session-send-core.ts SessionSendResult), with the op's outcome lines. */
  function sentResult(
    home: string,
    to: { sid: string; taskId?: string; title?: string },
    extra: { requestId?: string; repliedTo?: string; messageId: string },
  ): GatewayResult {
    const replyHint = 'Its reply arrives in your session on its own; do not poll. '
      + 'Only if you cannot continue without it: walnut wait <task-id | rq-id>.'
    return ok({
      delivery: 'queued', via: 'host', host: slices.get(home)?.host ?? null,
      targetSessionId: to.sid, targetTitle: to.title ?? null,
      ...(to.taskId ? { targetTaskId: to.taskId } : {}),
      target: { handle: kit.sessionHandle(to.title, to.sid), sessionId: to.sid, ...(to.taskId ? { taskId: to.taskId } : {}) },
      ...(extra.requestId ? { requestId: extra.requestId } : {}),
      ...(extra.repliedTo ? { repliedTo: extra.repliedTo } : {}),
      messageId: extra.messageId,
      outcome: extra.repliedTo
        ? `Reply delivered on this host to the asking session (${to.taskId ?? to.sid}). Do NOT resend.`
        : `Message delivered on this host to ${to.taskId ?? to.sid}. Accepted for delivery, not a completed reply. Do NOT resend.`,
      next: extra.repliedTo ? 'Nothing else is required.'
        : extra.requestId ? `You asked for a reply (${extra.requestId}). ${replyHint}` : replyHint,
    })
  }

  async function localSend(home: string, callerSid: string, args: Record<string, unknown>, text: string, mid: string, unnamed: boolean): Promise<GatewayResult | null> {
    if (typeof args.to !== 'string' || !args.to.trim()) return null
    const target = localTarget(home, args.to)
    if (!target || target.sid === callerSid) return null
    if (deps.pendingPrompt!(target.sid)) return null
    // A complete target (and a forced reopen of one) is the server's to decide, as is a lead that handed over.
    if (completeTask(home, target.taskId)) return null
    if (target.taskId && tasksWithOverlay(home).some((t) => t.id === target.taskId && t.handed_over_to)) return null
    const words = unnamed ? text : undefined
    const denied = roomFor(home) ?? admitPeerSend(callerSid, target.sid, mid, words)
    if (denied) return denied
    const slice = slices.get(home)!
    const me = callerIdentity(home, callerSid)
    const row = opensRequest(home, args, me.taskId, target.taskId)
      ? requestRow({ id: `rq-${deps.randomHex(6)}`, fromSessionId: callerSid, toSessionId: target.sid, toTaskId: target.taskId, preview: kit.requestPreview(text), secs: replySecs(home, args.reply_timeout, args.expect_reply === undefined, target.taskId), online: true })
      : undefined
    const envelope = kit.buildPeerWrapper(escapeSenderWords(text), {
      title: me.title, shortId: callerSid.slice(0, 8), sessionId: callerSid, taskId: me.taskId,
      host: slice.host, ...(row ? { requestId: row.id } : {}),
    }, { title: typeof args.title === 'string' ? args.title : undefined })
    // Nothing written: the server may still reach it (it resumes a stopped CLI).
    const delivered = await deliverPeer(home, { fromSessionId: callerSid, toSessionId: target.sid, toTaskId: target.taskId, envelope, messageId: mid, row, online: true, handOff: rules.handOffOf(args, !!row) })
    if (!delivered.ok) {
      if (!delivered.mayHaveRun) peerSendFailed(callerSid, target.sid, mid, words)
      return null
    }
    deps.log('info', 'host: message delivered on this host', { home, from: callerSid, to: target.sid, requestId: row?.id, messageId: mid })
    return sentResult(home, target, { requestId: row?.id, messageId: mid })
  }

  async function localReply(home: string, callerSid: string, args: Record<string, unknown>, text: string, mid: string): Promise<GatewayResult | null> {
    const id = typeof args.in_reply_to === 'string' ? args.in_reply_to : ''
    if (!/^rq-[a-f0-9]{6,}$/.test(id)) return null
    const { own, copy, opened } = findRequest(home, id)
    const row = own ?? copy
    // A copy this host already answered once: a second answer is the server's (it says "late"). One only
    // `opened` here is the server's too while it answers: its list is the one to ask.
    if (!row || opened || (!own && journalOf(home).settledCopies.includes(id))) return null
    const me = callerIdentity(home, callerSid)
    const isTarget = row.toSessionId === callerSid || (!!row.toTaskId && row.toTaskId === me.taskId)
    if (!isTarget) return null
    // Its answer may go to the asker of the request it carries (sessions/reply-handoff.ts): the server's to route.
    if (copy?.carries) return null
    const asker = row.fromSessionId
    // The server's first rung (reply-routing.ts): a live asker is its own address.
    if (asker === callerSid || !liveHere(home, asker) || deps.pendingPrompt!(asker)) return null
    const askerRow = sessionOf(home, asker)
    if (!askerRow || askerRow.aside) return null
    if (completeTask(home, askerRow?.taskId)) return null
    const denied = roomFor(home)
    if (denied) return denied
    const slice = slices.get(home)!
    const wrapped = kit.buildReplyDeliveryText(row, {
      title: me.title, shortId: callerSid.slice(0, 8), host: slice.host, sessionId: callerSid, taskId: me.taskId,
    }, escapeSenderWords(text), { title: typeof args.title === 'string' ? args.title : undefined })
    const delivered = await deliverReply(home, { fromSessionId: callerSid, toSessionId: asker, requestId: id, text: wrapped, messageId: mid, replierTaskId: me.taskId, online: true })
    if (!delivered.ok) return null
    deps.log('info', 'host: reply delivered on this host', { home, requestId: id, from: callerSid, to: asker, messageId: mid })
    return sentResult(home, { sid: asker, taskId: askerRow?.taskId, title: askerRow?.title }, { repliedTo: id, messageId: mid })
  }

  /**
   * A call the server would answer, that this host answers itself: a message
   * between two of this Walnut's sessions running here. Null = not this host's
   * to take; the caller relays the payload, which then carries the message id
   * this host picked, so a delivery the server makes again is written once.
   */
  async function handleLocal(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>): Promise<GatewayResult | null> {
    const call = localCall(home, rawCallerSid, capability, payload)
    if (!call) return null
    try {
      return call.args.in_reply_to !== undefined
        ? await localReply(home, call.callerSid, call.args, call.text, call.mid)
        : await localSend(home, call.callerSid, call.args, call.text, call.mid, call.unnamed)
    } catch (err) {
      deps.log('warn', 'host: same-host delivery failed, leaving it to the server', { home, error: (err as Error).message })
      return null
    }
  }

  /**
   * The plain same-host send handleLocal may take, judged on its arguments (the shape the server
   * alone answers is left out), with the message id it goes as set on the payload; null: the
   * server's. The gateway asks it first for a host's own Walnut server too, which then decides the
   * rest (replica/away-sends.ts): the payload carries the same message id either way.
   */
  function localCall(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>): { callerSid: string; args: Record<string, unknown>; text: string; mid: string; unnamed: boolean } | null {
    if (!deps.pendingPrompt || capability !== 'tools.call') return null
    // Whether a test run may write is the server's to say (core/test-run.ts).
    if (ofTestRun(payload)) return null
    const callerSid = callerSidOf(home, rawCallerSid)
    const name = typeof payload.name === 'string' ? payload.name : ''
    if (LOCAL_SEND_OPS.indexOf(name) === -1 || typeof payload.argsFile === 'string') return null
    if (!slices.has(home) || !sessionOf(home, callerSid)) return null
    const args = (payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args) ? payload.args : {}) as Record<string, unknown>
    const text = typeof args.text === 'string' ? args.text.trim() : ''
    if (!text) return null
    // A hand-off links requests in the server's ledger: the server delivers it.
    if (args.hands_on !== undefined) return null
    // A note that asks nothing waits on the server for its target's next message (quiet-notes.ts),
    // and one that also asks is the server's to refuse (send-rules.ts).
    const input = rules.ruleInputOf(args)
    if (rules.holdsQuietly(input) || rules.wakeFalseConflict(input)) return null
    // An answer for the user (answers_ask) is recorded on the asking task, and delivered only to one
    // that runs (session-send-core.ts, ask-answer.ts answerReach): the server's alone to decide.
    if (args.answers_ask !== undefined) return null
    if (args.withdraw_ask !== undefined) return null
    // So does a structured reply (result / evidence / not_done): the server keeps its fields
    // on the request and the replier's task, where the Board reads Partial.
    if (args.result !== undefined || args.evidence !== undefined || args.not_done !== undefined || args.score !== undefined) return null
    const given = typeof args.messageId === 'string' && /^qm-[A-Za-z0-9-]{1,64}$/.test(args.messageId)
    const unnamed = namedHere.has(args) || (!given && !messageIdOfCallId(payload.callId))
    if (!given) {
      // From the caller's call id when it sent one (src/lib/op-call-id.ts): a retry of the same
      // call then carries the same message id, here and at the server, and is written once.
      const named = { ...args, messageId: messageIdOfCallId(payload.callId) || `qm-host-${deps.randomHex(8)}` }
      if (unnamed) namedHere.add(named)
      payload.args = named
    }
    return { callerSid, args, text, mid: String((payload.args as Record<string, unknown>).messageId), unnamed }
  }

  // ── a peer message the host's own Walnut server decided (`follower.peer`, follower-peer-v1) ──
  // The follower (replica/away-sends.ts) resolved the target from its copies, ran the server's
  // refusals and the reply rule, and wrote the words and their envelope. This host does what only
  // it can, with the same tails as its own answers: the row's turn and stream facts, the reply
  // line, the write into the live CLI, the journal. `online`: the server answers (handleLocal's
  // case): whatever this host cannot be sure of (a prompt pending, a copy it answered once, a
  // failed write) is left to the server, `needs_leader {why: 'server_delivers'}`.

  const peerInFlight = new Map<string, Promise<GatewayResult>>()
  /**
   * The home the in-flight and hand-off maps are keyed by: the Walnut's (walnutScope.canonical). A call
   * that began under a home before it became an alias, and ends under it after the fold, finds the
   * entry foldHome moved (2026-11-30 review: a hand-off ended under `from` found none and was relayed
   * to the leader while the follower wrote it here too).
   */
  function walnutOf(home: string): string {
    try { return (deps.canonical ? deps.canonical(home) : home) || home } catch { return home }
  }
  /** An in-flight write is done: its entry goes, under the key it was set with or the one a home fold moved it to. */
  function dropInFlight(map: Map<string, Promise<GatewayResult>>, key: string, run: Promise<GatewayResult>): void {
    if (map.get(key) === run) { map.delete(key); return }
    for (const [k, v] of map) if (v === run) map.delete(k)
  }

  // ── a same-host send handed over while the server answers, written once ──
  // The gateway hands it to this host's Walnut server (openOnline) and relays it to the server when
  // that one leaves it or does not answer in time (endOnline); both carry the one qm- message id the
  // gateway set, and only one side writes it: a `follower.peer` claims the id before its write and is
  // refused once the hand-off ended, and a hand-off that ends while the claim writes waits for that
  // write and answers from it, never relaying it. Kept 10 minutes, so a late `follower.peer` finds it ended.
  type OnlineClaim = { state: 'open' | 'writing' | 'written' | 'relayed'; at: number; wrote?: Promise<void>; answer?: GatewayResult }
  const onlineClaims = new Map<string, OnlineClaim>()
  const ONLINE_CLAIM_MS = 10 * 60_000
  const ONLINE_CLAIMS_MAX = 5_000

  function onlineKeyOf(home: string, payload: Record<string, unknown>): string | null {
    const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args) ? payload.args as Record<string, unknown> : null
    const mid = args && typeof args.messageId === 'string' ? args.messageId : ''
    return /^qm-[A-Za-z0-9-]{1,64}$/.test(mid) ? `${walnutOf(home)}\n${mid}` : null
  }

  /** Before a same-host send goes to this host's Walnut server: false when it went to the server once already (relay it again). */
  function openOnline(home: string, payload: Record<string, unknown>): boolean {
    const key = onlineKeyOf(home, payload)
    if (!key) return false
    const now = deps.now()
    for (const [k, c] of onlineClaims) if (c.state !== 'writing' && now - c.at > ONLINE_CLAIM_MS) onlineClaims.delete(k)
    while (onlineClaims.size >= ONLINE_CLAIMS_MAX) onlineClaims.delete(onlineClaims.keys().next().value as string)
    const c = onlineClaims.get(key)
    if (c?.state === 'relayed') return false
    if (!c) onlineClaims.set(key, { state: 'open', at: now })
    return true
  }

  /**
   * The hand-off ended with no delivery answer (left to the server, no answer in time, the socket
   * gone): null = the gateway relays it (nothing was written here, and nothing will be now); else
   * the answer of the write a `follower.peer` made of it.
   */
  async function endOnline(home: string, payload: Record<string, unknown>): Promise<GatewayResult | null> {
    const key = onlineKeyOf(home, payload)
    if (!key) return null
    let c = onlineClaims.get(key)
    if (c?.state === 'writing' && c.wrote) { await c.wrote; c = onlineClaims.get(key) }
    if (c?.state === 'written' && c.answer) return c.answer
    onlineClaims.set(key, { state: 'relayed', at: deps.now() })
    return null
  }

  /** A follower.peer's claim of an open hand-off's message (null: none open, it ended), released after its write. */
  function claimOnline(home: string, mid: string): { written(answer: GatewayResult): void; release(): void } | null {
    const c = onlineClaims.get(`${walnutOf(home)}\n${mid}`)
    if (!c || c.state !== 'open') return null
    let done: () => void = () => {}
    c.state = 'writing'
    c.at = deps.now()
    c.wrote = new Promise<void>((r) => { done = r })
    return {
      written(answer) { c.state = 'written'; c.answer = answer },
      release() { if (c.state === 'writing') c.state = 'open'; c.wrote = undefined; done() },
    }
  }

  /** What a saved peer message answers its retry (its delivery record, keyed by the follower's op id). */
  function peerAnswerOf(first: Record<string, unknown>): Record<string, unknown> {
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    // An answer relayed to another host: its settle record (a `settle`, or this host's own `row`).
    const relayed = first.relayed && typeof first.relayed === 'object' ? first.relayed as Record<string, unknown> : null
    if (relayed) {
      const row = first.row && typeof first.row === 'object' ? first.row as Record<string, unknown> : {}
      return {
        delivered: true, viaLeader: true, host: str(relayed.host) ?? null, targetSessionId: str(relayed.toSessionId) ?? null,
        messageId: str(relayed.messageId) ?? null, repliedTo: str(first.requestId) ?? str(row.id) ?? null, seq: first.seq, opId: first.opId,
      }
    }
    const requestId = str(first.requestId)
    return {
      delivered: true, targetSessionId: str(first.toSessionId) ?? null, messageId: str(first.messageId) ?? null,
      ...(str(first.toTaskId) ? { targetTaskId: first.toTaskId } : {}),
      ...(requestId ? (first.reply === true ? { repliedTo: requestId } : { requestId }) : {}),
      seq: first.seq, opId: first.opId,
    }
  }

  async function handleFollowerPeer(home: string, req: Record<string, unknown>): Promise<GatewayResult> {
    try {
      const base = typeof req.opId === 'string' && OP_ID_RE.test(req.opId) ? req.opId : ''
      if (!base) return fail('bad_request', 'follower.peer needs the op id of the call')
      // One call answering several askers writes one message per asker: each its own key.
      // Named by the asker, as its message id is (partMid), so the call's own id is left for what is held of it.
      const opId = typeof req.part === 'number' && typeof req.toSessionId === 'string' ? `${base.slice(0, 64)}-a${askerTag(req.toSessionId)}` : base
      const key = `${walnutOf(home)}\n${opId}`
      // A retry while the first still writes (its answer late) waits for that one: written once.
      const running = peerInFlight.get(key)
      if (running) {
        const first = await running
        return first.ok ? ok({ ...first.result, duplicate: true }) : first
      }
      const saved = journal.byOpId(home, opId)
      if (saved) {
        deps.log('info', 'offline host: a follower\'s peer message asked again, written once', { home, opId, seq: saved.seq })
        // A held message (its `op` record) answers as it did the first time: queued, its id, "Do NOT resend".
        if (saved.kind === 'op') return ok(heldAnswerOf(home, String(saved.op), saved, true))
        if (saved.unsure === true) return startMayHaveRun(saved.reply === true ? 'answer' : 'message')
        return ok({ ...peerAnswerOf(saved as unknown as Record<string, unknown>), duplicate: true })
      }
      const run = followerPeer(home, req, opId).catch((err: Error) => fail('internal', `offline host error: ${err.message}`))
      peerInFlight.set(key, run)
      try { return await run } finally { dropInFlight(peerInFlight, key, run) }
    } catch (err) {
      deps.log('error', 'offline host: a follower\'s peer message failed', { home, error: (err as Error).message })
      return fail('internal', `offline host error: ${(err as Error).message}`)
    }
  }

  async function followerPeer(home: string, req: Record<string, unknown>, opId: string): Promise<GatewayResult> {
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    const online = req.online === true
    const from = str(req.fromSessionId)
    if (req.kind === 'hold') {
      // Its target runs nowhere here: held for the server as this host's own answer holds it (holdWrite).
      if (online) return fail('bad_request', 'follower.peer: a message is held only while the server is away')
      const args = req.args && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args as Record<string, unknown> : null
      if (!args) return fail('bad_request', 'follower.peer: a held message needs its arguments')
      const held = holdWrite(home, from, 'tools.call', { name: 'task_send', args, ...(typeof req.callId === 'string' ? { callId: req.callId } : {}) }, opId)
      return held ?? fail('needs_leader', 'this host cannot hold that message for the server', { detail: { why: 'not_held' } })
    }
    const text = str(req.text)
    const mid = /^qm-[A-Za-z0-9-]{1,64}$/.test(str(req.messageId)) ? str(req.messageId) : ''
    // `resume`: nothing of the target ran when the follower looked; a send may name its task alone.
    const resume = req.resume === true && !online
    if (!from || !(str(req.toSessionId) || (resume && req.kind === 'send' && str(req.toTaskId))) || !text.trim() || !mid) return fail('bad_request', 'follower.peer needs fromSessionId, toSessionId, text and a qm-… messageId')
    const write = () => followerDeliver(home, req, opId, { online, resume, from, text, mid })
    // Away, once per message id whichever way its call came (the relay keeps its own fence: answerOnce).
    return online || req.relay === true ? write() : onceByMessage(home, from, mid, req.kind === 'reply', write)
  }

  async function followerDeliver(home: string, req: Record<string, unknown>, opId: string, p: { online: boolean; resume: boolean; from: string; text: string; mid: string }): Promise<GatewayResult> {
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    const { online, from, text, mid } = p
    let to = str(req.toSessionId)
    const leave = (why: string) => fail('needs_leader', `${why}; the Walnut server delivers it`, { detail: { why: 'server_delivers' } })
    if (!slices.has(home)) return fail('needs_leader', 'this host holds no copy for that Walnut', { detail: { why: 'no_copy' } })
    if (!sessionOf(home, from)) return fail('bad_request', 'the sender is not a session of that Walnut on this host')
    // An answer whose asker runs on another host (follower-peer-relay-v1): through the companion that leads.
    if (req.kind === 'reply' && req.relay === true && !online && !liveHere(home, to)) return followerRelayReply(home, req, opId, { from, to, text, mid })
    if (!online && req.kind === 'send') {
      const before = await leaderSent(home, from, { ...(to ? { sid: to } : {}), ...(str(req.toTaskId) ? { taskId: str(req.toTaskId) } : {}) }, mid, onlineClaims.get(`${walnutOf(home)}\n${mid}`)?.state === 'relayed')
      if (before) return before
    }
    // The target stopped here, as the follower saw it: started with the message (startForMessage), or,
    // running by now (another message started it), written into as any live one below.
    let start: { taskId?: string; sid?: string } | null = null
    if (p.resume) {
      const named = to ? { sid: to } : { taskId: str(req.toTaskId) }
      for (let busy = startOf(home, named); busy; busy = startOf(home, named)) await busy
      const running = to ? (liveHere(home, to) ? to : '') : liveOfTask(home, str(req.toTaskId))
      if (running) to = running
      else start = named
    }
    if (!start && (!sessionOf(home, to) || !liveHere(home, to))) return fail('needs_leader', 'that session of this Walnut is not running on this host', { detail: { why: 'not_running_here' } })
    if (online && deps.pendingPrompt?.(to)) return leave('the session waits on a permission prompt')
    if (req.kind !== 'send' && req.kind !== 'reply') return fail('bad_request', 'follower.peer: kind is send or reply')
    // A message handed over while the server answered is written by one side only: whichever way
    // the follower now sends it (online, or away once the server left mid hand-off), it writes only
    // under the open hand-off's claim. With no hand-off of this id, an away write needs none.
    const handedOver = onlineClaims.has(`${walnutOf(home)}\n${mid}`)
    const claim = online || handedOver ? claimOnline(home, mid) : null
    if ((online || handedOver) && !claim) return leave('the hand-off of this message ended')
    try {
      if (start) return await startForMessage(home, from, start, (t) => followerWrite(home, req, opId, { online, from, to: t.sid, text, mid, leave, claim, start: true }))
      return await followerWrite(home, req, opId, { online, from, to, text, mid, leave, claim, start: false })
    } finally { claim?.release() }
  }

  /** The task's session running here now, by the rule of a trigger fire, or ''. */
  function liveOfTask(home: string, taskId: string): string {
    const pick = triggerTargetOf(home, taskId)
    return pick.ok && !pick.resume ? pick.sid : ''
  }

  /**
   * An answer this host's own Walnut server decided whose asker runs on ANOTHER host
   * (`follower.peer {kind: 'reply', relay: true}`, 'follower-peer-relay-v1'): carried there as this
   * host's own away answer carries one (opReply: deps.relay, the cloud companion's
   * `leader.deliverText`, under the follower's message id), then settled here with the call's op id
   * on the settle record, so a retry of the call is answered from the journal and never sent again
   * (handleFollowerPeer). The asker's host journals the delivery; the Mac's drain settles once
   * (settleReplied is a no-op on a replied row). What it cannot carry (a request this host does not
   * hold or answered once already, no host named for the asker, nobody leading, the companion or
   * the asker's host taking nothing) is `needs_leader {why: 'not_relayed'}`: the follower holds the
   * call for the Mac as before. Sent with no answer in time: `hub_timeout`, it may be there already,
   * so it is neither held nor settled, and the caller is told not to send it again.
   */
  async function followerRelayReply(home: string, req: Record<string, unknown>, opId: string, p: { from: string; to: string; text: string; mid: string }): Promise<GatewayResult> {
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    const requestId = str(req.requestId)
    if (!/^rq-[a-f0-9]{6,}$/.test(requestId)) return fail('bad_request', 'follower.peer: a reply needs its rq-… id')
    const notRelayed = (why: string) => fail('needs_leader', `${why}; the Walnut server delivers the answer`, { detail: { why: 'not_relayed' } })
    const { own, copy } = findRequest(home, requestId)
    const row = own ?? copy
    if (!row) return notRelayed(`this host does not hold request ${requestId}`)
    const me = callerIdentity(home, p.from)
    if (!(row.toSessionId === p.from || (!!row.toTaskId && row.toTaskId === me.taskId))) return fail('bad_request', `request ${requestId} was not addressed to this session`)
    if (row.fromSessionId !== p.to) return fail('bad_request', `request ${requestId} was asked by another session`)
    // Answered here once already: never held for the Mac (its replay would reach the asker again).
    // The same message (a retry of the call under another op id) answers from its record, also
    // when it comes while the first still relays (answerOnce answers it 'again').
    const before = answeredBefore(home, requestId, p.mid)
    if (before) return 'sent' in before ? ok({ ...peerAnswerOf(before.sent), duplicate: true }) : before.refused
    const remoteHost = row.fromHost
    if (!remoteHost || !deps.relay) return notRelayed('the asking session runs on no host this one can reach now')
    const denied = admitWrite(p.from) ?? roomFor(home)
    if (denied) return denied
    const relay = deps.relay
    const replierTaskId = str(req.replierTaskId) || undefined
    // The asker's other requests this one answer settles (in_reply_to as a list): it reads it once.
    const also = Array.isArray(req.alsoSettle) ? req.alsoSettle.filter((x): x is string => typeof x === 'string' && /^rq-[a-f0-9]{6,}$/.test(x)) : []
    const sent = await answerOnce(home, requestId, p.mid, async () => {
      const relayed = await relay(home, { toHost: remoteHost, toSid: p.to, text: p.text, messageId: p.mid, requestId, reply: true, fromSessionId: p.from })
      if (!relayed.ok && relayed.mayHaveRun) { noteRelayGone([requestId, ...also], p.mid); return fail('hub_timeout', relayMayHaveRunWords(remoteHost)) }
      if (!relayed.ok) return notRelayed(`the answer could not be routed to ${remoteHost} (${relayed.reason})`)
      settleHere(home, requestId, own, replierTaskId, req.score, false, { opId, relayed: { toSessionId: p.to, messageId: p.mid, host: remoteHost } })
      return ok({})
    })
    if (sent === 'again') return followerRelayReply(home, req, opId, p)
    if (!sent.ok) return sent
    for (const id of also) settleHere(home, id, journalOf(home).rows[id], replierTaskId, req.score)
    deps.log('info', 'offline host: a follower\'s reply relayed to its asker\'s host', { home, requestId, from: p.from, to: p.to, toHost: remoteHost, messageId: p.mid, opId })
    return ok({ delivered: true, viaLeader: true, host: remoteHost, targetSessionId: p.to, messageId: p.mid, repliedTo: requestId, ...(also.length ? { alsoSettled: also } : {}) })
  }

  /** The words of an answer relayed to `host` with no answer in time: it may be there, so it is not sent again. */
  function relayMayHaveRunWords(host: string): string {
    return `The answer was sent to the asking session on ${host} through the cloud companion, but no word came back in time: it may have been delivered. `
      + 'Do NOT send it again; if the asker says it has nothing, answer it once more then.'
  }

  async function followerWrite(
    home: string, req: Record<string, unknown>, opId: string,
    p: { online: boolean; from: string; to: string; text: string; mid: string; leave(why: string): GatewayResult; claim: { written(answer: GatewayResult): void } | null; start: boolean },
  ): Promise<GatewayResult> {
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    const { online, from, to, text, mid, leave, start } = p
    const notWritten = (r: DeliverFailure, what: 'message' | 'answer') => (online && !r.mayHaveRun && !start ? leave(`this host could not write it (${r.reason})`) : notDelivered(r, what, start))
    if (req.kind === 'send') {
      const ask = req.ask && typeof req.ask === 'object' && !Array.isArray(req.ask) ? req.ask as Record<string, unknown> : null
      const rqId = ask ? str(ask.id) : ''
      const known = rqId ? journalOf(home).rows[rqId] : undefined
      // Away its id is the message's (requestIdOfMessage): one here already is this very message, asked again.
      if (ask && (!/^rq-[a-f0-9]{6,}$/.test(rqId) || (known && (online || known.messageId !== mid || known.fromSessionId !== from)))) return fail('bad_request', 'follower.peer: the request needs a new rq-… id')
      // The brakes the same message meets on this host's own path: the server's peer throttle while
      // it answers (handleLocal), the away write budget otherwise (opTaskSend); a full journal either way.
      // A start met them already (startForMessage).
      const denied = start ? null : roomFor(home) ?? (online ? admitPeerSend(from, to, mid) : admitWrite(from))
      if (denied) return denied
      const toTaskId = str(req.toTaskId) || undefined
      const secs = rules.clampReplyTimeoutSecs(typeof ask?.secs === 'number' ? ask.secs : undefined)
      const row = ask ? requestRow({ id: rqId, fromSessionId: from, toSessionId: to, toTaskId, preview: str(ask.preview), secs, online }) : undefined
      // The hand-off the follower read from the call's arguments (away-sends.ts), checked again here.
      const delivered = await deliverPeer(home, { fromSessionId: from, toSessionId: to, toTaskId, envelope: text, messageId: mid, row, online, opId, handOff: rules.handOffOf(req.handOff, !!row), start })
      if (!delivered.ok) {
        if (!delivered.mayHaveRun) peerSendFailed(from, to, mid)
        return notWritten(delivered, 'message')
      }
      deps.log('info', 'offline host: a follower\'s message delivered', { home, from, to, requestId: row?.id, messageId: mid, online, started: start })
      p.claim?.written(sentResult(home, { sid: to, taskId: toTaskId, title: sessionOf(home, to)?.title }, { requestId: row?.id, messageId: mid }))
      return ok({ delivered: true, targetSessionId: to, ...(toTaskId ? { targetTaskId: toTaskId } : {}), messageId: mid, ...(row ? { requestId: row.id } : {}), ...(start ? { resumed: true } : {}) })
    }
    if (req.kind === 'reply') {
      const requestId = str(req.requestId)
      if (!/^rq-[a-f0-9]{6,}$/.test(requestId)) return fail('bad_request', 'follower.peer: a reply needs its rq-… id')
      // A copy this host already answered once: a second answer is the server's (it says "late").
      if (online && !journalOf(home).rows[requestId] && journalOf(home).settledCopies.includes(requestId)) return leave('this host answered that request once already')
      if (!online) {
        const before = answeredBefore(home, requestId, mid)
        if (before) return 'sent' in before ? ok({ ...peerAnswerOf(before.sent), duplicate: true }) : before.refused
        const { own, copy } = findRequest(home, requestId)
        if (start && (own ?? copy)?.fromHost) return notStarted('the asking session runs on another host')
      }
      const denied = start ? null : (online ? null : admitWrite(from)) ?? roomFor(home)
      if (denied) return denied
      // The asker's other requests this one answer settles (in_reply_to as a list): it reads it once.
      const also = Array.isArray(req.alsoSettle) ? req.alsoSettle.filter((x): x is string => typeof x === 'string' && /^rq-[a-f0-9]{6,}$/.test(x)) : []
      const answer = { fromSessionId: from, toSessionId: to, requestId, text, messageId: mid, replierTaskId: str(req.replierTaskId) || undefined, score: req.score, online, opId, start, also }
      const write = async (): Promise<GatewayResult> => { const delivered = await deliverReply(home, answer); return delivered.ok ? ok({}) : notWritten(delivered, 'answer') }
      const sent = online ? await write() : await answerOnce(home, requestId, mid, write)
      if (sent === 'again') return followerWrite(home, req, opId, p)
      if (!sent.ok) return sent
      for (const id of also) settleHere(home, id, journalOf(home).rows[id], str(req.replierTaskId) || undefined, req.score, online)
      deps.log('info', 'offline host: a follower\'s reply delivered', { home, requestId, from, to, messageId: mid, online })
      const asker = sessionOf(home, to)
      p.claim?.written(sentResult(home, { sid: to, taskId: asker?.taskId, title: asker?.title }, { repliedTo: requestId, messageId: mid }))
      return ok({ delivered: true, targetSessionId: to, messageId: mid, repliedTo: requestId, ...(also.length ? { alsoSettled: also } : {}), ...(start ? { resumed: true } : {}) })
    }
    return fail('bad_request', 'follower.peer: kind is send or reply')
  }

  function opQueued(home: string, callerSid: string, name: string, given: Record<string, unknown>): GatewayResult {
    // Under the names the executor reads, so a close's `summary` is its result here too, never dropped.
    const rawArgs = readAsExecutor(name, given) ?? given
    const ref = typeof rawArgs.id === 'string' ? rawArgs.id : ''
    if (!ref) return fail('bad_request', `${name} needs "id"`)
    // A clock named as a duration ("6h") counts from now, not from when the server replays it:
    // journal v2 stores the value as written (apply-fields.ts). A v1 record is replayed through
    // task_update, which reads a duration from the replay and refuses a time already past.
    let args = rawArgs
    if (name === 'task_update' && rawArgs.wait_until !== undefined && rawArgs.wait_until !== null && drainsKind(home, 'task-fields')) {
      try { args = { ...rawArgs, wait_until: waitClock(rawArgs.wait_until) } } catch (err) { return fail('bad_request', (err as Error).message) }
    }
    // A review's score on a close is checked as the server checks it, before anything is queued.
    const closeScore = name === 'task_complete' ? offlineScoreOf(args.score) : undefined
    if (closeScore === null) return fail('bad_request', 'score must be {"function": n, "ux": n, "ui": n} (any of them, each 0..10) or "n/n/n"')
    const said = name === 'task_complete' ? CLOSE_NEEDS_SERVER.filter((k) => saysSomething(args[k])) : []
    if (said.length) {
      return fail('needs_leader', `A close with its ${said.join(', ')} can only be made while the Walnut server answers; the task was not completed`, { detail: { why: 'fields', fields: said } })
    }
    const { task, error } = resolveTask(home, ref)
    if (error) return error
    if (!task) return needsServer(`Task ${ref} is not in this host's offline copy; changing it`)
    let size = 0
    try { size = JSON.stringify(args).length } catch { return fail('bad_request', 'arguments are not JSON') }
    if (size > MAX_ARGS_BYTES) return fail('bad_request', `arguments are too large to queue offline (${size} bytes, limit ${MAX_ARGS_BYTES})`)
    if (drainsKind(home, 'task-fields')) {
      // Journal v2: per-field bases from the copy plus what is queued here (section 7).
      const built = taskFieldsRecord(home, task, name, args, null)
      if ('error' in built) return built.error
      // The close's score rides the record (no task field: the server keeps it as review_score).
      if (closeScore) built.record.score = { ...closeScore, at: new Date(deps.now()).toISOString(), taskId: task.id }
      const saved = append(home, built.record, false, { actor: { kind: 'session', sid: callerSid }, coalesce: true, admit: () => admitWrite(callerSid) ?? roomFor(home) })
      const no = refusal(saved)
      if (no) return no
      deps.log('info', 'offline host: write queued', { home, op: name, taskId: task.id, callerSid, kind: 'task-fields', seq: saved.ok ? saved.seq : undefined })
    } else {
      // The budget is charged under the lock (as above), so a locked refusal costs none.
      const base = slices.get(home)?.tasks.find((t) => t.id === task.id)?.updated_at
      const no = refusal(append(home, { kind: 'op', op: name, args: { ...args, id: task.id }, callerSid, ...(base ? { base } : {}) }, false, { admit: () => admitWrite(callerSid) ?? roomFor(home) }))
      if (no) return no
      deps.log('info', 'offline host: write queued', { home, op: name, taskId: task.id, callerSid })
    }
    return ok({
      queued: true, offline: true, id: task.id,
      outcome: `Saved on this host; Walnut applies this ${name} when the server reconnects (a newer change made elsewhere wins).`,
      next: 'Nothing else is required. Do not repeat the call.',
    })
  }

  /**
   * The longest MEMORY.md (sessions/agent-memory-limits.ts AGENT_MEMORY_MAX_CHARS, inlined: the factory
   * references nothing at module scope): an entry past it can never land. A host on an older release
   * holds 20,000; the Mac refuses at replay what lands past its own limit (apply-agent-memory.ts).
   */
  const AGENT_MEMORY_MAX = 6_000
  /** A task id as Walnut mints them (a task this host's copy does not hold is checked by the Mac at replay). */
  const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/

  /**
   * The op id the Mac's own route gets for this call's MEMORY.md write (src/lib/op-call-id.ts
   * writeOpId of `PUT /tasks/<task as named>/agent-memory`, the call's first write there), so the
   * Mac's applied-ops ledger sees one write whichever lands first: this record drained, or the
   * same call retried straight at the Mac. Inlined (the factory references nothing at module
   * scope); tests/providers/offline-agent-memory.test.ts holds it equal to writeOpId.
   */
  function memoryWriteOpId(callId: string, taskRef: string): string {
    const route = 'PUT /tasks/' + encodeURIComponent(taskRef) + '/agent-memory'
    let h = 0x811c9dc5
    for (let i = 0; i < route.length; i++) { h ^= route.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
    return callId + '-' + h.toString(16).padStart(8, '0') + '-0'
  }

  /**
   * agent_memory_write while away: an append only, as an `agent-memory` record that carries the
   * entry (offline-merge/apply-agent-memory.ts). The Mac adds it to the file as it stands at
   * replay, so whatever was written there meanwhile is kept. A replace needs the file this host
   * does not hold to be safe, so it is refused here, nothing saved; so is a memory folder file.
   * Each append is its own record.
   */
  function opAgentMemoryWrite(home: string, callerSid: string, args: Record<string, unknown>, callId?: unknown): GatewayResult {
    if (args.file !== undefined) return needsServer('A memory folder file (agent_memory_write file)', home)
    const mode = args.mode === undefined ? 'append' : args.mode
    if (mode !== 'append' && mode !== 'replace') return fail('bad_request', 'mode must be append or replace')
    if (mode === 'replace') {
      return fail('needs_leader', 'A replace of MEMORY.md can only be made while the Walnut server answers (this host does not hold the file it would replace); nothing was saved. An append is saved here.', { detail: { why: 'agent-memory-replace' } })
    }
    const bad = memoryContentError(args.content)
    if (bad) return bad
    const named = typeof args.task === 'string' && args.task.trim() ? args.task.trim() : ''
    const ref = named || (sessionOf(home, callerSid)?.taskId ?? '')
    if (!ref) return fail('bad_request', 'task is required (this session has no task here)')
    const { task, error } = resolveTask(home, ref)
    if (error) return error
    const taskId = task ? task.id : TASK_ID_RE.test(ref) ? ref : ''
    if (!taskId) return needsServer(`Task ${ref} is not in this host's offline copy; writing its MEMORY.md`, home)
    if (task && task.phase === 'COMPLETE') return fail('task_complete', `"${task.title}" is complete: its MEMORY.md is kept as it was.`)
    // Under the op id the Mac's route gives the same call (memoryWriteOpId): a retry of it is this
    // record here, and one entry at the Mac whether the record drains first or the retry reaches
    // the Mac first. Two calls with the same words are two entries.
    const opId = typeof callId === 'string' && /^oc-[A-Za-z0-9_-]{8,48}$/.test(callId) ? memoryWriteOpId(callId, ref) : undefined
    return appendAgentMemory(home, { kind: 'session', sid: callerSid }, callerSid, taskId, args.content, opId)
  }

  /**
   * The Mac's own refusal, by the Mac's own rule (deps.memoryRoom, agent-memory-room.ts: the writer's own text
   * must fit the room the kept lines leave), for an entry this host's copy already shows cannot land. The copy's
   * sizes and every entry still queued here for the task count: an entry of the task's own session adds to its own
   * text, another writer's (the Mac tags it "(by ...)") to the kept lines; this one counts as its own, as it does
   * at the Mac while it lands. Counted without a writer's tag, so nothing the Mac would take is refused here.
   * A copy without the sizes (an older Mac): null, the Mac checks at replay and logs a refusal, nothing lost.
   * `opId`: a retry of a call already queued is not counted twice (the journal answers it as a duplicate).
   */
  function memoryTooLong(home: string, taskId: string, content: string, opId?: string): GatewayResult | null {
    const room = deps.memoryRoom
    const row = slices.get(home)?.tasks.find((t) => t.id === taskId)
    const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
    if (!room || !row || !num(row.memory_own) || !num(row.memory_kept)) return null
    let chars = num(row.memory_chars) ? row.memory_chars : row.memory_own + row.memory_kept
    let own = row.memory_own
    let kept = row.memory_kept
    for (const r of recordsOf(home)) {
      const q = r as unknown as { kind?: string; taskId?: unknown; content?: unknown; dropped?: true; opId?: string; saveOpIds?: string[]; actor?: import('./offline-journal-core.js').JournalActor }
      if (q.kind !== 'agent-memory' || q.taskId !== taskId || q.dropped || typeof q.content !== 'string') continue
      if (opId && (q.opId === opId || q.saveOpIds?.includes(opId))) continue
      const add = room.entryChars(q.content, chars === 0)
      chars += add
      const mine = q.actor?.kind === 'session' && sessionOf(home, q.actor.sid)?.taskId === taskId
      if (mine) own += add
      else kept += add
    }
    const before = chars
    own += room.entryChars(content, chars === 0)
    if (room.fits(own, kept)) return null
    return fail('agent_memory_too_long', room.tooLong(own, kept, before), { detail: { chars: room.sizeAfter(own, kept), own, kept: room.keptHeld(kept), own_room: room.ownRoom(kept), limit: room.MAX } })
  }

  function memoryContentError(content: unknown): GatewayResult | null {
    if (typeof content !== 'string' || !content.trim()) return fail('bad_request', 'content must be a non-empty string')
    if (content.length > AGENT_MEMORY_MAX) return fail('agent_memory_too_long', `the entry is ${content.length} characters, over the ${AGENT_MEMORY_MAX}-character limit of MEMORY.md; nothing was saved`)
    return null
  }

  /**
   * The `agent-memory` append record, the one way in for a session's call answered here
   * (opAgentMemoryWrite) and the follower's (followerCall): the task already decided.
   */
  function appendAgentMemory(home: string, actor: import('./offline-journal-core.js').JournalActor, budgetKey: string, taskId: string, content: unknown, opId?: string): GatewayResult {
    const bad = memoryContentError(content) ?? memoryTooLong(home, taskId, content as string, opId)
    if (bad) return bad
    const record: OfflineRecordV2 & Record<string, unknown> = { kind: 'agent-memory', taskId, mode: 'append', content: content as string }
    const saved = append(home, record, false, { actor, ...(opId ? { opId } : {}), coalesce: false, admit: () => admitWrite(budgetKey) ?? roomFor(home) })
    const no = refusal(saved)
    if (no) return no
    deps.log('info', 'offline host: write queued', { home, op: 'agent_memory_write', taskId, actor: budgetKey, kind: 'agent-memory', seq: saved.ok ? saved.seq : undefined })
    return memoryAnswer(taskId, saved.ok && saved.duplicate === true, saved.ok ? saved.seq : undefined)
  }

  function memoryAnswer(taskId: string, duplicate: boolean, seq?: number): GatewayResult {
    return ok({
      queued: true, offline: true, task_id: taskId, mode: 'append', ...(duplicate ? { duplicate: true } : {}), ...(seq !== undefined ? { seq } : {}),
      outcome: 'Saved on this host; Walnut adds this entry to the task\'s MEMORY.md, after what it holds then, when the server reconnects.',
      next: 'Nothing else is required. Do not repeat the call.',
    })
  }

  /**
   * A task write as a `task-fields` record: every field with the value this host shows
   * now as its base (copy plus what is queued here), `'unknown'` where the copy lacks the
   * field, or the writer's own base (a replica's) when it gives one. All or nothing: a
   * field outside the queueable set refuses the whole write (`needs_leader {fields}`).
   */
  function taskFieldsRecord(
    home: string, task: OfflineSliceTask | null, name: string, args: Record<string, unknown>, given: Record<string, unknown> | null,
  ): { record: OfflineRecordV2 & Record<string, unknown> } | { error: GatewayResult } {
    const taskId = task?.id ?? String(args.id ?? '')
    const op = name === 'task_complete' ? 'task_complete' : 'task_update'
    const values: Record<string, unknown> = {}
    if (op === 'task_complete') values.phase = 'COMPLETE'
    else for (const [k, v] of Object.entries(args)) if (k !== 'id' && k !== 'messageId' && RETIRED_TASK_INPUTS.indexOf(k) === -1) values[k] = v
    const bad = Object.keys(values).filter((k) => QUEUEABLE.indexOf(k) === -1)
    if (bad.length) {
      return { error: fail('needs_leader', `${bad.join(', ')} can only be changed while the Walnut server answers; nothing of this write was saved`, { detail: { why: 'fields', fields: bad } }) }
    }
    if (!Object.keys(values).length) return { error: fail('bad_request', `${name} names no field to change`) }
    const seen = task as Record<string, unknown> | null
    const fields: Record<string, OfflineFieldWrite> = {}
    for (const [k, value] of Object.entries(values)) {
      const base = given && k in given ? given[k] : seen && k in seen ? seen[k] : 'unknown'
      fields[k] = { base: base === undefined ? 'unknown' : base, value }
    }
    return { record: { kind: 'task-fields', op, taskId, fields } }
  }

  // ── follower.op: the replica's writes while the Mac is away (replica-ops-v1) ──

  /** The write budget of a journal actor: one per session, device, trigger or plugin job. */
  function budgetOfActor(actor: import('./offline-journal-core.js').JournalActor): string {
    if (actor.kind === 'device') return `device:${actor.deviceId}`
    if (actor.kind === 'session') return actor.sid
    if (actor.kind === 'plugin-job') return `plugin-job:${actor.plugin}/${actor.job}`
    return `trigger:${actor.id}`
  }

  // task_start: a session's start of a task this host made, which the host cannot run, kept for the Mac
  // to run when it is back (`start-asked`: replica/away-starts.ts keepForMac, offline-merge/asked-starts.ts).
  const FOLLOWER_OP_KINDS: Record<string, string> = { task_update: 'task-fields', task_complete: 'task-fields', task_create: 'task-create', task_move: 'task-move', device_revoke: 'device-revoke', task_start: 'start-asked' }
  const OP_ID_RE = /^[A-Za-z0-9_-]{1,80}$/

  /**
   * Who a follower's write or start acts for. A plugin job (a host replica's own gateway
   * call) only for a Mac that drains it (`plugin-job-actor`); else `older`: an older Mac.
   */
  function actorOf(given: unknown, home: string): import('./offline-journal-core.js').JournalActor | 'older' | null {
    const a = given as { kind?: unknown; deviceId?: unknown; name?: unknown; sid?: unknown; plugin?: unknown; job?: unknown } | null
    if (!a || typeof a !== 'object') return null
    if (a.kind === 'plugin-job' && typeof a.plugin === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(a.plugin) && typeof a.job === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(a.job)) {
      return drainsKind(home, 'plugin-job-actor') ? { kind: 'plugin-job', plugin: a.plugin, job: a.job } : 'older'
    }
    if (a.kind === 'device' && typeof a.deviceId === 'string' && OP_ID_RE.test(a.deviceId)) {
      return { kind: 'device', deviceId: a.deviceId, ...(typeof a.name === 'string' && a.name ? { name: a.name.slice(0, 80) } : {}) }
    }
    if (a.kind === 'session' && typeof a.sid === 'string' && a.sid) return { kind: 'session', sid: a.sid }
    return null
  }

  /**
   * What one append cost, for the twins test: its wall time, this thread's CPU (`appendCpuMs`,
   * absent where it cannot be read) and the whole process's (which adds what the runtime's other
   * threads did meanwhile), and what no machine can stretch: how often this thread blocked in the
   * kernel (`blocks`, absent where it cannot be counted), and the disk work the journal asked for.
   */
  function appendCost(t0: bigint, u0: ReturnType<typeof process.resourceUsage>, io0: ReturnType<typeof journal.io>, b0: number | null, c0: number | null, c1: number | null): Record<string, unknown> {
    const appendMs = Number(process.hrtime.bigint() - t0) / 1e6
    const u1 = process.resourceUsage()
    const io1 = journal.io()
    const b1 = b0 === null ? null : journal.threadBlocks()
    const appendCpuMs = (u1.userCPUTime - u0.userCPUTime + u1.systemCPUTime - u0.systemCPUTime) / 1000
    const appendIo: Record<string, number> = b1 === null || b0 === null ? {} : { blocks: b1 - b0 }
    for (const k of Object.keys(io1) as Array<keyof typeof io1>) appendIo[k] = io1[k] - io0[k]
    const ms = (x: number) => Math.round(x * 1000) / 1000
    return {
      appendMs: ms(appendMs), ...(c0 !== null && c1 !== null ? { appendCpuMs: ms((c1 - c0) / 1e6) } : {}),
      appendProcessCpuMs: ms(appendCpuMs), appendIo,
    }
  }

  /**
   * One write from the replica of `home` (the twin checked the socket's home, the quiet
   * window and the daemon dir's owner). Written only as a kind the leading Mac drains;
   * a task outside the copy is taken with the replica's base. Never throws. `check: true`: whether a
   * create would be kept now, by every check of a real one, and nothing is kept (task_start_check).
   */
  function handleFollower(home: string, req: { op?: unknown; args?: unknown; actor?: unknown; opId?: unknown; base?: unknown; measure?: unknown; check?: unknown }): GatewayResult {
    try {
      const name = typeof req.op === 'string' ? req.op : ''
      const args = (req.args && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args : {}) as Record<string, unknown>
      const actor = actorOf(req.actor, home)
      if (actor === 'older') return fail('needs_leader', 'your Mac runs an older Walnut that cannot take a plugin job\'s change later; it needs your Mac', { detail: { why: 'mac_too_old' } })
      if (!actor) return fail('bad_request', 'follower.op needs an actor (the paired device, a session or a plugin job)')
      if (req.check === true && name !== 'task_create') return fail('bad_request', 'follower.op: only a task_create is checked ahead')
      if (req.opId !== undefined && (typeof req.opId !== 'string' || !OP_ID_RE.test(req.opId))) return fail('bad_request', 'follower.op: bad opId')
      // A retry of a saved write (its answer was lost) answers the saved record before any
      // gate or base: the overlay already holds the first attempt, so a Board edit's
      // version or old text would no longer match and a saved write would read as failed.
      if (typeof req.opId === 'string') {
        const first = journal.byOpId(home, req.opId)
        if (first) {
          deps.log('info', 'offline host: follower write retried', { home, op: name, opId: req.opId, seq: first.seq })
          // Another key is another create: never answered with the first one's task (op-id-create.ts, the leader's own).
          if (name === 'task_create' && first.kind === 'task-create' && args.create_key !== undefined && args.create_key !== (first as { createKey?: unknown }).createKey) {
            return fail('op_id_reused', 'This op id was already used for a create with another idempotency_key; nothing of this one was saved.')
          }
          // A create's retry names the task the first attempt made (the retry minted another id).
          const firstTask = (first as { taskId?: unknown }).taskId
          // A note save's retry hands the editor its lock again (WP11): the hash it saved.
          const n = first as unknown as { oursHash?: unknown; noteId?: unknown }
          const noteBits = first.kind === 'note' ? { ...(typeof n.oursHash === 'string' ? { contentHash: n.oursHash } : {}), ...(typeof n.noteId === 'string' ? { noteId: n.noteId } : {}) } : {}
          // A call the follower answers (followerCall) is answered again as its first attempt was.
          const again = followerCallAgain(home, first as unknown as Record<string, unknown>)
          if (again) return again
          return ok({ queued: true, offline: true, kind: first.kind, seq: first.seq, opId: String(first.opId), rev: first.rev ?? 1, duplicate: true, ...(typeof firstTask === 'string' ? { taskId: firstTask } : {}), ...noteBits })
        }
      }
      // The leader had this very create before it went away. One under a key makes the leader's own task here
      // (one id for both); with none, this host would make a second task, and cannot tell.
      if (name === 'task_create' && req.check !== true && args.create_key === undefined && deps.leaderHad?.write(req.opId)) {
        deps.log('info', 'offline host: a create the leader had is not made again', { home, opId: req.opId })
        return fail('hub_timeout', 'Your Mac had this create before it went away and may have made the task: nothing was made here. Do not create it as a new call. '
          + 'Once your Mac answers, send the very same call again (it runs at most once), or look for the task with task_list.')
      }
      const opId = typeof req.opId === 'string' ? req.opId : `op-${Math.floor(deps.now()).toString(16).padStart(12, '0')}${deps.randomHex(8)}`
      // WP11: a note save (cap note-journal-v1); its own checks and lock.
      if (name === 'note_put' || name === 'note_delete') return followerNote(home, name, args, actor, opId)
      // Task B: a session's or plugin job's call the follower decided (follower-calls).
      const call = followerCall(home, name, args, actor, opId, req.base && typeof req.base === 'object' && !Array.isArray(req.base) ? req.base as Record<string, unknown> : null)
      if (call) return call
      const kind = FOLLOWER_OP_KINDS[name] ?? (deps.boards && deps.boards.WRITE_OPS.indexOf(name) !== -1 ? 'board' : '')
      if (!kind) return fail('needs_leader', `${name || 'that write'} needs your Mac`, { detail: { why: 'not_queueable' } })
      if (!drainsKind(home, kind) || (actor.kind === 'device' && !drainsKind(home, 'device-actor'))) {
        return fail('needs_leader', 'your Mac runs an older Walnut that cannot take this change later; it needs your Mac', { detail: { why: 'mac_too_old' } })
      }
      let size = 0
      try { size = JSON.stringify(args).length } catch { return fail('bad_request', 'arguments are not JSON') }
      if (size > MAX_ARGS_BYTES) return fail('bad_request', `arguments are too large to queue (${size} bytes, limit ${MAX_ARGS_BYTES})`)
      const budgetKey = budgetOfActor(actor)
      const given = req.base && typeof req.base === 'object' && !Array.isArray(req.base) ? req.base as Record<string, unknown> : null
      let record: (OfflineRecordV2 & Record<string, unknown>) | null = null
      const taskId = typeof args.id === 'string' ? args.id.trim() : ''
      if (kind === 'task-fields') {
        if (!taskId) return fail('bad_request', `${name} needs "id"`)
        const built = taskFieldsRecord(home, resolveTask(home, taskId).task ?? null, name, { ...args, id: taskId }, given)
        if ('error' in built) return built.error
        record = built.record
      } else if (kind === 'task-create') {
        if (!OP_ID_RE.test(taskId)) return fail('bad_request', 'task_create needs the id the replica minted')
        // inherited_project (follower-create-inherited-v1): the project a session's create took from its
        // caller, for this host's readers only; every drain ignores it (replica/away-create-placement.ts).
        // local_only / not_local (follower-create-local-v1): whether its maker keeps it off outside services.
        // private / created_by_key / create_key (follower-create-keyed-v1): only for a Mac that files the task by them,
        // else it would make a plain task, and a retry of the same key there a second one. The key itself is the
        // proof this host asked with it (core/task-create-key.ts provenCreateMark): it stays in this journal and
        // goes to the Mac's drain alone (pendingFor leaves it out).
        const placementKeys = ['parent_task_id', 'project', 'inherited_project', 'group_id', 'focus_tier', 'order', 'id', 'local_only', 'not_local', 'private', 'created_by_key', 'create_key']
        const createKey = typeof args.create_key === 'string' ? args.create_key : ''
        const keyed = typeof args.created_by_key === 'string' ? args.created_by_key : ''
        if (args.created_by_key !== undefined && !/^idempotent:[0-9a-f]{64}:[0-9a-f]{64}$/.test(keyed)) return fail('bad_request', 'task_create: bad created_by_key')
        if (!!keyed !== !!createKey || createKey.length > 1024) return fail('bad_request', 'task_create: created_by_key goes with its create_key')
        if ((keyed || args.private === true) && !drainsKind(home, 'task-create-keyed')) {
          const asked = [...(args.private === true ? ['local'] : []), ...(keyed ? ['idempotency_key'] : [])]
          return fail('needs_leader', `your Mac runs an older Walnut that cannot take ${asked.join(', ')} later; the task was not made`, { detail: { why: 'mac_too_old', fields: asked } })
        }
        // One key, one task: its id comes from the key, so a pending create of that id is the key's. The
        // journal is on disk and this check and the append below run in one turn of the loop.
        const pendingCreate = keyed ? recordsOf(home).find((r) => r.kind === 'task-create' && (r as { taskId?: unknown }).taskId === taskId) as (OfflineRecordV2 & { seq: number; opId?: string; rev?: number; createdByKey?: string }) | undefined : undefined
        if (pendingCreate) {
          if (pendingCreate.createdByKey !== keyed) return fail('idempotency_conflict', 'This idempotency key already has a different create payload')
          return ok({ queued: true, offline: true, kind: 'task-create', seq: pendingCreate.seq, opId: String(pendingCreate.opId), rev: pendingCreate.rev ?? 1, duplicate: true, reused: true, taskId })
        }
        const fields: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(args)) if (placementKeys.indexOf(k) === -1) fields[k] = v
        const bad = Object.keys(fields).filter((k) => QUEUEABLE.indexOf(k) === -1)
        if (bad.length) return fail('needs_leader', `${bad.join(', ')} can only be set while the Walnut server answers`, { detail: { why: 'fields', fields: bad } })
        const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
        const placement = {
          ...(str(args.parent_task_id) ? { parentTaskId: str(args.parent_task_id) } : {}), ...(typeof args.project === 'string' ? { project: args.project } : {}),
          ...(typeof args.project !== 'string' && typeof args.inherited_project === 'string' ? { inheritedProject: args.inherited_project } : {}),
          ...(str(args.group_id) ? { groupId: str(args.group_id) } : {}), ...(str(args.focus_tier) ? { tier: str(args.focus_tier) } : {}),
        }
        record = {
          kind: 'task-create', taskId, fields, placement, ...(args.order !== undefined ? { order: args.order } : {}),
          ...(args.local_only === true ? { localOnly: true as const } : args.not_local === true ? { notLocal: true as const } : {}),
          ...(args.private === true ? { localOnly: true as const, private: true as const } : {}), ...(keyed ? { createdByKey: keyed, createKey } : {}),
        }
        if (req.check === true) return overLimit(budgetKey) ?? noRoom(home) ?? ok({ checked: true })
      } else if (kind === 'start-asked') {
        // Only a session's: its reply goes back to it, and the Mac starts it as that session.
        if (actor.kind !== 'session') return fail('needs_leader', 'starting this task needs your Mac', { detail: { why: 'start_needs_mac' } })
        if (!OP_ID_RE.test(taskId)) return fail('bad_request', 'task_start needs "id"')
        // `unproven`: the host server could not prove the session (lib/caller-unproven.ts); the record
        // carries it, never as a start argument, so the Mac's start meets the same mode ceiling as online.
        const startArgs: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(args)) if (k !== 'id' && k !== 'unproven') startArgs[k] = v
        record = { kind: 'start-asked', taskId, args: startArgs, ...(args.unproven === true ? { unproven: true as const } : {}) }
      } else if (kind === 'task-move') {
        if (!taskId) return fail('bad_request', 'task_move needs "id"')
        const an = args.anchor as { after?: unknown; before?: unknown } | null | undefined
        const anchor = an && typeof an === 'object'
          ? (typeof an.after === 'string' ? { after: an.after } : typeof an.before === 'string' ? { before: an.before } : null)
          : null
        record = { kind: 'task-move', taskId, anchor, ...(typeof args.tier === 'string' ? { tier: args.tier } : {}), base: given ?? 'unknown' }
      } else if (kind === 'device-revoke') {
        // Only a device's own sign-out: removing another needs the owner's rights, which the Mac holds.
        const deviceId = typeof args.deviceId === 'string' ? args.deviceId : ''
        if (!OP_ID_RE.test(deviceId)) return fail('bad_request', 'device_revoke needs "deviceId"')
        if (actor.kind !== 'device' || actor.deviceId !== deviceId) {
          return fail('needs_leader', 'removing another device needs your Mac', { detail: { why: 'device_changes_need_mac' } })
        }
        record = { kind: 'device-revoke', deviceId, ...(typeof args.name === 'string' && args.name ? { name: args.name.slice(0, 80) } : {}) }
      } else {
        const kit = deps.boards!
        const boardId = typeof args.task === 'string' ? args.task : ''
        // A Board outside this host's copy (no session of its team runs here) is checked
        // against the one the replica showed (its copy plus overlay), as a task is.
        const board = boardId ? boardWithOverlay(home, boardId) ?? boardOfBase(given, boardId) : undefined
        if (!board && name !== 'board_set') return fail('needs_leader', 'that Board is not kept on this host', { detail: { why: 'board_not_here' } })
        const by = actor.kind === 'device' ? `device:${actor.name ?? actor.deviceId}` : 'task:'
        const prepared = kit.prepare(board, name, args, by)
        if (!prepared.ok) return fail(prepared.code, prepared.message, prepared.detail !== undefined ? { detail: prepared.detail } : undefined)
        const postId = typeof args.postId === 'string' && OP_ID_RE.test(args.postId) ? args.postId : `bm-host-${deps.randomHex(8)}`
        record = { kind: 'board', op: name, args: { ...prepared.args, task: boardId }, ...(name === 'board_post' ? { postId } : {}) }
      }
      // What the append cost, only when the caller asks (`measure: true`, the twins test): those
      // numbers are the test's, never part of an answer a device or an agent reads.
      const measure = req.measure === true
      const b0 = measure ? journal.threadBlocks() : null
      const io0 = measure ? journal.io() : null
      const t0 = measure ? process.hrtime.bigint() : 0n
      const u0 = measure ? process.resourceUsage() : null
      const c0 = measure ? journal.threadCpuNs() : null
      const saved = append(home, record, false, { actor, opId, coalesce: kind === 'task-fields', limit: true, admit: () => admitWrite(budgetKey) })
      const c1 = c0 === null ? null : journal.threadCpuNs()
      const cost = measure ? appendCost(t0, u0!, io0!, b0, c0, c1) : null
      const no = refusal(saved)
      if (no || !saved.ok) return no ?? fail('internal', 'not saved')
      deps.log('info', 'journal append', { home, op: name, kind, opId: saved.opId, seq: saved.seq, rev: saved.rev, actor: budgetKey, ...(saved.coalesced ? { coalesced: true } : {}), ...(saved.duplicate ? { duplicate: true } : {}) })
      return ok({
        queued: true, offline: true, kind, seq: saved.seq, opId: saved.opId, rev: saved.rev,
        ...(cost ?? {}),
        ...(saved.coalesced ? { coalesced: true } : {}), ...(saved.duplicate ? { duplicate: true } : {}),
      })
    } catch (err) {
      deps.log('error', 'offline host: follower write failed', { home, error: (err as Error).message })
      return fail('internal', `offline host error: ${(err as Error).message}`)
    }
  }

  // ── follower-calls: a session's or plugin job's call its follower decided (task B) ──
  // The follower resolved the task, the target and the rules with its copies (replica/away-calls.ts,
  // away-triggers.ts); here only the mechanics, through the very record builders this host's own
  // answers use, so the Mac drains the same records. Plain follower.op kinds: an older daemon
  // answers them `not_queueable`, and its follower hands the call back as before.

  function followerCall(
    home: string, name: string, args: Record<string, unknown>, actor: import('./offline-journal-core.js').JournalActor, opId: string, given: Record<string, unknown> | null,
  ): GatewayResult | null {
    const budgetKey = budgetOfActor(actor)
    const sid = actor.kind === 'session' ? actor.sid : ''
    const tooOld = () => fail('needs_leader', 'your Mac runs an older Walnut that cannot take this change later; it needs your Mac', { detail: { why: 'mac_too_old' } })
    const needsMac = (what: string) => fail('needs_leader', `${what} needs your Mac`, { detail: { why: 'routine_writes_need_mac' } })
    switch (name) {
      case 'agent_memory_write': {
        const task = typeof args.task === 'string' ? args.task.trim() : ''
        if (!task) return fail('bad_request', 'agent_memory_write needs "task"')
        // MEMORY.md as its own kind when the Mac drains it; a memory folder note, a task the follower
        // could not name (`held`), or an older Mac: the held op the Mac replays under the call's own
        // id (holdWrite's record), as this host's own answer holds it.
        if (args.file === undefined && args.held !== true && drainsKind(home, 'agent-memory')) return appendAgentMemory(home, actor, budgetKey, task, args.content, opId)
        if (!sid || !drainsKind(home, 'held-op')) return tooOld()
        const held: Record<string, unknown> = { content: args.content, task, ...(typeof args.file === 'string' ? { file: args.file } : {}) }
        return appendHeld(home, sid, 'agent_memory_write', held, args.callId, opId)
      }
      case 'human_inbox_send':
        if (!deps.letters || !drainsKind(home, 'letter')) return tooOld()
        return appendLetter(home, actor, budgetKey, args, opId)
      case 'trigger_create': {
        if (!createsTriggers(home)) return tooOld()
        if (!sid) return needsMac('A trigger a plugin job makes')
        const p = triggerPlanOf(args)
        if (!p) return fail('bad_request', 'trigger_create: the follower sent an incomplete trigger')
        const armed = armTrigger(home, sid, p, opId)
        if ('error' in armed) return armed.error
        const w = args.park as { wait_until?: unknown } | undefined
        const waitUntil = w && typeof w.wait_until === 'string' ? w.wait_until : undefined
        const park = w && typeof w === 'object' ? followerPark(home, actor, budgetKey, p.taskId, waitUntil, opId, given) : null
        return triggerArmedAnswer(home, armed.id, p, parkWords(p, park, waitUntil))
      }
      case 'trigger_pause': case 'trigger_resume': case 'trigger_delete':
        if (!deps.triggers || !sid) return needsMac(`${name} here`)
        return opTriggerWrite(home, sid, name, args, needsMac, opId)
      case 'trigger_update':
        if (!deps.triggers || !sid) return needsMac(`${name} here`)
        if (!drainsKind(home, 'trigger-update')) return tooOld()
        return followerTriggerUpdate(home, sid, args, opId)
    }
    return null
  }

  /**
   * A trigger_update the follower decided (replica/away-trigger-update.ts): `args` the fields it
   * changed (what the Mac replays through the op), `def` the trigger as it runs now, `on` whether it
   * ran when changed. Checked by this daemon, journaled, and armed at once (applyTriggerHolds).
   */
  function followerTriggerUpdate(home: string, sid: string, a: Record<string, unknown>, opId: string): GatewayResult {
    const id = typeof a.id === 'string' ? a.id : ''
    const replay = a.args && typeof a.args === 'object' && !Array.isArray(a.args) ? a.args as Record<string, unknown> : null
    const given = a.def && typeof a.def === 'object' && !Array.isArray(a.def) ? a.def as OfflineTrigger : null
    if (!id || !replay || replay.id !== id || Object.keys(replay).length < 2 || !given || given.id !== id || typeof a.on !== 'boolean') {
      return fail('bad_request', 'trigger_update: the follower sent an incomplete change')
    }
    if (triggerOf(home, id)?.hold?.deleted) return fail('not_found', `Trigger ${id} was deleted on this host; nothing to change`)
    // Its fires are delivered into this Walnut's sessions, whichever data dir the follower named.
    const def: OfflineTrigger = { ...given, ...(given.deliver ? { deliver: { ...given.deliver, home } } : {}) }
    const checked = deps.triggers!.validate ? deps.triggers!.validate(def) : { ok: false as const, error: 'this host\'s Walnut server cannot check a trigger' }
    if (!checked.ok) return fail('bad_request', checked.error)
    const saved = refusal(append(home, { kind: 'op', op: 'trigger_update', args: replay, callerSid: sid, trigger: def, armed: a.on }, false, { opId, admit: () => admitWrite(sid) ?? roomFor(home) }))
    if (saved) return saved
    try { deps.triggers!.changed() } catch (err) { deps.log('warn', 'offline host: triggers did not follow a change here', { id, error: (err as Error).message }) }
    deps.log('info', 'offline host: trigger changed here', { home, id, fields: Object.keys(replay).filter((k) => k !== 'id'), callerSid: sid })
    return triggerChangedAnswer('trigger_update', def, false, a.on)
  }

  /** A trigger the follower decided, as armTrigger takes it (null: not whole). */
  function triggerPlanOf(a: Record<string, unknown>): TriggerPlan | null {
    const str = (v: unknown) => (typeof v === 'string' ? v : null)
    const run = str(a.run); const prompt = str(a.prompt); const description = str(a.description); const name = str(a.name); const taskId = str(a.taskId)
    const everyMs = a.everyMs; const timeoutSeconds = a.timeoutSeconds
    if (!run || !prompt || !description || !name || !taskId || typeof everyMs !== 'number' || !(everyMs >= 10_000)) return null
    if (typeof timeoutSeconds !== 'number' || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 300) return null
    if (a.max !== undefined && (typeof a.max !== 'number' || !Number.isInteger(a.max) || a.max < 0)) return null
    return {
      run, prompt, description, name, everyMs: Math.floor(everyMs), taskId, cwd: str(a.cwd) ?? '', timeoutSeconds,
      ...(typeof a.max === 'number' ? { max: a.max } : {}), watches: str(a.watches), own: a.own === true,
    }
  }

  /** The park a follower's trigger_create asked for (wait:true): a task-fields record on the base the follower showed. */
  function followerPark(
    home: string, actor: import('./offline-journal-core.js').JournalActor, budgetKey: string, taskId: string, waitUntil: string | undefined, opId: string, given: Record<string, unknown> | null,
  ): GatewayResult {
    if (!drainsKind(home, 'task-fields')) return fail('needs_leader', 'your Mac runs an older Walnut that cannot take a park later')
    const wait_until = waitUntil ?? new Date(deps.now() + 4 * 3_600_000).toISOString()
    const built = taskFieldsRecord(home, null, 'task_update', { id: taskId, phase: 'WAITING', wait_until }, given)
    if ('error' in built) return built.error
    const saved = refusal(append(home, built.record, false, { actor, opId: `${opId.slice(0, 74)}-park`, coalesce: true, limit: true, admit: () => admitWrite(budgetKey) ?? roomFor(home) }))
    return saved ?? ok({ queued: true })
  }

  /** The answer a retried follower call gets: the one its first attempt got (null: not such a record). */
  function followerCallAgain(home: string, r: Record<string, unknown>): GatewayResult | null {
    const seq = typeof r.seq === 'number' ? r.seq : 0
    if (r.kind === 'agent-memory' && typeof r.taskId === 'string') return memoryAnswer(r.taskId, true, seq)
    if (r.kind === 'letter' && typeof r.letterId === 'string') return letterAnswer(home, r.letterId, seq, true)
    if (r.kind !== 'op' || typeof r.op !== 'string') return null
    const a = (r.args ?? {}) as Record<string, unknown>
    if (r.op === 'trigger_create' && typeof a.id === 'string') {
      const plan = { name: String(a.name ?? ''), description: String(a.description ?? ''), everyMs: Number(a.every) || 0, run: String(a.run ?? ''), cwd: typeof a.cwd === 'string' ? a.cwd : '', taskId: String(a.session ?? '') }
      return triggerArmedAnswer(home, a.id, plan, '', true)
    }
    if (TRIGGER_WRITE_OPS.indexOf(r.op) !== -1 && r.trigger && typeof r.trigger === 'object') return triggerChangedAnswer(r.op, r.trigger as OfflineTrigger, true, r.armed === true)
    return null
  }

  /** The Board a follower write names as its base (the replica's copy plus overlay), or undefined. */
  function boardOfBase(given: Record<string, unknown> | null, boardId: string): OfflineSliceBoard | undefined {
    if (!given || typeof given.html !== 'string' || typeof given.version !== 'number') return undefined
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, never> : {})
    return { taskId: boardId, html: given.html, version: given.version, threads: obj(given.threads), marks: obj(given.marks), projects: obj(given.projects), choices: obj(given.choices) }
  }

  // ── the Board copy (offline-board-core.ts) ──

  /** The board a call is about: the task it names, else the caller's team board. */
  function boardIdFor(home: string, callerSid: string, given: unknown): string | undefined {
    const slice = slices.get(home)
    if (!slice) return undefined
    const boards = slice.boards ?? []
    if (typeof given === 'string' && given.trim()) {
      const ref = given.trim()
      const exact = boards.find((b) => b.taskId === ref)
      if (exact) return exact.taskId
      const task = resolveTask(home, ref).task
      return task && (boards.some((b) => b.taskId === task.id) || slice.boardOf?.[task.id] === task.id) ? task.id : undefined
    }
    const own = callerIdentity(home, callerSid).taskId
    return own ? slice.boardOf?.[own] : undefined
  }

  /** The board as this host sees it: the copy, then every write made here since. */
  function boardWithOverlay(home: string, boardId: string): OfflineSliceBoard | undefined {
    const kit = deps.boards!
    let board = (slices.get(home)?.boards ?? []).find((b) => b.taskId === boardId)
    for (const r of recordsOf(home)) {
      if (r.kind === 'board') {
        // Journal v2: the writer is the record's actor; a post keeps its writer-minted id.
        if (kit.WRITE_OPS.indexOf(r.op) === -1 || r.args.task !== boardId) continue
        const a = r.actor
        const sessionTask = a?.kind === 'session' ? callerIdentity(home, a.sid).taskId : undefined
        const by = sessionTask ? `task:${sessionTask}` : a?.kind === 'device' ? `device:${a.name ?? a.deviceId}` : 'agent'
        const postId = r.postId
        board = kit.apply(board, r.op, r.args, by, new Date(r.at).toISOString(), boardId, () => postId ?? `bm-offline-${r.seq}`)
        continue
      }
      // A held Board write (holdWrite) is the server's to run: this host never applied it.
      if (r.kind !== 'op' || r.held === true || kit.WRITE_OPS.indexOf(r.op) === -1 || r.args.task !== boardId) continue
      const opTask = callerIdentity(home, r.callerSid).taskId
      const by = opTask ? `task:${opTask}` : 'agent'
      board = kit.apply(board, r.op, r.args, by, new Date(r.at).toISOString(), boardId, () => `bm-offline-${r.seq}`)
    }
    return board
  }

  function opBoard(home: string, callerSid: string, name: string, args: Record<string, unknown>): GatewayResult {
    const kit = deps.boards!
    const boardId = boardIdFor(home, callerSid, args.task)
    if (!boardId) return needsServer(`The Board of that task is not kept on this host; ${name === 'board_get' ? 'reading' : 'writing'} it`)
    const board = boardWithOverlay(home, boardId)
    if (name === 'board_get') {
      if (!board) {
        return ok({
          task_id: boardId, board: null, offline: true, as_of: asOf(home),
          outcome: `Task ${boardId} has no board yet (this host's copy). ${offlineNote(home)}`,
          next: 'Make one with board_set; it is applied here now and reaches Walnut when the server reconnects.',
        })
      }
      return ok({
        task_id: boardId,
        board: { html: board.html, version: board.version, updated_at: board.updated_at, updated_by: board.updated_by },
        threads: board.threads ?? {}, marks: board.marks ?? {}, projects: board.projects ?? {}, choices: board.choices ?? {},
        offline: true, as_of: asOf(home),
        outcome: `Board of ${boardId} (this host's copy, with the writes made here): version ${board.version}, ${board.html.length} chars of html. ${offlineNote(home)}`,
        next: 'Keep it current with board_edit; a write is applied here now and reaches Walnut when the server reconnects.',
      })
    }
    // Any session writes any board it can see here, as online (board-team.ts); the writer is recorded.
    const me = callerIdentity(home, callerSid)
    const prepared = kit.prepare(board, name, args, me.taskId ? `task:${me.taskId}` : 'agent')
    if (!prepared.ok) return fail(prepared.code, prepared.message, prepared.detail !== undefined ? { detail: prepared.detail } : undefined)
    const denied = admitWrite(callerSid) ?? roomFor(home)
    if (denied) return denied
    const saved = drainsKind(home, 'board')
      // Journal v2: a post carries its writer-minted id, so a replay can never post twice.
      ? append(home, { kind: 'board', op: name, args: { ...prepared.args, task: boardId }, ...(name === 'board_post' ? { postId: `bm-host-${deps.randomHex(8)}` } : {}) }, false, { actor: { kind: 'session', sid: callerSid } })
      : append(home, { kind: 'op', op: name, args: { ...prepared.args, task: boardId }, callerSid })
    const no = refusal(saved)
    if (no) return no
    const after = boardWithOverlay(home, boardId)
    deps.log('info', 'offline host: board write queued', { home, op: name, boardId, callerSid })
    return ok({
      queued: true, offline: true, task_id: boardId, ...(after ? { version: after.version } : {}),
      outcome: `Applied to this host's copy of the Board of ${boardId}${after ? ` (now version ${after.version})` : ''}; Walnut applies it when the server reconnects, and its own checks decide again.`,
      next: 'Nothing else is required. Do not repeat the call.',
    })
  }

  // ── a letter to the user while the server is away (human_inbox_send) ──

  /**
   * Checked as the op and the store check it online (letter-check.ts), its body saved as a
   * blob, and journaled as a `letter` record; the Mac sends it through its own letter path
   * when it drains it (offline-merge/apply-letter.ts), with the id minted here, so the
   * session can name the letter now and reply in its thread once the server is back.
   */
  function opLetter(home: string, callerSid: string, args: Record<string, unknown>): GatewayResult {
    return appendLetter(home, { kind: 'session', sid: callerSid }, callerSid, args)
  }

  /**
   * A letter's checks, blob and `letter` record: a session's call answered here (opLetter) and
   * the follower's (followerCall) alike. `opId`: the follower's (a retry of its write is the first
   * record); this host's own call mints one.
   */
  function appendLetter(home: string, actor: import('./offline-journal-core.js').JournalActor, budgetKey: string, args: Record<string, unknown>, opId?: string): GatewayResult {
    const letters = deps.letters!
    const badArgs = letters.opArgs(args)
    if (badArgs) return fail('bad_request', badArgs)
    const checked = letters.shape(args)
    if (!checked.ok) return fail('bad_request', checked.message)
    const format = checked.shape.format
    const body = String(args[format])
    const over = letters.oversize({ [format]: body, text: args.text })
    if (over) return fail('bad_request', `${over.name} is ${over.bytes} bytes, over the ${over.max}-byte letter cap: link a file instead of inlining a big artifact`)
    const rest: Record<string, unknown> = {}
    for (const k of Object.keys(args)) if (k !== 'markdown' && k !== 'html') rest[k] = args[k]
    if (JSON.stringify(rest).length > MAX_ARGS_BYTES) return fail('bad_request', `the letter's fields are too large to save on this host (limit ${MAX_ARGS_BYTES} bytes besides the body)`)
    const minted = `lt-${deps.now().toString(36)}-${deps.randomHex(3)}`
    const saved = journal.appendBlobs(home, { kind: 'letter', letterId: minted, format, args: rest }, { bodyBlob: Buffer.from(body, 'utf8') }, {
      actor, limit: true, ...(opId ? { opId } : {}),
      admit: (() => admitWrite(budgetKey) ?? roomFor(home)) as unknown as () => { ok: false; error: { code: string; message: string; retryAfterMs?: number } } | null,
    })
    const no = refusal(saved)
    if (no || !saved.ok) return no ?? fail('internal', 'not saved')
    if (!saved.duplicate) { try { deps.onJournal?.(home) } catch { /* a notify failure never loses the record */ } }
    // A retry of a saved letter names the letter its first attempt saved.
    const first = saved.duplicate ? (journal.byOpId(home, saved.opId) as { letterId?: unknown } | undefined)?.letterId : undefined
    const letterId = typeof first === 'string' ? first : minted
    deps.log('info', 'offline host: letter queued', { home, letterId, actor: budgetKey, type: args.type, format, bytes: Buffer.byteLength(body), seq: saved.seq, opId: saved.opId, ...(saved.duplicate ? { duplicate: true } : {}) })
    return letterAnswer(home, letterId, saved.seq, saved.duplicate === true)
  }

  function letterAnswer(home: string, letterId: string, seq: number, duplicate = false): GatewayResult {
    return ok({
      letterId, queued: true, offline: true, kind: 'letter', seq, ...(duplicate ? { duplicate: true } : {}),
      outcome: `Saved on this host, not in the user's inbox yet: Walnut sends letter ${letterId} when the server is back, at the time you sent it. ${offlineNote(home)}`,
      next: 'Do not send it again. If the user answers, the answer arrives as a message in this session; reply in the thread with human_inbox_reply and this letterId once the server is back.',
    })
  }

  // ── writes held for the server: nothing else could take them (holdWrite) ──

  /**
   * A message (task_send, session_send), a memory write (agent_memory_write) or a set-up call (a
   * usage_watch write, a kept-local trigger_create; for a Mac that drains `held-setup`: 2026-12-08,
   * both came back needs_leader while the Mac slept and had to be run again) that neither this
   * host nor the cloud companion can carry out while the Walnut server is away is held here, and
   * the caller hears "queued", not an error (2026-11-13, the org reflection: a VP's sends to another
   * host's task and to its own lead, and its memory writes, failed with hub_unreachable at 04:01,
   * 04:08 and 05:30 UTC and were resent by hand). The gateway asks only after this host's own answer
   * and the companion both said hub_unreachable (daemon-standalone.ts sendGatewayRequest, its twin).
   * Journaled as an `op` record under the call's own id: a retry of the same call is answered, never
   * written twice, and the Mac replays it once through the op (offline-handover.ts, the call-id
   * ledger), as the session that made it. Only for a Mac that drains `held-op` (MAC_DRAINS); never a
   * call outside a known session, nor one whose arguments ride in a file. Null: not held.
   */
  /**
   * `opIdWithoutCall`: the record's op id when the call has no call id (a follower's own op id: its
   * retry is held once). `when`: why the hold is asked (HoldWhen, from follower-gateway-core.ts
   * holdOptionsOf; none: nothing took it), which with HELD_WHEN decides what is held, and
   * HELD_CALL_WRITES which calls write (a read is never held). The caller's arguments are kept as
   * given: the Mac resolves "my own task" from the caller's session at replay, as online (round 2
   * review: a pinned trigger `session` named no host and was refused there). Only what must not
   * replay is left out (a trigger's id and park), and a time taken from "now" made the call's (atCallTime).
   */
  function holdWrite(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>, opIdWithoutCall?: string, opts: { when?: HoldWhen } = {}): GatewayResult | null {
    try {
      const name = typeof payload.name === 'string' ? payload.name : ''
      // A test run's write is refused, never held (core/test-run.ts): the replay has no label, so it would be an ordinary write.
      if (ofTestRun(payload)) return null
      // A close: held only as a session's close of its own task, however the hold is asked; a bulk
      // call's own row only by the gateway, which sends the rest on (holdOwnClose).
      if ((CLOSE_OPS as readonly string[]).indexOf(name) !== -1) {
        const own = holdOwnClose(home, rawCallerSid, capability, payload, opIdWithoutCall)
        return own && !own.rest ? own.held : null
      }
      const when = opts.when ?? 'nothing_took'
      const kind = Object.hasOwn(HELD_WHEN, name) ? HELD_WHEN[name]![when] : undefined
      if (capability !== 'tools.call' || !kind || typeof payload.argsFile === 'string') return null
      if (!hasHome(home) || !drainsKind(home, 'held-op') || !drainsKind(home, kind)) return null
      const callerSid = callerSidOf(home, rawCallerSid)
      // The copy may not list it: a server that resumed the session and went away again before its next
      // copy, or a session past the copy's cap. This host's own spawn record says whose it is then
      // (2026-12-31: two sessions resumed in a 15 second wake were refused every thread write for half an hour).
      if (!callerSid || (!sessionOf(home, callerSid) && deps.spawnedFor?.(callerSid) !== home)) return null
      // A message this host delivered already (its answer was lost on the way back) is never held as well.
      if (isMessageOp(name) && (payload.args as { in_reply_to?: unknown } | undefined)?.in_reply_to === undefined) {
        const given = (payload.args as { messageId?: unknown } | undefined)?.messageId
        const mid = typeof given === 'string' ? given : messageIdOfCallId(payload.callId)
        const sent = mid ? doneBefore(home, callerSid, mid, false) : null
        if (sent) return sent
      }
      const raw = (payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args) ? payload.args : {}) as Record<string, unknown>
      // A time atCallTime sets or a park it drops, spelled otherwise, is put under its own key (the executor reads it so).
      const args: Record<string, unknown> = asOpReads(name, raw, true)
      let note = ''
      // Nor is an answer held for a request this host answered already, whatever names it now, alone or
      // in a list: the replay would reach its asker again. Those of a list with no answer yet are held.
      const answers = isMessageOp(name) ? asOpReads(name, raw).in_reply_to : undefined
      const ids = [...new Set(Array.isArray(answers) ? answers : [answers])].filter((x): x is string => typeof x === 'string' && !!x)
      if (ids.length) {
        const mid = typeof raw.messageId === 'string' ? raw.messageId : messageIdOfCallId(payload.callId)
        const left = openOfAnswer(home, ids, mid)
        if ('said' in left) return left.said
        const given = ids.filter((id) => !left.open.includes(id))
        if (given.length) {
          for (const k of Object.keys(args)) if (readAs(name, k) === 'in_reply_to') delete args[k]
          args.in_reply_to = left.open
          note = ` It is held for ${left.open.join(', ')} only: ${repliesAnsweredElsewhereWords(given)}`
        }
      }
      // A read, or a call with nothing to write (HELD_CALL_WRITES), is never held.
      const writes = HELD_CALL_WRITES[name]
      if (writes === undefined || (writes !== true && !writes(asOpReads(name, args)))) return null
      if (name === 'approval_request') return holdAwayAsk(home, callerSid, payload, args)
      if (!atCallTime(home, name, args)) return null
      // A MEMORY.md replace refused as kept local stands: run hours later it would replace a file this
      // session could not read meanwhile. An append and a named note (written whole) are held.
      if (name === 'agent_memory_write' && when === 'kept_local' && args.mode === 'replace' && (typeof args.file !== 'string' || !args.file.trim())) return null
      if (name === 'trigger_create') {
        // The Mac names the trigger: an id of the caller's would read as one this host gave (opTriggerCreate refuses one too).
        delete args.id
        // A park applied when the Mac is back, maybe hours later, would park a task that is working by then.
        if (args.wait !== undefined || args.wait_until !== undefined) note = ' The wait was not applied: the task is not parked.'
        delete args.wait
        delete args.wait_until
      }
      if (name === 'agent_memory_write' && when === 'nothing_took') {
        // Held this way before own-task writes were (2026-11-13), and unchanged: its own task by
        // default (GET /me online), pinned now, so the replay writes the same one.
        if (typeof args.task !== 'string' || !args.task.trim()) {
          const me = callerIdentity(home, callerSid)
          if (!me.taskId) return null
          args.task = me.taskId
        }
      }
      return appendHeld(home, callerSid, name, args, payload.callId, opIdWithoutCall, note, threadMarks(home, callerSid, name, args))
    } catch (err) {
      deps.log('warn', 'offline host: a write could not be held', { home, error: (err as Error).message })
      return null
    }
  }

  /**
   * What a held thread op's record says beside its call, for this host's own reads meanwhile
   * (src/replica/threads-overlay.ts): the task it is for, and for one that opens a thread the id it gets,
   * where the server opens it under that id (it drains `held-thread-id`), so its session can write on it at once.
   */
  function threadMarks(home: string, callerSid: string, name: string, args: Record<string, unknown>): { forTask?: string; newThread?: string } {
    if (name.indexOf('thread_') !== 0) return {}
    const forTask = typeof args.task === 'string' && args.task.trim() ? args.task.trim() : callerIdentity(home, callerSid).taskId
    const opens = name === 'thread_create' && !args.into && drainsKind(home, 'held-thread-id')
    return { ...(forTask ? { forTask } : {}), ...(opens ? { newThread: `th-${deps.randomHex(6)}` } : {}) }
  }

  /**
   * An approval ask (approval_request) no leader can take now (2026-12-11: a push's ask on a host
   * ended "not approved" while the Mac slept, and nobody told the session when it was back). Kept as
   * a note of the step, never as the ask: what it asks for, the command and folder that ask it, and
   * whether it is single-use (all the leader reads of it). Never its detail, never the caller proof, never a
   * terminal: the leader replays none of it (offline-handover.ts keepAwayAsk holds it as a held ask,
   * held-asks.ts, and tells the session to take the step again once a fresh ask would go through),
   * so the rerun is an ordinary ask with its own proof, context and envelope. Only when this daemon
   * saw the asking process inside its session (callerProof verified): any other caller keeps the
   * refusal. One record per step of the session while it waits here (held-asks.ts stepKey: the
   * command and folder, else the line), keyed by neither call id: every copy the CLI sends again
   * comes with a new one. Never an ask made again for one the leader holds (`supersedes`).
   */
  function holdAwayAsk(home: string, callerSid: string, payload: Record<string, unknown>, args: Record<string, unknown>): GatewayResult | null {
    const proof = payload.callerProof && typeof payload.callerProof === 'object' ? payload.callerProof as { verified?: unknown } : null
    if (!proof || proof.verified !== true) return null
    // Asked again for an ask the leader already holds (`supersedes`: the cloud companion told the
    // waiting command to, follower-gateway-core.ts ASK_AGAIN_CAPABILITY): never noted. That step
    // has its ask, on the person's devices when the leader is back, and its command goes on waiting
    // on it; a note would have the session take the step a second time.
    if (typeof args.supersedes === 'string' && args.supersedes) return null
    // As the leader reads them (store.ts cleanWhat, approvals-v1.ts requesterOf), so its step is this one.
    const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
    const what = typeof args.what === 'string' ? args.what.replace(/\s+/g, ' ').trim() : ''
    if (!what || what.length > 300) return null
    const command = line(args.command, 200)
    const cwd = line(args.cwd, 400)
    const note: Record<string, unknown> = { what, ...(command ? { command } : {}), ...(cwd ? { cwd } : {}), single_use: args.single_use === true }
    const step = command ? `cmd:${command}\u0000${cwd}` : `what:${what}`
    // One id while it waits here (a copy finds it), and a new one for each time the leader is away:
    // the leader keeps the op ids it applied, and would take a later note of the same step for this one.
    const key = `held-ask-${createHash('sha256').update(`${callerSid}\n${step}`).digest('hex').slice(0, 32)}`
    const waiting = recordsOf(home).find((r) => r.kind === 'op' && typeof (r as { opId?: unknown }).opId === 'string' && String((r as { opId?: unknown }).opId).startsWith(`${key}-`))
    const opId = waiting ? String((waiting as { opId?: unknown }).opId) : `${key}-${deps.now().toString(36)}`
    return appendHeld(home, callerSid, 'approval_request', note, undefined, opId)
  }

  /**
   * The held `op` record of a call whose target is already decided (holdWrite, and the
   * follower's memory folder note: followerCall). Needs a Mac that drains `held-op`. `note`: words
   * the answer adds of what was left out of the record (a trigger's park).
   */
  function appendHeld(home: string, callerSid: string, name: string, args: Record<string, unknown>, rawCallId: unknown, opIdWithoutCall?: string, note = '', extra: { closes?: string; since?: number; forTask?: string; newThread?: string } = {}): GatewayResult {
    // The caller's call id (src/lib/op-call-id.ts) keys the record: a retry of the same call is
    // answered from the first one, never written twice. Without one, each call is its own.
    const callId = typeof rawCallId === 'string' && /^oc-[A-Za-z0-9_-]{8,48}$/.test(rawCallId) ? rawCallId : ''
    const stable = callId ? callId.slice(3).split('_').join('-') : ''
    if (isMessageOp(name) && (typeof args.messageId !== 'string' || !/^qm-[A-Za-z0-9-]{1,64}$/.test(args.messageId))) {
      // The server's own retry fence for a message (send-queue.ts), from the call id when given.
      args.messageId = stable ? `qm-host-${stable}` : messageId(undefined)
    }
    let size = 0
    try { size = JSON.stringify(args).length } catch { return fail('bad_request', 'arguments are not JSON') }
    if (size > MAX_ARGS_BYTES) return fail('bad_request', `arguments are too large to hold on this host (${size} bytes, limit ${MAX_ARGS_BYTES})`)
    // The caller's own call id rides along, verbatim: the Mac replays under it, so the caller's
    // retry of the same call after the server is back meets the replay instead of running again.
    // `closes`: the task a held close completes (holdOwnClose), so a second close of it is found; `since`: see holdOwnClose.
    const saved = append(home, { kind: 'op', op: name, args, callerSid, ...(callId ? { callId } : {}), held: true, ...(extra.closes ? { closes: extra.closes } : {}), ...(extra.since ? { since: extra.since } : {}), ...(extra.forTask ? { forTask: extra.forTask } : {}), ...(extra.newThread ? { newThread: extra.newThread } : {}) }, false, {
      ...(stable ? { opId: `held-${stable}` } : opIdWithoutCall ? { opId: opIdWithoutCall } : {}), limit: true, admit: () => admitWrite(callerSid) ?? roomFor(home),
    })
    const no = refusal(saved)
    if (no || !saved.ok) return no ?? fail('internal', 'not saved')
    deps.log('info', 'offline host: write held for the server', { home, op: name, callerSid, seq: saved.seq, opId: saved.opId, duplicate: saved.duplicate === true })
    // A duplicate answers the saved record's own message id (a regenerated one would name nothing).
    const rec = (saved.duplicate ? journal.byOpId(home, saved.opId) : undefined) ?? { seq: saved.seq, opId: saved.opId, args, ...extra }
    return ok(heldAnswerOf(home, name, rec, saved.duplicate === true, note))
  }

  /** The answer of a held `op` record: its first call's, and its retry's (with `duplicate`), alike. */
  function heldAnswerOf(home: string, name: string, rec: { seq?: unknown; args?: unknown }, duplicate: boolean, note = ''): Record<string, unknown> {
    const args = (rec.args && typeof rec.args === 'object' ? rec.args : {}) as Record<string, unknown>
    const message = isMessageOp(name)
    // A note that asks nothing (wake=false) is not delivered when the server is back: it waits for
    // its target's next message there, as online (quiet-notes.ts), and no reply comes.
    const quiet = message && args.in_reply_to === undefined && rules.holdsQuietly(rules.ruleInputOf(args))
    const head = { queued: true, offline: true, held: true, op: name, seq: rec.seq, ...(message ? { messageId: args.messageId } : {}), ...(duplicate ? { duplicate: true } : {}) }
    // A session's close of its own task (holdOwnClose): not complete until the server ran it with its checks.
    const closes = (rec as { closes?: unknown }).closes
    if (typeof closes === 'string' && closes) {
      return {
        ...head, closes, completed: false,
        outcome: `Held on this host: the Walnut server is away, so task ${closes} is NOT complete yet. When it is back it runs this close once (${name}), as this session, with every check it makes online, and tells this session if it refuses. ${offlineNote(home)}`,
        next: 'Do not complete it again and do not redo the work: nothing else is required.',
      }
    }
    // An ask kept as a note of its step (holdAwayAsk): nothing was asked, and this session is told when to ask again.
    if (name === 'approval_request') {
      const id = typeof (rec as { opId?: unknown }).opId === 'string' ? String((rec as { opId?: unknown }).opId) : ''
      return {
        ...head, ...(id ? { heldAsk: id } : {}), asked: false,
        // The CLI's own words (cli-core.ts awayAskWords), with its held mark ("Walnut holds this ask"), which a
        // `walnut approve` and a script read. A copy: the process manager loads no approvals module
        // (daemon-task-logic-ratchet); tests/providers/offline-host-held-ask.test.ts holds the two together.
        outcome: `Not asked yet: your Mac is away, so nothing reached the person. Walnut holds this ask${id ? ` (${id})` : ''} on this host as a note of this step and, once your Mac is back, tells this session to take the step again: its approval goes to the person's devices then. Until then do not ask again and do not ask the user about it. Keep this task open (not complete): the notice comes to this session, and a closed task is never told. ${offlineNote(home)}`,
        next: 'Nothing else is required: end your turn with one plain sentence on what you wait for, never the agent-ack line; the notice comes to this session.',
      }
    }
    // A set-up call: nothing for the caller to remember or redo; the Mac runs it, or tells this session why not.
    if (name === 'usage_watch') {
      return {
        ...head,
        outcome: `Held on this host: the Walnut server is away. Nothing to redo: when it is back it runs it once (usage_watch ${String(args.action)}), as this session, and tells this session if it refuses it. ${offlineNote(home)} Do NOT resend.`,
        next: 'Nothing else is required.',
      }
    }
    if (name === 'trigger_create') {
      return {
        ...head,
        outcome: `Held on this host: the task this trigger is for is kept local on your Mac, so the trigger is not armed on this host meanwhile. Nothing to redo: your Mac creates and arms it when it is back, once, as this session, and tells this session if it refuses it.${note} ${offlineNote(home)} Do NOT resend.`,
        next: 'Nothing else is required: do not create it again. trigger_list names it once your Mac is back.',
      }
    }
    // A write of the caller's own work (HELD_WHEN `held-own-task`): the same, once, as this session.
    if (!message && name !== 'agent_memory_write') {
      // The id of a thread it makes is the server's to give, unless this host gave it one (threadMarks).
      const given = (rec as { newThread?: unknown }).newThread
      const newThread = typeof given === 'string' && given ? ` Its thread is ${given}: thread_get and thread_update take that id now, and it keeps it.`
        : name === 'thread_create' || name === 'thread_split' ? ' The new thread\'s id is known once it is back (thread_list).' : ''
      return {
        ...head, ...(typeof given === 'string' && given ? { threadId: given } : {}),
        outcome: `Held on this host: the Walnut server is away. Nothing to redo: when it is back it runs it once (${name}), as this session, and tells this session if it refuses it.${newThread} ${offlineNote(home)} Do NOT resend.`,
        next: 'Nothing else is required.',
      }
    }
    if (quiet) {
      return {
        ...head,
        outcome: `Queued on this host: the Walnut server is away. When it is back, this note waits to ride its target's next message, or goes on its own within 15 minutes (to a task that waits on the user or is snoozed: in a turn that moves nothing on its board, its session resumed if stopped): it asks for no reply, so it starts no turn at once. ${offlineNote(home)} Do NOT resend.`,
        next: 'Nothing to wait for: no reply comes back.',
      }
    }
    return {
      ...head,
      outcome: `Queued on this host: the Walnut server is away, and when it is back it ${message ? 'delivers this message' : 'makes this write'}, once.${message ? note : ''} ${offlineNote(home)} Do NOT resend.`,
      next: message
        ? (args.in_reply_to !== undefined ? 'Nothing else is required.' : 'A reply you asked for arrives in your session once it is delivered; do not poll.')
        : 'Nothing else is required.',
    }
  }

  // ── a session's close of its own task while the server is away: held whole (held-close) ──
  // 2026-12-08: a session's `task_complete` with a result reached the cloud companion while the Mac
  // slept and completed the task at once, on data with no ships and no watches, ten seconds after the
  // session's own `usage_watch` was held here; nothing checked it when the Mac came back. A close of
  // the caller's OWN task is held whole here instead, in this journal after that session's earlier held
  // calls, and the Mac runs it once as that session, as the real op with every check it makes online
  // (offline-merge/held-close.ts; a bulk call's own row is held as its single op). Only for a Mac that
  // drains `held-close`; with an older one every close goes as before. A close of another task (a
  // lead's of its worker) and a person's are not held. Which calls close which task is one rule for
  // this host, the companion and the Mac, read as the op executor reads a call (ops/close-call.ts).

  const plainArgs = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

  /** Whether this host holds a session's close of its own task for the Mac of `home` (it drains `held-close`). */
  function holdsOwnCloses(home: string): boolean {
    return hasHome(home) && drainsKind(home, 'held-op') && drainsKind(home, 'held-close')
  }

  /**
   * Whether `ref` names the caller's own task `own` here, resolved as the server resolves a task
   * reference (the whole id wins, else the one task whose id starts with it, any length): over this
   * host's copy, and a start of its own id when the copy names no task by it.
   */
  function namesOwnTask(home: string, own: string, ref: string): boolean {
    if (!ref) return false
    if (ref === own) return true
    const hits = matchIdRef(tasksWithOverlay(home), ref, (t) => t.id)
    return hits.length === 1 ? hits[0]!.id === own : hits.length === 0 && refNamesId(ref, own, false)
  }

  type OwnClose = { taskId: string; whole: true } | { taskId: string; row: CloseRow; rest: Record<string, unknown> | null; dropped: number }

  /**
   * What of a call closes the caller's own task (ops/close-call.ts closesOfCall): the whole call
   * (`whole`), or a bulk call's first own row as its single op, with the rest of the call (null when
   * nothing else is left; `dropped`: further rows of its own task taken out, not recorded). A toggle
   * route closes only a task this host does not show complete (it reopens a complete one; a task
   * the copy lacks is not known to be finished). Null: no own close.
   */
  function ownCloseOf(home: string, callerSid: string, name: string, args: Record<string, unknown>): OwnClose | null {
    const own = sessionOf(home, callerSid)?.taskId
    const call = own ? closesOfCall(name, args) : null
    if (!own || !call) return null
    const mine = call.rows.filter((r) => namesOwnTask(home, own, r.ref) && (!r.toggle || resolveTask(home, own).task?.phase !== 'COMPLETE'))
    if (!mine.length) return null
    if (call.whole) return { taskId: own, whole: true }
    const rest = bulkWithout(name, call.read, new Set(mine.map((r) => r.index!)))
    return { taskId: own, row: mine[0]!, rest, dropped: mine.length - 1 }
  }

  /** A close of `taskId` this host already holds (any session of the task): a second one is not recorded. */
  function heldCloseOf(home: string, taskId: string): (OfflineJournalRecord & { kind: 'op' }) | undefined {
    return recordsOf(home).find((r) => r.kind === 'op' && r.held === true && (r as { closes?: unknown }).closes === taskId) as (OfflineJournalRecord & { kind: 'op' }) | undefined
  }

  /** What a close carries beyond closing its task (its result, not_done, a body's fields), by name. */
  function closeFields(op: string, args: Record<string, unknown>): string[] {
    const read = readAsExecutor(op, args) ?? args
    if (op === 'api') return Object.keys(plainArgs(read.body)).filter((k) => k !== 'phase' && k !== 'status')
    return Object.keys(read).filter((k) => k !== 'id' && k !== 'phase' && read[k] !== undefined)
  }

  /**
   * The answer to a close of a task while another close of it is held here (round 1 review: the
   * second close heard the first's answer and its own fields were dropped with no word): not
   * recorded, what the held one carries, and that this one's fields are not kept.
   */
  function heldAgainAnswer(home: string, first: OfflineJournalRecord & { kind: 'op' }, name: string, args: Record<string, unknown>): Record<string, unknown> {
    const closes = String((first as { closes?: unknown }).closes ?? '')
    const carried = closeFields(first.op, first.args)
    const mine = closeFields(name, args)
    // The same close: the same op and arguments as the executor reads them, in any key order.
    const read = (op: string, a: Record<string, unknown>) => { const r = readAsExecutor(op, a) ?? a; return JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]])) }
    const same = name === first.op && read(name, args) === read(first.op, first.args)
    const theirs = carried.length ? `it carries ${carried.join(', ')}` : 'it carries nothing beyond the close'
    const ours = same ? 'This call is the same close, so nothing of it is lost.'
      : mine.length ? `This call was NOT recorded: its ${mine.join(', ')} ${mine.length === 1 ? 'is' : 'are'} not kept, and the server will not see ${mine.length === 1 ? 'it' : 'them'}.`
        : 'This call was NOT recorded.'
    return {
      queued: true, offline: true, held: true, recorded: false, duplicate: true, op: first.op, seq: first.seq, closes, completed: false,
      outcome: `A close of task ${closes} is already held on this host for the Walnut server (${first.op}, seq ${String(first.seq)}): ${theirs}. ${ours} The task is NOT complete yet: when the server is back it runs the held close once, as this session, with every check it makes online, and tells this session if it refuses. ${offlineNote(home)}`,
      next: 'Do not complete it again. What the held close carries is what the server gets; to change that, complete the task again once the Walnut server answers.',
    }
  }

  /**
   * A session's close of its own task while the server is away, held whole for the Mac: the call as
   * given, under its call id, with `closes` naming the task and `since` the time (the Mac's clock)
   * the Mac last confirmed this host's copy, from which the Mac reads what the session shipped. The
   * gateway asks this before anything could take the call (this host's own server, the cloud
   * companion, this daemon's own away answer: daemon-standalone.ts sendGatewayRequest), and every
   * hold asked later asks it too (holdWrite). A retry of the call answers as its first; another close
   * of a task already held is not recorded (heldAgainAnswer). `rest`: what is left of a bulk call once
   * its own row is held, which goes on as before. Null: not held (no own close, an older Mac, a
   * session this host does not know, a file's arguments).
   */
  function holdOwnClose(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>, opIdWithoutCall?: string):
    { held: GatewayResult; taskId: string; rest?: Record<string, unknown>; dropped?: number } | null {
    try {
      const name = typeof payload.name === 'string' ? payload.name : ''
      if (capability !== 'tools.call' || (CLOSE_OPS as readonly string[]).indexOf(name) === -1 || typeof payload.argsFile === 'string' || ofTestRun(payload)) return null
      if (!holdsOwnCloses(home)) return null
      const callerSid = callerSidOf(home, rawCallerSid)
      if (!callerSid || !sessionOf(home, callerSid)) return null
      const own = ownCloseOf(home, callerSid, name, plainArgs(payload.args))
      if (!own) return null
      const op = 'row' in own ? own.row.op : name
      const args = 'row' in own ? own.row.args : { ...plainArgs(payload.args) }
      const first = heldCloseOf(home, own.taskId)
      const retry = !!first && typeof payload.callId === 'string' && first.callId === payload.callId
      if (first && !retry) deps.log('info', 'offline host: a close of a task already held is not recorded', { home, taskId: own.taskId, callerSid, seq: first.seq })
      const since = Number(slices.get(home)?.asOf)
      const held = first
        ? ok(retry ? heldAnswerOf(home, String(first.op), first, true) : heldAgainAnswer(home, first, op, args))
        : appendHeld(home, callerSid, op, args, payload.callId, opIdWithoutCall, '', { closes: own.taskId, ...(Number.isFinite(since) && since > 0 ? { since } : {}) })
      const rest = 'row' in own && own.rest ? { ...payload, args: own.rest } : undefined
      const dropped = 'row' in own ? own.dropped : 0
      return { held, taskId: own.taskId, ...(rest ? { rest } : {}), ...(dropped ? { dropped } : {}) }
    } catch (err) {
      deps.log('warn', 'offline host: a close could not be held', { home, error: (err as Error).message })
      return null
    }
  }

  /**
   * The answer of a bulk call whose own row was held (holdOwnClose `rest`): the rest's own answer,
   * naming the held row beside it. A rest that failed fails as it did, saying the own row is held.
   */
  function withHeldClose(own: { held: GatewayResult; taskId: string; dropped?: number }, rest: GatewayResult): GatewayResult {
    if (!own.held.ok) return rest.ok ? own.held : rest
    const more = own.dropped ? ` ${own.dropped} more row${own.dropped === 1 ? '' : 's'} closing your own task ${own.dropped === 1 ? 'was' : 'were'} NOT recorded: one close of a task is held.` : ''
    const words = `Your own task ${own.taskId} is not in this count: ${String(own.held.result.outcome ?? '')}${more}`
    if (!rest.ok) {
      const e = rest.error
      return fail(e.code, `${e.message} (${words})`, { ...(e.detail !== undefined ? { detail: e.detail } : {}), ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}) })
    }
    const outcome = typeof rest.result.outcome === 'string' ? rest.result.outcome : ''
    return ok({ ...rest.result, held: [{ id: own.taskId, seq: own.held.result.seq }], outcome: outcome ? `${outcome} ${words}` : words })
  }

  // ── triggers: the checks this host runs (walnut-trigger) ──

  /**
   * The last create, pause, resume or delete made here per Walnut and trigger id, until
   * the server takes it. Per Walnut: two Walnuts on one host each hold their own. A
   * trigger created here stays `created` through the changes made to it after.
   */
  function triggerHoldsByHome(): Map<string, Map<string, TriggerHold>> {
    const out = new Map<string, Map<string, TriggerHold>>()
    for (const home of journal.homes()) {
      const holds = new Map<string, TriggerHold>()
      for (const r of recordsOf(home)) {
        if (r.kind !== 'op' || TRIGGER_WRITE_OPS.indexOf(r.op) === -1) continue
        const id = typeof r.args.id === 'string' ? r.args.id : ''
        if (!id) continue
        const prev = holds.get(id)
        const def = r.trigger ?? prev?.def
        const created = r.op === 'trigger_create' || prev?.created === true
        const update = r.op === 'trigger_update'
        // A change alone leaves on and off where it was: to a switch made here, else to the server's set.
        const keepsState = update && (!prev || prev.keepsState === true)
        holds.set(id, {
          home, on: update ? (prev && !prev.keepsState ? prev.on : r.armed === true) : r.op === 'trigger_resume' || r.op === 'trigger_create',
          ...(r.op === 'trigger_delete' || (update && prev?.deleted) ? { deleted: true } : {}), ...(created ? { created: true as const } : {}), ...(def ? { def } : {}),
          ...(update || prev?.updated ? { updated: true as const } : {}), ...(keepsState ? { keepsState: true as const } : {}),
        })
      }
      if (holds.size) out.set(home, holds)
    }
    return out
  }

  /**
   * The server's set with the holds of one Walnut over it (both daemon twins arm this): a trigger
   * paused or deleted here stays off even when a set that still carries it arrives first (the
   * reconnect pushes the set while the journal drains), one paused and resumed or created here runs
   * from its def, and one changed here runs its changed def in place of the server's while the
   * server's set still decides whether it runs. `parse`: the daemon's validateTriggerDef.
   */
  function applyTriggerHolds<D extends { id: string }>(holds: Map<string, TriggerHold>, defs: D[], parse: (raw: unknown) => { ok: true; def: D } | { ok: false }): D[] {
    if (holds.size === 0) return defs
    const out: D[] = []
    for (const def of defs) {
      const h = holds.get(def.id)
      if (h && !h.keepsState && h.on === false) continue
      const parsed = h && h.updated && h.def ? parse(h.def) : null
      out.push(parsed && parsed.ok ? parsed.def : def)
    }
    for (const [tid, hold] of holds) {
      if (!hold.on || !hold.def || hold.keepsState || out.some((def) => def.id === tid)) continue
      const parsed = parse(hold.def)
      if (parsed.ok) out.push(parsed.def)
    }
    return out
  }

  /** Every Walnut's holds by trigger id, for a count. */
  function triggerHolds(): Map<string, TriggerHold> {
    const out = new Map<string, TriggerHold>()
    for (const holds of triggerHoldsByHome().values()) for (const [id, hold] of holds) out.set(id, hold)
    return out
  }

  function holdsOf(home: string): Map<string, TriggerHold> {
    return triggerHoldsByHome().get(home) ?? new Map<string, TriggerHold>()
  }

  /** Whose an armed trigger is: the set it came in, else (an older server's set) the Walnut it delivers to. */
  function armedHome(t: { home?: string; def: OfflineTrigger }): string | undefined {
    return t.home || t.def.deliver?.home
  }

  function everyLabel(ms: number): string {
    if (!(ms > 0)) return 'unknown'
    if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`
    if (ms % 60_000 === 0) return `${ms / 60_000}m`
    return `${Math.round(ms / 1000)}s`
  }

  function iso(ms: number | undefined): string | undefined {
    return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined
  }

  /** A trigger of this Walnut on this host: armed now, or switched off here. */
  function triggerOf(home: string, id: string): { def: OfflineTrigger; status?: OfflineTriggerStatus; hold?: TriggerHold } | undefined {
    const hold = holdsOf(home).get(id)
    const armed = deps.triggers?.armed().find((t) => t.def.id === id && armedHome(t) === home)
    if (armed) return { def: armed.def, status: armed.status, ...(hold ? { hold } : {}) }
    if (hold?.def) return { def: hold.def, hold }
    return undefined
  }

  /**
   * This Walnut's triggers on this host: armed now, or paused or deleted here (with the def a
   * change here kept). trigger_list here and the follower's (follower.triggers) read it.
   */
  function hereTriggers(home: string): Array<{ def: OfflineTrigger; state: 'armed' | 'paused' | 'deleted'; status?: OfflineTriggerStatus; hold?: TriggerHold }> {
    const holds = holdsOf(home)
    const out: Array<{ def: OfflineTrigger; state: 'armed' | 'paused' | 'deleted'; status?: OfflineTriggerStatus; hold?: TriggerHold }> = (deps.triggers?.armed() ?? [])
      .filter((t) => armedHome(t) === home)
      .map((t) => ({ def: t.def, state: 'armed' as const, ...(t.status ? { status: t.status } : {}), ...(holds.get(t.def.id) ? { hold: holds.get(t.def.id) } : {}) }))
    for (const [id, hold] of holds) {
      if (hold.home !== home || hold.on || !hold.def || out.some((t) => t.def.id === id)) continue
      out.push({ def: hold.def, state: hold.deleted ? 'deleted' : 'paused', hold })
    }
    return out
  }

  /**
   * This Walnut's triggers here as the follower merges them into its routines copy: each one's
   * def, state and status, for one created here the description its record keeps, and for one
   * changed here what changed (`changes`: trigger_update's arguments, the later over the earlier).
   */
  function followerTriggers(home: string, id?: unknown): Record<string, unknown> {
    const described = new Map<string, string>()
    const changed = new Map<string, Record<string, unknown>>()
    for (const r of recordsOf(home)) {
      if (r.kind === 'op' && r.op === 'trigger_create' && typeof r.args.id === 'string' && typeof r.args.description === 'string') described.set(r.args.id, r.args.description)
      if (r.kind === 'op' && r.op === 'trigger_update' && typeof r.args.id === 'string') {
        const { id: tid, ...fields } = r.args
        changed.set(tid as string, { ...(changed.get(tid as string) ?? {}), ...fields })
      }
    }
    const triggers = hereTriggers(home)
      .filter((t) => typeof id !== 'string' || t.def.id === id)
      .map((t) => ({
        id: t.def.id, state: t.state, def: t.def, ...(t.status ? { status: t.status } : {}),
        ...(t.hold?.created ? { created: true } : {}), ...(described.has(t.def.id) ? { description: described.get(t.def.id) } : {}),
        ...(changed.has(t.def.id) ? { changes: changed.get(t.def.id) } : {}),
      }))
    return { host: slices.get(home)?.host ?? '', runsTriggers: !!deps.triggers, triggers }
  }

  function opTriggerList(home: string, args: Record<string, unknown> = {}): GatewayResult {
    const host = slices.get(home)?.host ?? ''
    const holds = holdsOf(home)
    const row = (def: OfflineTrigger, state: 'armed' | 'paused', status?: OfflineTriggerStatus) => ({
      id: def.id, name: def.name, every: everyLabel(def.everyMs), host, enabled: state === 'armed', state,
      run: def.check.run, ...(def.check.cwd ? { cwd: def.check.cwd } : {}),
      ...(def.deliver?.taskId ? { task: def.deliver.taskId } : {}),
      ...(status && iso(status.nextRunAtMs) ? { nextCheckAt: iso(status.nextRunAtMs) } : {}),
      ...(status && iso(status.lastRunAtMs) ? { lastCheckAt: iso(status.lastRunAtMs) } : {}),
      ...(status && iso(status.lastFireAtMs) ? { lastFireAt: iso(status.lastFireAtMs) } : {}),
      ...(status ? { consecutiveErrors: status.consecutiveErrors ?? 0, unackedFires: status.pendingFires ?? 0 } : {}),
      ...(holds.get(def.id) ? { changedHere: holds.get(def.id)!.created && holds.get(def.id)!.on ? 'created' : holds.get(def.id)!.on ? 'resumed' : 'paused' } : {}),
      // Created here: the server has no routine of this id until it reconnects.
      ...(holds.get(def.id)?.created ? { queued: true } : {}),
    })
    const triggers: Array<Record<string, unknown>> = hereTriggers(home)
      .filter((t) => t.state !== 'deleted')
      .map((t) => row(t.def, t.state === 'armed' ? 'armed' : 'paused', t.status))
    // The server's filters (src/ops/triggers.ts), honored here rather than ignored: a caller that
    // asked for one trigger must not read every one as its answer. This host's rows stay whole.
    const needle = typeof args.name === 'string' ? args.name.trim().toLowerCase() : ''
    const wanted = typeof args.state === 'string' ? args.state : ''
    const forTask = typeof args.task === 'string' ? args.task.trim() : ''
    const matched = triggers.filter((t) => (!wanted || t.state === wanted)
      && (!forTask || (typeof t.task === 'string' && t.task.startsWith(forTask)))
      && (!needle || [t.id, t.name].some((v) => typeof v === 'string' && v.toLowerCase().includes(needle))))
    const limit = typeof args.limit === 'number' && args.limit >= 1 ? Math.min(Math.floor(args.limit), 500) : 25
    const shown = matched.slice(0, limit)
    return ok({
      count: matched.length, ...(shown.length < matched.length ? { shown: shown.length, more: matched.length - shown.length } : {}),
      triggers: shown, offline: true, as_of: asOf(home),
      outcome: `${matched.length} trigger(s)${needle || wanted || forTask ? ' matching' : ''} this host checks for this Walnut, as this host runs them now. Triggers on other hosts, and ones paused or stopped before the server went away, are listed by the Walnut server.`,
      next: triggers.length > 0 && matched.length === 0
        ? 'None of this host\'s triggers matches; trigger_list with no name, state or task lists them all.'
        : triggers.length === 0
        ? (createsTriggers(home) ? 'No trigger runs here. trigger_create arms one here now.' : 'No trigger runs here. trigger_create needs the Walnut server.')
        : 'trigger_test runs a check once here; trigger_pause / trigger_delete stop one here at once.',
    })
  }

  async function opTriggerTest(home: string, callerSid: string, args: Record<string, unknown>): Promise<GatewayResult> {
    const run = typeof args.run === 'string' ? args.run.trim() : ''
    if (!run) return fail('bad_request', 'trigger_test needs "run": the shell command to run once')
    const here = slices.get(home)?.host ?? ''
    const host = typeof args.host === 'string' ? args.host : ''
    if (host && host !== here && !(host === '__local__' && here === 'local')) return needsServer(`A check on host "${host}"`)
    const denied = admitWrite(callerSid)
    if (denied) return denied
    const cwd = typeof args.cwd === 'string' && args.cwd ? args.cwd : deps.triggers!.cwdOf?.(callerSid)
    const id = typeof args.id === 'string' && args.id && triggerOf(home, args.id) ? args.id : undefined
    let result: Record<string, unknown>
    try {
      result = await deps.triggers!.test({ run, ...(cwd ? { cwd } : {}), ...(typeof args.timeoutSeconds === 'number' ? { timeoutSeconds: args.timeoutSeconds } : {}) }, id, home)
    } catch (err) {
      const message = (err as Error).message.replace(/^triggers\.test: /, '')
      return fail(/too many/.test(message) ? 'busy' : 'bad_request', message)
    }
    const parsed = result.parsed as { warnings?: unknown } | null | undefined
    const warnings = Array.isArray(parsed?.warnings) ? parsed!.warnings.map(String) : []
    const repaired = warnings.length ? ` Walnut had to repair its output, so it still counts, but fix the script: ${warnings.join('; ')}.` : ''
    const lines = typeof result.inputWarning === 'string' && result.inputWarning ? ` WARNING: ${result.inputWarning}.` : ''
    const outcome = parsed
      ? result.wouldFire
        ? `The script parsed and WOULD fire now (${Number(result.newItemCount ?? 0)} new item(s)).${repaired}${lines}`
        : `The script parsed and would NOT fire right now: that is a working check with nothing to report.${repaired}${lines}`
      : `The script did not produce a usable answer: ${String(result.error ?? 'no JSON on the last line of stdout')}`
    return ok({
      result, offline: true, outcome,
      next: !parsed
        ? 'Fix the script so its LAST stdout line is one JSON object with a boolean "fire", then test again.'
        : createsTriggers(home)
          ? 'Arm it with trigger_create (same run and cwd): this host starts checking it now, and Walnut records it when the server is back.'
          : 'Arming it (trigger_create) needs the Walnut server: create it once the server answers again.',
    })
  }

  /**
   * A pause, resume or delete of a trigger this host runs: a session's call answered here, and
   * the follower's (followerCall), which names its own answer for a trigger not run here (`notHere`).
   */
  function opTriggerWrite(home: string, callerSid: string, name: string, args: Record<string, unknown>, notHere: (what: string) => GatewayResult = needsServer, opId?: string): GatewayResult {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (!id) return fail('bad_request', `${name} needs "id"`)
    const t = triggerOf(home, id)
    const hold = t?.hold
    if (name === 'trigger_resume') {
      if (hold?.deleted) return fail('not_found', `Trigger ${id} was deleted on this host; nothing to resume`)
      if (t && !(hold && !hold.on)) {
        return ok({ id, triggerId: id, name: t.def.name, state: 'armed', changed: false, offline: true, outcome: `"${t.def.name}" is running on this host; nothing changed.`, next: 'Nothing else is required.' })
      }
      if (!t) return notHere(`Resuming trigger ${id}, which was not paused on this host`)
    } else {
      if (!t) return notHere(`Trigger ${id} is not one this host runs for this Walnut; changing it`)
      if (hold && !hold.on && (name === 'trigger_pause' || hold.deleted)) {
        return ok({ id, triggerId: id, name: t.def.name, state: hold.deleted ? 'deleted' : 'paused', changed: false, offline: true, outcome: `"${t.def.name}" is already ${hold.deleted ? 'deleted' : 'paused'} on this host; nothing changed.`, next: 'Nothing else is required.' })
      }
    }
    const denied = admitWrite(callerSid) ?? roomFor(home)
    if (denied) return denied
    const saved = refusal(append(home, { kind: 'op', op: name, args: { id }, callerSid, trigger: t!.def }, false, opId ? { opId } : {}))
    if (saved) return saved
    try { deps.triggers!.changed() } catch (err) { deps.log('warn', 'offline host: triggers did not follow a change here', { id, error: (err as Error).message }) }
    deps.log('info', 'offline host: trigger change queued', { home, op: name, id, callerSid })
    return triggerChangedAnswer(name, t!.def)
  }

  function triggerChangedAnswer(name: string, def: OfflineTrigger, duplicate = false, on = true): GatewayResult {
    const label = `"${def.name}"`
    const outcome = name === 'trigger_pause'
      ? `Paused ${label} on this host: it is not checked from now on; Walnut records the pause when the server reconnects.`
      : name === 'trigger_update'
        ? `Updated ${label} in place on this host: same id, it keeps the items it has seen and the script's cursor${on ? `, and this host runs the new settings from its next check (every ${everyLabel(def.everyMs)})` : '; it is still paused: trigger_resume starts it again'}. Walnut makes the same change when the server reconnects.`
      : name === 'trigger_resume'
        ? `Resumed ${label} on this host: the first check runs within seconds, every ${everyLabel(def.everyMs)} after that; Walnut records it when the server reconnects.`
        : `Deleted ${label} on this host: nothing checks it any more; Walnut deletes the trigger when the server reconnects. Its check script file is untouched.`
    // triggerId: the same id under a name a link frame never takes (its own `id` addresses the answer).
    return ok({
      id: def.id, triggerId: def.id, name: def.name, state: name === 'trigger_update' ? (on ? 'armed' : 'paused') : name === 'trigger_resume' ? 'armed' : name === 'trigger_pause' ? 'paused' : 'deleted',
      changed: true, queued: true, offline: true, ...(duplicate ? { duplicate: true } : {}), outcome, next: 'Nothing else is required. Do not repeat the call.',
    })
  }

  /**
   * A wait clock as the server reads one (core/task-wait-clock.ts parseWaitUntil): an ISO
   * time or a duration from now ("90m", "6h", "3d"), turned into a time HERE, so a queued
   * park keeps the clock its caller meant and not one counted from when the server is back.
   * `''` = no clock, undefined = none named; a string that is neither throws.
   */
  function waitClock(raw: unknown): string | undefined {
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'string' && typeof raw !== 'number') throw new Error('wait_until must be an ISO datetime or a duration like "6h" / "3d"')
    const text = typeof raw === 'string' ? raw.trim() : String(raw)
    if (text === '') return ''
    const units: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }
    const duration = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(text)
    const now = deps.now()
    const atMs = duration ? now + Math.floor(Number(duration[1]) * units[(duration[2] ?? 'ms').toLowerCase()]) : Date.parse(text)
    if (!Number.isFinite(atMs)) throw new Error(`wait_until "${text}" is neither an ISO datetime nor a duration like "6h" / "3d"`)
    if (atMs <= now) throw new Error(`wait_until "${text}" is not in the future`)
    return new Date(atMs).toISOString()
  }

  /**
   * trigger_create while the Walnut server is away: the same checks as the server's
   * (core/routines/trigger-api.ts createTriggerRoutine), the routine's id given here, the
   * check armed here at once (a `trigger_create` record is a hold that is on, with its def),
   * and its fires delivered by this host as a fire no server claimed is. The server replays
   * the record under the same id (offline-handover.ts) and pushes its set before the ack, so
   * the trigger is never armed twice and keeps its seen ids, cursor and fires. A park the
   * caller asked for (wait:true) is its own queued task_update, after it.
   */
  function opTriggerCreate(home: string, callerSid: string, args: Record<string, unknown>): GatewayResult {
    const table = deps.triggers!
    const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
    const here = slices.get(home)?.host ?? ''
    if (text(args.template)) return needsServer('A template trigger (its check asks the Walnut server)', home)
    if (args.id !== undefined) return fail('bad_request', 'trigger_create takes no "id": Walnut names the trigger')
    const host = text(args.host)
    if (host && host !== here && !(here === 'local' && host === '__local__')) return needsServer(`A trigger on host "${host}"`, home)
    const run = text(args.run)
    if (!run) return fail('bad_request', 'run is required: the shell command that decides whether to fire')
    const prompt = text(args.prompt)
    if (!prompt) return fail('bad_request', 'prompt is required: what the session should do when it fires')
    // The host delivers the fires itself, so the prompt rides in the def (DELIVER_PROMPT_MAX).
    if (prompt.length > 32 * 1024) return needsServer('A trigger prompt over 32 KB', home)
    const description = text(args.description).replace(/\s+/g, ' ')
    if (!description) {
      return fail('bad_request', 'description is required: one or two plain sentences saying what this watches, when it fires, and what the session does then')
    }
    // TRIGGER_DESCRIPTION_MAX (trigger-api.ts).
    if (description.length > 600) return fail('bad_request', `description is ${description.length} characters; the limit is 600 (one or two sentences)`)
    // The server's own reading (core/routines/trigger-watches.ts): "ask", a letter, or "own".
    const watchKit = deps.watches ?? createTriggerWatches()
    const watch = watchKit.parse(args.watches)
    if (watch === 'invalid') return fail('bad_request', watchKit.invalid)
    const watches = watch === null ? null : watch.kind === 'own' ? watchKit.own : watch.what
    const rawEvery = args.every
    let everyMs: number | null = null
    if (typeof rawEvery === 'number' && Number.isFinite(rawEvery)) everyMs = Math.floor(rawEvery)
    else {
      const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/.exec(text(rawEvery).toLowerCase())
      const factor: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }
      if (m) everyMs = Math.floor(Number(m[1]) * factor[m[2] ?? 'ms'])
    }
    if (everyMs === null || !Number.isFinite(everyMs)) return fail('bad_request', 'every is required: milliseconds, or a duration like "30s" / "5m" / "1h"')
    // MIN_EVERY_MS (trigger-check-core.ts).
    if (everyMs < 10_000) return fail('bad_request', 'every must be at least 10s')
    if (args.wait !== undefined && typeof args.wait !== 'boolean') return fail('bad_request', 'wait must be true or false')
    let waitUntil: string | undefined
    try { waitUntil = waitClock(args.wait_until) } catch (err) { return fail('bad_request', (err as Error).message) }
    const max = args.maxFiresPerDay
    if (max !== undefined && (typeof max !== 'number' || !Number.isInteger(max) || max < 0)) {
      return fail('bad_request', 'maxFiresPerDay must be a whole number, 0 or more (0 = no limit)')
    }
    const rawTimeout = args.timeoutSeconds
    if (rawTimeout !== undefined && (typeof rawTimeout !== 'number' || !Number.isInteger(rawTimeout) || rawTimeout <= 0)) {
      return fail('bad_request', 'timeoutSeconds must be a whole number of seconds')
    }
    // clampTimeoutSeconds (trigger-check-core.ts): default 30, at most 300.
    const timeoutSeconds = Math.min(300, Math.max(1, typeof rawTimeout === 'number' ? Math.floor(rawTimeout) : 30))

    // The task its fires go to: the caller's own, or one this host holds.
    const session = text(args.session) || 'this'
    const caller = sessionOf(home, callerSid)
    let target: OfflineSliceTask | undefined
    if (session === 'this') {
      if (!caller?.taskId) return fail('bad_request', 'no calling session; pass session: <taskId>')
      target = tasksWithOverlay(home).find((t) => t.id === caller.taskId)
      if (!target) return needsServer('A trigger for a task this host does not hold', home)
    } else {
      const found = resolveTask(home, session)
      if (found.error) return found.error
      if (!found.task) return needsServer(`Task ${session} is not in this host's offline copy; a trigger for it`, home)
      target = found.task
    }
    if (target.phase === 'COMPLETE') return fail('bad_request', `task ${target.id} is complete, so a fire could not land there; point the trigger at an open task`)
    const own = caller?.taskId === target.id
    const cwd = text(args.cwd) || table.cwdOf?.(callerSid) || ''
    // The server's label (trigger-label.ts): the author's name, else one from the description, never the prompt.
    const name = deps.labels
      ? deps.labels.label({ name: args.name, description, prompt, run })
      : text(args.name) || description.slice(0, 48)
    const plan: TriggerPlan = { run, prompt, description, name, everyMs, taskId: target.id, cwd, timeoutSeconds, ...(typeof max === 'number' ? { max } : {}), watches, own }
    const armed = armTrigger(home, callerSid, plan)
    if ('error' in armed) return armed.error
    // A park is the session's call, as online: only with wait:true, never for a watch of the user.
    const park = args.wait === true && !watches
      ? opQueued(home, callerSid, 'task_update', { id: target.id, phase: 'WAITING', wait_until: waitUntil ?? new Date(deps.now() + 4 * 3_600_000).toISOString() })
      : null
    return triggerArmedAnswer(home, armed.id, plan, parkWords(plan, park, waitUntil))
  }

  /** What a trigger made here is armed with: every input decided (by this host's call, or the follower's). */
  interface TriggerPlan {
    run: string; prompt: string; description: string; name: string; everyMs: number; taskId: string; cwd: string
    timeoutSeconds: number; max?: number; watches: string | null; own: boolean
  }

  /**
   * Arm a trigger here under an id this host gives: its def checked by this daemon, the
   * `trigger_create` record (a hold that is on, with its def) the server replays under the same
   * id, and the check armed at once. The one way in for this host's call and the follower's.
   */
  function armTrigger(home: string, callerSid: string, p: TriggerPlan, opId?: string): { id: string } | { error: GatewayResult } {
    const table = deps.triggers!
    const here = slices.get(home)?.host ?? ''
    // The server's routine id shape (cron/jobs.ts generateId) with a longer random part, so
    // an id this host gives can never be one the server gave (trigger-api.ts HOST_TRIGGER_ID_RE).
    const id = `${deps.now().toString(36)}-${deps.randomHex(4)}`
    const def: OfflineTrigger = {
      id, name: p.name, everyMs: p.everyMs,
      check: { run: p.run, ...(p.cwd ? { cwd: p.cwd } : {}), timeoutSeconds: p.timeoutSeconds },
      // wireFireCap (trigger-push.ts): a stored 0 ("no limit") goes out as a cap nothing reaches.
      ...(typeof p.max === 'number' ? { limits: { maxFiresPerDay: p.max > 0 ? p.max : 1_000_000 } } : {}),
      deliver: { home, taskId: p.taskId, prompt: p.prompt },
    }
    const checked = table.validate ? table.validate(def) : { ok: false as const, error: 'this host\'s Walnut server cannot check a trigger' }
    if (!checked.ok) return { error: fail('bad_request', checked.error) }
    // What the server is asked to store, all of it decided here: the same id, the task (not
    // "this": the session could be replaced by then), this host, the cwd it runs in.
    const replayArgs: Record<string, unknown> = {
      id, run: p.run, prompt: p.prompt, description: p.description, name: p.name, every: p.everyMs, session: p.taskId, host: here === 'local' ? '__local__' : here,
      ...(p.cwd ? { cwd: p.cwd } : {}), timeoutSeconds: p.timeoutSeconds, ...(typeof p.max === 'number' ? { maxFiresPerDay: p.max } : {}), ...(p.watches ? { watches: p.watches } : {}),
    }
    // The budget is charged under the journal lock, so a locked try costs none (opQueued).
    const saved = refusal(append(home, { kind: 'op', op: 'trigger_create', args: replayArgs, callerSid, trigger: def }, false, { ...(opId ? { opId } : {}), admit: () => admitWrite(callerSid) ?? roomFor(home) }))
    if (saved) return { error: saved }
    try { table.changed() } catch (err) { deps.log('warn', 'offline host: triggers did not follow a change here', { id, error: (err as Error).message }) }
    deps.log('info', 'offline host: trigger created here', { home, id, taskId: p.taskId, everyMs: p.everyMs, callerSid })
    return { id }
  }

  /** What the answer says the trigger did to its task (`park`: the queued park's answer, null for none). */
  function parkWords(p: TriggerPlan, park: GatewayResult | null, waitUntil?: string): string {
    const own = deps.watches ? deps.watches.own : 'own'
    if (park) {
      return park.ok
        ? ` The task is queued to wait (Waiting) until it fires${waitUntil ? ` or ${waitUntil}` : ''}; Walnut applies that when the server is back.`
        : ` The task could not be parked here (${park.error.message}); park it with task_update phase=WAITING.`
    }
    if (p.watches === own) return ' The task was not parked: this trigger watches your own work (watches:"own"), which is work going on, so the task reads Working, never Waiting.'
    if (p.watches) return ' The task was not parked: this trigger watches the user\'s ask, and a wait on the user stays Needs you.'
    return p.own ? '' : ' The task it delivers into was left as it is (not your task; pass wait:true to park it).'
  }

  function triggerArmedAnswer(home: string, id: string, p: Pick<TriggerPlan, 'name' | 'description' | 'everyMs' | 'run' | 'cwd' | 'taskId'>, parked: string, duplicate = false): GatewayResult {
    const here = slices.get(home)?.host ?? ''
    return ok({
      id, triggerId: id, name: p.name, host: here, queued: true, offline: true, ...(duplicate ? { duplicate: true } : {}),
      job: { id, name: p.name, description: p.description, schedule: { kind: 'every', everyMs: p.everyMs }, check: { run: p.run, ...(p.cwd ? { cwd: p.cwd } : {}), host: here }, executor: { type: 'session', config: { target: p.taskId } } },
      outcome: `Trigger armed on this host: this host runs the check every ${everyLabel(p.everyMs)} from now on and delivers the prompt into the task's session when it fires, even while your main Walnut server is away. Walnut records trigger ${id} under this id when it is back.${parked}`,
      next: `Do not create it again. Tell the user in one line what is watched and how often. Turn it off with trigger_delete '{"id":"${id}"}' once it has done its job.`,
    })
  }

  function opWalnutStatus(home: string): GatewayResult {
    const names = awayOps(home).map((o) => o.name)
    return ok({
      mode: 'HOST_OFFLINE', server: 'not answering this host', host: slices.get(home)?.host ?? '', copyAsOf: asOf(home),
      queuedForServer: recordsOf(home).length, answersHere: names,
      outcome: `${offlineNote(home)} This host answers ${names.join(', ')} meanwhile, and keeps every write for the server.`,
      next: 'Use those calls; the rest waits for the server.',
    })
  }

  /**
   * `walnut_status` while the companion leads as this machine's own Walnut server: what works here now is
   * what the companion says it answers (`led`, by the rule that decides its calls) and what this host answers
   * itself. Null: it did not say (an older one, or no answer in time), so only this host's own list is sure.
   */
  function statusWhileLed(home: string, led: { answers: string[]; held: string[]; needsPrimary: string[] } | null): GatewayResult {
    const own = awayOps(home).concat(deps.replica ? deps.replica.ops(home) : []).map((o) => o.name)
    const here = [...new Set([...(led?.answers ?? []), ...own])].sort()
    const not = (names: string[]) => names.filter((n) => here.indexOf(n) === -1)
    const held = not(led?.held ?? [])
    const needs = not(led?.needsPrimary ?? [])
    const kept = recordsOf(home).length
    return ok({
      mode: 'COMPANION_LEADS', server: 'the cloud companion answers; your Mac is away', host: slices.get(home)?.host ?? '', copyAsOf: asOf(home),
      queuedForServer: kept, answersHere: here, ...(led ? { heldForLeader: held, needsLeader: needs } : {}),
      outcome: 'Your Mac is away and the cloud companion leads: it answers this machine as its Walnut server, with your tasks, sessions and notes. '
        + (led
          ? `${here.length} calls work here now (answersHere); what they change is saved and goes to your Mac when it is back. `
            + `${held.length} are kept and run once it is back (heldForLeader), and ${needs.length} need it and are refused at once (needsLeader).`
          : 'It did not say in time what it answers, so answersHere names only what this machine answers by itself; it takes more: make the call and read its answer.')
        + (kept ? ` ${kept} ${kept === 1 ? 'change' : 'changes'} kept on this machine ${kept === 1 ? 'waits' : 'wait'} for your Mac.` : ''),
      next: 'Work on as usual. Do not wait for your Mac unless you need a call under needsLeader.',
    })
  }

  /** One gateway request for a Walnut that is away. Never throws. */
  async function handle(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>): Promise<GatewayResult> {
    const r = await answerHere(home, rawCallerSid, capability, payload)
    return r.ok && capability === 'tools.call' ? { ...r, result: withHeldCalls(home, String(payload.name ?? ''), r.result) } : r
  }

  async function answerHere(home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>): Promise<GatewayResult> {
    const callerSid = callerSidOf(home, rawCallerSid)
    try {
      if (capability === 'tools.list') {
        const wanted = typeof payload.name === 'string' ? payload.name : ''
        const ops = awayOps(home).concat(deps.replica ? deps.replica.ops(home) : []).filter((o) => !wanted || o.name === wanted)
        return ok({ ops: ops.map((o) => ({ ...o, remote: 'allow' })), offline: true, hint: offlineNote(home) })
      }
      if (capability !== 'tools.call') return needsServer(`"${capability}"`, home)
      const name = typeof payload.name === 'string' ? payload.name : ''
      const args = (payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args) ? payload.args : {}) as Record<string, unknown>
      if (typeof payload.argsFile === 'string') {
        // The file lane is for payloads over 1 MB; this host does not read them back.
        const letterHere = name === 'human_inbox_send' && !!deps.letters && drainsKind(home, 'letter')
        return needsServer(letterHere ? 'A letter over 1 MB (its arguments ride in a file; a smaller letter is saved on this host)' : 'A call whose arguments ride in a file', home)
      }
      // A command or a copy on a host, by its op or the `api` route of one: the words say what is true
      // (the companion never runs one, it waits for the server); still hub_unreachable, so a call that
      // may wait for the server does. This host's name is its slice's, so a call to itself names the
      // session's own shell; whether a companion leads the daemon says (daemon-standalone.ts).
      // A test run's write is never kept here: whether it may be made is the server's to say (core/test-run.ts).
      if (testRunWrite(payload, home)) return needsServer("A test run's write", home)
      const acts = deps.hostActs?.of(payload)
      if (acts && deps.hostActs) return fail('hub_unreachable', deps.hostActs.words(acts.op, acts.args, slices.get(home)?.host ?? null))
      switch (name) {
        case 'task_get': return opTaskGet(home, args)
        case 'task_list': return opTaskList(home, args)
        case 'session_list': return opSessionList(home)
        case 'request_get': return opRequestGet(home, args)
        case 'task_send': case 'session_send': {
          // A message goes under its call's message id: a retry of the call is the same message, found
          // here (doneBefore, answerSentHere) and written once on the asker's host (deliverFromLeader).
          const callMid = typeof args.messageId !== 'string' ? messageIdOfCallId(payload.callId) : ''
          const mid = messageId(callMid || args.messageId)
          return await onceByMessage(home, callerSid, mid, args.in_reply_to !== undefined, () => opTaskSend(home, callerSid, { ...args, messageId: mid }))
        }
        case 'open_items': if (deps.openItems && args.words === undefined) return opOpenItems(home, callerSid, args); return needsServer('"open_items"', home)
        case 'search': if (deps.search) return opSearch(home, args); return needsServer('"search"', home)
        case 'walnut_status': return opWalnutStatus(home)
        case 'trigger_list': if (deps.triggers) return opTriggerList(home, args); return needsServer('"trigger_list"', home)
        case 'trigger_test': if (deps.triggers) return await opTriggerTest(home, callerSid, args); return needsServer('"trigger_test"', home)
        case 'trigger_pause': case 'trigger_resume': case 'trigger_delete':
          if (deps.triggers) return opTriggerWrite(home, callerSid, name, args)
          return needsServer(`"${name}"`, home)
        // A Mac that does not replay one under this host's id (an older one) gets it only online.
        case 'trigger_create':
          if (createsTriggers(home)) return whenUnlocked(home, name, () => opTriggerCreate(home, callerSid, args))
          return needsServer('"trigger_create"', home)
        // WP11: a note written while away, when the leading Mac drains notes and this host keeps them.
        case 'note_write': case 'note_edit':
          if (deps.replica && deps.replica.has(home, 'notes') && drainsKind(home, 'note')) {
            return name === 'note_write' ? opNoteWrite(home, callerSid, args) : opNoteEdit(home, callerSid, args)
          }
          // Notes turned off for this host: kept only on the Mac (4f).
          if (deps.replica && typeof deps.replica.isOff === 'function' && deps.replica.isOff(home, 'notes')) return notesNotKept()
          return needsServer(`"${name}"`, home)
        // A MEMORY.md append, when the leading Mac drains `agent-memory`; an older one: as before.
        case 'agent_memory_write':
          if (drainsKind(home, 'agent-memory')) return whenUnlocked(home, name, () => opAgentMemoryWrite(home, callerSid, args, payload.callId))
          return needsServer('"agent_memory_write"', home)
        // A letter to the user, when the leading Mac drains letters; an older one: as before.
        case 'human_inbox_send':
          if (deps.letters && drainsKind(home, 'letter')) return whenUnlocked(home, name, () => opLetter(home, callerSid, args))
          return needsServer('"human_inbox_send"', home)
        default: {
          const fromCopy = deps.replica ? deps.replica.answer(home, name, args, offlineNote(home), deps.ledByOwnServer?.(home) === true && notesChangeHere(home)) : null
          if (fromCopy) return fromCopy
          if (deps.boards && deps.boards.BOARD_OPS.indexOf(name) !== -1) return opBoard(home, callerSid, name, args)
          // A session's close of its own task is held whole, never queued as a field write (holdOwnClose).
          if (QUEUED_OPS.includes(name)) {
            const own = holdOwnClose(home, rawCallerSid, capability, payload)
            if (own && !own.rest) return own.held
            return whenUnlocked(home, name, () => opQueued(home, callerSid, name, args))
          }
          return needsServer(name ? `"${name}"` : 'That call', home)
        }
      }
    } catch (err) {
      deps.log('error', 'offline host: request failed', { home, capability, error: (err as Error).message })
      return fail('internal', `offline host error: ${(err as Error).message}`)
    }
  }

  // ── turn ends and deadlines: the fallback notice for rows this host owns ──

  async function notify(home: string, row: OfflineRequestRow, outcome: EnvelopeOutcome, lastText?: string, v?: number): Promise<void> {
    // As on the server: no Walnut notice into a COMPLETE asker's session. Withdrawn
    // (nobody was told), so the server restores it if that task is reopened.
    const askerTask = sessionOf(home, row.fromSessionId)?.taskId
    if (askerTask && tasksWithOverlay(home).find((t) => t.id === askerTask)?.phase === 'COMPLETE') {
      row.status = 'withdrawn'
      row.settledAt = new Date(deps.now()).toISOString()
      append(home, { kind: 'row', row: { ...row } })
      deps.log('info', 'offline host: asker task is complete, request withdrawn', { home, requestId: row.id })
      return
    }
    row.status = outcome === 'timeout' ? 'expired' : 'notified'
    row.outcome = outcome
    row.settledAt = new Date(deps.now()).toISOString()
    append(home, { kind: 'row', row: { ...row } })
    const remoteHost = liveHere(home, row.fromSessionId) ? undefined : row.fromHost
    if (!liveHere(home, row.fromSessionId) && !(remoteHost && deps.relay)) {
      deps.log('info', 'offline host: asker not running, notice skipped', { home, requestId: row.id })
      return
    }
    const target = sessionOf(home, row.toSessionId)
    const task = row.toTaskId ? tasksWithOverlay(home).find((t) => t.id === row.toTaskId) : undefined
    // The turn's whole answer: its result is only its last message, or empty when that said nothing. Read after the row settled above.
    const whole = outcome === 'completed' ? await deps.quoteAnswer?.(row.toSessionId, lastText ?? '', v).catch(() => undefined) : undefined
    const text = kit.buildRequestNotification(row, outcome, {
      title: target?.title ?? task?.title,
      sessionId: row.toSessionId,
      taskId: row.toTaskId,
      phase: task?.phase,
      lastMessage: whole ?? (lastText ? kit.clipNoticeMessage(lastText) : undefined),
    })
    const mid = `qm-offline-${deps.randomHex(8)}`
    const delivered = remoteHost
      ? await deps.relay!(home, { toHost: remoteHost, toSid: row.fromSessionId, text, messageId: mid, requestId: row.id, fromSessionId: row.toSessionId })
      : await deliverWithTaskRouting(home, row.fromSessionId, text, mid)
    if (delivered.ok && !remoteHost) append(home, { kind: 'delivery', fromSessionId: row.toSessionId, toSessionId: row.fromSessionId, messageId: mid, requestId: row.id })
    deps.log(delivered.ok ? 'info' : 'warn', 'offline host: notice', { home, requestId: row.id, outcome, delivered: delivered.ok, viaLeader: !!remoteHost })
  }

  /**
   * A `result` line on `sid`'s stream at offset `v`: the rows it owed an answer
   * settle as "finished without replying". Lines at or before the delivery (a
   * stream re-read after a daemon restart replays old turns) never count.
   */
  async function onResult(sid: string, line: string, v?: number, parseLine?: () => unknown): Promise<void> {
    for (const home of journal.homes()) {
      const j = journalOf(home)
      for (const row of Object.values(j.rows)) {
        if (row.status !== 'pending' || row.toSessionId !== sid || isHandingOver(row.id)) continue
        if (typeof v === 'number') {
          if (typeof row.afterV === 'number' && v <= row.afterV) continue
          if (typeof row.lastResultV === 'number' && v <= row.lastResultV) continue
          row.lastResultV = v
        }
        if (row.skipTurnEnds && row.skipTurnEnds > 0) {
          row.skipTurnEnds -= 1
          persistJournal(home)
          continue
        }
        // One voice: the server that answers says it, from its own copy of the row.
        if (row.online && deps.serverAnswers?.(home)) continue
        // A task that parked itself (WAITING: a build, a review) is not abandoning the request; its
        // answer comes later and the deadline still counts (the server holds the same, request-progress.ts).
        const owner = row.toTaskId ? tasksWithOverlay(home).find((t) => t.id === row.toTaskId) : undefined
        if (owner?.phase === 'WAITING') continue
        let parsed: { result?: unknown; is_error?: unknown } = {}
        try { parsed = (parseLine ? parseLine() : JSON.parse(line)) as typeof parsed } catch { /* the outcome still stands */ }
        await notify(home, row, parsed.is_error === true ? 'error' : 'completed', typeof parsed.result === 'string' ? parsed.result : undefined, v)
      }
    }
  }

  /**
   * A trigger fire no server claimed, written into the target task's session on
   * this host (the walnut-trigger daemon builds the envelope), the target picked by
   * this host's copy (triggerTargetOf). The fire's own queue tells the server what
   * happened, on its replay.
   */
  async function deliverTrigger(
    home: string,
    taskId: string,
    text: string,
    messageId: string,
  ): Promise<{ ok: true; sid: string; resumed?: true } | { ok: false; reason: string }> {
    const target = triggerTargetOf(home, taskId)
    if (!target.ok) return target
    return deliverTriggerTo(home, taskId, { sid: target.sid, resume: target.resume }, text, messageId)
  }

  /**
   * Which session of the task on this host takes a fire, by this host's copy: the
   * rule the host's own Walnut server applies over its copies too (host-trigger-target.ts).
   * The pick the server makes: the newest live session of the task, as this copy lists
   * them; else the stopped one, resumed with the fire as its first message (the idle
   * reaper stops a quiet CLI after two hours, so an overnight fire finds it stopped).
   * A COMPLETE task is the server's call (it refuses and tells the user), as is a task
   * with no session here (the server starts one). A message to a stopped session asks the same
   * rule (stoppedTarget); `only`: that session, when it has no task to pick by.
   */
  function triggerTargetOf(home: string, taskId: string | undefined, only?: OfflineSliceSession, message = false): HostTriggerTarget {
    const slice = slices.get(home)
    if (!slice) return { ok: false, reason: 'no host copy for this Walnut' }
    if (!deps.triggerTarget) return { ok: false, reason: 'this host\'s Walnut server has no rule for a trigger fire\'s session' }
    const task = taskId ? tasksWithOverlay(home).find((t) => t.id === taskId) : undefined
    const slot = task?.session_id
    // The copy's sessions, and the ones this host started that the copy does not list yet (as the host's own server lists them).
    const all = taskId ? sessionsHere(home) : only ? [only] : []
    const here: HostTriggerSession[] = all
      .filter((s) => !taskId || s.taskId === taskId || (!!slot && s.sid === slot))
      .map((s) => ({ sid: s.sid, live: liveHere(home, s.sid), ...(s.aside ? { aside: true } : {}), ...(s.acp && message && engineHere(home, s.sid) ? {} : { ...(s.noResume ? { noResume: true } : {}), ...(s.acp ? { acp: true } : {}) }) }))
    return deps.triggerTarget(task, here, { resume: !!deps.resume })
  }

  /**
   * The mechanics of a fire's delivery to a session picked already (by this host's copy,
   * or by the host's own Walnut server over its copies: follower.trigger.deliver): a live
   * one gets it in its FIFO (no record: the fire's queue is the record); a stopped one is
   * resumed with it as its first message and journaled `resume`, because the server's
   * record of that session still says stopped.
   */
  async function deliverTriggerTo(
    home: string,
    taskId: string,
    target: { sid: string; resume: boolean },
    text: string,
    messageId: string,
  ): Promise<{ ok: true; sid: string; resumed?: true } | { ok: false; reason: string }> {
    const sid = target.sid
    const row = sessionOf(home, sid)
    if (!row) return { ok: false, reason: 'not a session of this Walnut on this host' }
    if (row.taskId && row.taskId !== taskId) return { ok: false, reason: 'that session belongs to another task' }
    if (row.acp) return { ok: false, reason: 'the target task runs on an ACP engine; the Walnut server delivers it' }
    if (!target.resume) {
      if (!liveHere(home, sid)) return { ok: false, reason: 'that session is not running on this host' }
      try {
        // A fire's id is the same on every try (trigger-check-core.ts fireMessageId): one that went
        // before a restart lost its mark is not written again.
        const delivered = await deliverWithTaskRouting(home, sid, text, messageId, { resend: true })
        return delivered.ok ? { ok: true, sid } : { ok: false, reason: delivered.reason }
      } catch (err) {
        return { ok: false, reason: (err as Error).message }
      }
    }
    if (!deps.resume) return { ok: false, reason: 'no live session of the target task on this host' }
    if (roomFor(home)) return { ok: false, reason: 'this host\'s journal for the Walnut server is full' }
    // The fire stays due: it is tried again, and the primary takes what is left (trigger-events.ts).
    const full = machineFull(home, sid)
    if (full) return { ok: false, reason: full }
    let resumed: DeliverResult
    try {
      resumed = await resumeWithTaskRouting(home, sid, text, messageId, taskId)
    } catch (err) {
      return { ok: false, reason: (err as Error).message }
    }
    if (!resumed.ok) return { ok: false, reason: resumed.reason }
    append(home, { kind: 'resume', sid, taskId, messageId })
    deps.log('info', 'offline host: resumed a stopped session for a trigger fire', { home, sid, taskId, messageId })
    return { ok: true, sid, resumed: true }
  }

  /**
   * A message the leader routes here while the primary is away
   * (`leader.deliver`, docs/plan/walnut-control-plane.md). A peer message from
   * a session on another host is delivered as task_send delivers it on one
   * host, and a reply request it opens is owned HERE, beside the session that
   * answers it: the answer and the "finished without replying" notice go back
   * through the leader. Text (a reply or a notice another host built) is
   * written as it is. Either way the delivery is journaled for the primary.
   *
   * Written once per message id: the companion sends a delivery again when its caller retries one
   * that got no answer (the same call id names the same message), and a host relays an answer again
   * under the same id after a lost one. (Its bridge never resends `leader.deliver` once the link
   * closed under it: not a repeatable command, daemon-drain-resend.ts resendsAfter.) The delivery record carries the op id `ld-<message id>`, so a second
   * delivery of it is answered from the journal (a retry while the first still writes waits for it,
   * in peerInFlight under that op id). A delivery with no message id of its own is written each time.
   */
  async function deliverFromLeader(home: string, d: LeaderDelivery): Promise<GatewayResult> {
    const given = typeof d.messageId === 'string' && /^qm-[A-Za-z0-9-]{1,64}$/.test(d.messageId) ? d.messageId : ''
    if (!given) return deliverLeaderOnce(home, d)
    const opId = `ld-${given}`
    const key = `${walnutOf(home)}\n${opId}`
    const running = peerInFlight.get(key)
    if (running) {
      const first = await running
      return first.ok ? ok({ ...first.result, duplicate: true }) : first
    }
    const saved = journal.byOpId(home, opId) as Record<string, unknown> | undefined
    // Its session was started for it and the write broke off: told the same again, never written again.
    if (saved?.unsure === true || brokenOff.has(given)) return startMayHaveRun(d.kind === 'text' ? 'answer' : 'message')
    if (saved) {
      deps.log('info', 'offline host: the leader delivered a message again, written once', { home, messageId: given, seq: saved.seq })
      const to = typeof saved.toSessionId === 'string' ? saved.toSessionId : ''
      const requestId = typeof saved.requestId === 'string' && saved.reply !== true ? saved.requestId : undefined
      return ok({
        delivered: true, delivery: 'queued', targetSessionId: to || null, messageId: given, duplicate: true,
        ...(d.kind === 'peer' ? { targetTitle: sessionOf(home, to)?.title ?? null, targetHost: slices.get(home)?.host ?? null } : {}),
        ...(typeof saved.toTaskId === 'string' ? { targetTaskId: saved.toTaskId } : {}), ...(requestId ? { requestId } : {}),
      })
    }
    const run = deliverLeaderOnce(home, d, opId)
    peerInFlight.set(key, run)
    try { return await run } finally { dropInFlight(peerInFlight, key, run) }
  }

  async function deliverLeaderOnce(home: string, d: LeaderDelivery, opId?: string): Promise<GatewayResult> {
    try {
      const slice = slices.get(home)
      if (!slice) return fail('not_found', 'this host holds no copy for that Walnut')
      if (d.kind === 'text') {
        if (typeof d.toSid !== 'string' || !sessionOf(home, d.toSid)) return fail('not_found', 'no session of that Walnut with that id on this host')
        if (typeof d.text !== 'string' || !d.text) return fail('bad_request', 'text must be a non-empty string')
        const { toSid, text } = d
        const fromSid = typeof d.fromSessionId === 'string' ? d.fromSessionId : ''
        const mid = messageId(d.messageId)
        const writeText = async (start: boolean): Promise<GatewayResult> => {
          const delivered = await writeOrStart(home, { sid: toSid, text, messageId: mid, online: false, start })
          const unsure = !delivered.ok && delivered.mayHaveRun === true
          if (!delivered.ok && !unsure) return !start && delivered.notWritten ? fail('not_running', delivered.reason) : notDelivered(delivered, 'answer', start)
          append(home, {
            kind: 'delivery', fromSessionId: fromSid, toSessionId: toSid,
            messageId: mid, ...(typeof d.requestId === 'string' ? { requestId: d.requestId } : {}), ...(d.reply === true ? { reply: true } : peerOfText(text)), ...(unsure ? { unsure: true as const } : {}),
          }, false, opId ? { opId } : {})
          if (unsure) return startMayHaveRun('answer')
          // An answer from another host reached its asker here: this host gives none of its own any more.
          if (d.reply === true && typeof d.requestId === 'string') openedRequests?.forget(home, [d.requestId])
          deps.log('info', 'offline host: leader delivered text', { home, to: toSid, requestId: d.requestId, messageId: mid, started: start })
          return ok({ delivered: true, targetSessionId: toSid, messageId: mid, ...(start ? { resumed: true } : {}) })
        }
        const mayStart = d.start === true && d.reply === true
        for (let busy = mayStart ? startUnderWay(home, toSid) : null; busy; busy = startUnderWay(home, toSid)) await busy
        if (!liveHere(home, toSid)) {
          if (!mayStart) return fail('not_running', `session ${toSid.slice(0, 8)} is not running on this host`)
          return await startForMessage(home, fromSid, { sid: toSid }, () => writeText(true))
        }
        return roomFor(home) ?? await writeText(false)
      }
      if (d.kind !== 'peer') return fail('bad_request', 'unknown delivery kind')
      const from = d.from
      if (!from || typeof from.sid !== 'string' || !from.sid || typeof from.host !== 'string' || !from.host) return fail('bad_request', 'from.sid and from.host are required')
      const text = typeof d.text === 'string' ? d.text.trim() : ''
      if (!text) return fail('bad_request', 'text must be a non-empty string')
      if (typeof d.to !== 'string' || !d.to.trim()) return fail('bad_request', '`to` is required')
      const fromTaskId = typeof from.taskId === 'string' ? from.taskId : undefined
      const { to, title } = d
      let target = resolveSendTarget(home, to)
      // Stopped here: started with the message when the leader lets it, as opTaskSend does for one of this
      // host's own; being started for another one right now, it gets it once that start ended.
      const mayStart = d.start === true
      for (let busy = mayStart && target.stopped ? startOf(home, target.stopped) : null; busy; busy = target.stopped ? startOf(home, target.stopped) : null) {
        await busy
        target = resolveSendTarget(home, to)
      }
      const stopped = mayStart ? target.stopped : undefined
      if (target.error && !stopped) return completeOr(home, resolveTask(home, to).task?.id, { force: d.force, reason: d.reason }, text, target.error)
      if (target.sid === from.sid) return fail('self_send', 'target resolves to the calling session itself')
      const admitted = admitCompleteTarget(home, target.taskId, { force: d.force, reason: d.reason }, text, 'send')
      if ('error' in admitted) return admitted.error
      const mid = messageId(d.messageId)
      const sendTo = async (targetSid: string, targetTitle: string | undefined, start: boolean): Promise<GatewayResult> => {
        let row: OfflineRequestRow | undefined
        if (opensRequest(home, { ...(d.expect_reply !== undefined ? { expect_reply: d.expect_reply } : {}) }, fromTaskId, target.taskId)) {
          const implicit = d.expect_reply === undefined
          row = {
            id: `rq-${deps.randomHex(6)}`,
            fromSessionId: from.sid,
            toSessionId: targetSid,
            ...(target.taskId ? { toTaskId: target.taskId } : {}),
            preview: kit.requestPreview(text),
            status: 'pending',
            createdAt: new Date(deps.now()).toISOString(),
            deadlineAt: deps.now() + replySecs(home, d.reply_timeout, implicit, target.taskId) * 1000,
            fromHost: from.host,
            ...(deps.turnActive(targetSid) ? { skipTurnEnds: 1 } : {}),
          }
          const offset = deps.streamOffset(targetSid)
          if (typeof offset === 'number') row.afterV = offset
        }
        const envelope = kit.buildPeerWrapper(escapeSenderWords(admitted.text), {
          title: typeof from.title === 'string' ? from.title : '', shortId: from.sid.slice(0, 8), sessionId: from.sid,
          taskId: fromTaskId, host: from.host, ...(row ? { requestId: row.id } : {}),
        }, { title: typeof title === 'string' ? title : undefined })
        // A leader's delivery from another host: the leader's own send route handed the thread on already.
        const delivered = await deliverPeer(home, { fromSessionId: from.sid, toSessionId: targetSid, toTaskId: target.taskId, envelope, messageId: mid, row, online: false, handOff: undefined, start, ...(opId ? { opId } : {}) })
        if (!delivered.ok) return notDelivered(delivered, 'message', start)
        deps.log('info', 'offline host: leader delivered a peer message', { home, from: from.sid, fromHost: from.host, to: targetSid, requestId: row?.id, messageId: mid, started: start })
        return ok({
          delivery: 'queued', targetSessionId: targetSid, targetTitle: targetTitle ?? null,
          ...(target.taskId ? { targetTaskId: target.taskId } : {}),
          ...(row ? { requestId: row.id } : {}), messageId: mid, targetHost: slice.host, ...(start ? { resumed: true } : {}),
        })
      }
      if (stopped) return await startForMessage(home, from.sid, stopped, (t) => sendTo(t.sid, t.title ?? target.title, true))
      return admitWrite(from.sid) ?? roomFor(home) ?? await sendTo(target.sid!, target.title, false)
    } catch (err) {
      deps.log('error', 'offline host: leader delivery failed', { home, error: (err as Error).message })
      return fail('internal', `offline host error: ${(err as Error).message}`)
    }
  }

  /**
   * A person's message to a session of this Walnut here, from the server this
   * daemon started while no server leads (follower.send). Written as the person
   * typed it, and journaled for the server that takes this host back: it reopens
   * a completed task as a person's message does.
   */
  /**
   * At most MAX_KEPT_WORDS pending delivery and resume records of `home` keep a person's words, the
   * NEWEST (his latest messages, the ones most likely still open): past it the oldest lose their words
   * and thread (the record stays and drains as before, its words never filed), never a record a drain
   * holds (offline-journal-core.ts evictOldestWords). One log row with ids per record.
   */
  function keptWordsBound(home: string): void {
    for (const gone of journal.evictOldestWords(home, { kinds: ['delivery', 'resume'], field: 'words', fields: ['words', 'threadId'], keep: MAX_KEPT_WORDS })) {
      const r = gone as { seq: number; toSessionId?: unknown; sid?: unknown; messageId?: unknown }
      deps.log('warn', 'offline host: the oldest message kept for the server\'s Threads loses its words (the bound is reached); they are never filed', { home, seq: r.seq, sid: r.toSessionId ?? r.sid, messageId: r.messageId, bound: MAX_KEPT_WORDS })
    }
  }

  /** A person's message being delivered now, by home, session and message id (a retry waits for it). */
  const humanInFlight = new Map<string, Promise<GatewayResult>>()
  async function deliverHuman(home: string, sid: string, text: unknown, given: unknown, sender: { threadId?: unknown; person?: unknown; threadRe?: unknown; threadReAt?: unknown; threadReplies?: unknown; threadReply?: unknown; threadAsk?: unknown; threadPick?: unknown; threadDrewTo?: unknown; handOff?: unknown; handOffFrom?: unknown; opId?: unknown } = {}): Promise<GatewayResult> {
    try {
      if (!slices.get(home)) return fail('not_found', 'this host holds no copy for that Walnut')
      if (!sessionOf(home, sid)) return fail('not_found', 'no session of that Walnut with that id on this host')
      // Composed and escaped by its sender (the companion away, replica/away-writes.ts; the
      // host server alone, host-server/alone-api.ts): its Walnut blocks are Walnut's.
      const body = typeof text === 'string' ? text.trim() : ''
      if (!body) return fail('bad_request', 'text must be a non-empty string')
      // The person's words and his Follow up's thread ride the record: the server files them in its
      // Threads. Only a send its server judged his (`person`); an agent's is delivered and kept as before.
      // Bounded: at most MAX_KEPT_WORDS pending records keep words, the newest (keptWordsBound).
      const thread = sender.threadId
      const keep = sender.person === true
      // With the thread, the box of its card it was typed in (threads_box_input), so the server files it reading nothing more.
      // With none, the box of a thing a close left him (org/box-ref.ts holdWire), which the server ends when it files the words.
      const from = typeof thread === 'string' && /^th-[a-f0-9]{6,32}$/.test(thread) ? { threadId: thread, ...followUpWire(sender) }
        : typeof sender.threadAsk === 'string' ? followUpWire({ threadAsk: sender.threadAsk, threadPick: sender.threadPick }) : {}
      const heard = keep ? { person: true as const, words: body, ...from } : {}
      // The session is told the card with the words; the record keeps the words as he sent them (org/card-note.ts).
      const told = deps.cardNote?.(body, sender) ?? body
      // A session's task start that continued a session here (replica/away-starts.ts): the work it hands
      // on rides the record, named by the session that started it, a session of this Walnut here, so the
      // server hands its thread on when it drains it, as its start route does (handOffOfHostDelivery).
      const by = typeof sender.handOffFrom === 'string' && sender.handOffFrom !== sid && sessionOf(home, sender.handOffFrom) ? sender.handOffFrom : ''
      const asked = by ? rules.handOffOf(sender.handOff, (sender.handOff as { asks?: unknown } | undefined)?.asks === true) : undefined
      const handOff: PeerHandOff | undefined = asked ? { ...asked, by } : undefined
      // An ACP session is never resumed here as a CLI: its worker takes it (engine-direct.ts), or the server does.
      if (sessionOf(home, sid)?.acp && !engineHere(home, sid)) return fail('not_running', 'this session runs on an ACP engine; the Walnut server delivers it when it is back')
      const mid = messageId(given)
      // A plugin job's call (replica/away-sends.ts jobSend): its op id rides the record, so the leader, asked the same
      // call again once it is back, finds it in its ledger and writes nothing a second time.
      const under = typeof sender.opId === 'string' && OP_ID_RE.test(sender.opId) ? { opId: sender.opId } : {}
      // A replica asking again after a lost answer (the same message id, write-port.ts):
      // the first delivery answers, the session never gets the words twice. A retry can
      // arrive while the first is still delivering or starting the session (the replica's 5 s
      // timeout): it waits for that one instead of queueing its own.
      const key = typeof given === 'string' ? `${walnutOf(home)}\n${sid}\n${mid}` : ''
      let seen: Promise<GatewayResult> | undefined
      for (let running = key ? humanInFlight.get(key) : undefined; running && running !== seen; running = humanInFlight.get(key)) {
        seen = running
        const first = await running
        if (first.ok) {
          deps.log('info', 'offline host: a person\'s message asked again while it was delivering, delivered once', { home, to: sid, messageId: mid })
          return ok({ ...first.result, duplicate: true })
        }
      }
      // Written into the session, or the message it was started with.
      if (key && recordsOf(home).some((r) => (r.kind === 'delivery' && r.messageId === mid && r.toSessionId === sid) || (r.kind === 'resume' && r.messageId === mid && r.sid === sid))) {
        deps.log('info', 'offline host: a person\'s message asked again, delivered once', { home, to: sid, messageId: mid })
        return ok({ delivered: true, targetSessionId: sid, messageId: mid, duplicate: true })
      }
      const run = (async (): Promise<GatewayResult> => {
        // The leader had the call before it went away: what it wrote is its own to record.
        const wrote = key ? await leaderWrote(sid, mid) : null
        if (wrote) deps.log('info', 'offline host: a message the leader had is not written again', { home, to: sid, messageId: mid, wrote })
        if (wrote === 'there') return ok({ delivered: true, targetSessionId: sid, messageId: mid, duplicate: true })
        if (wrote === 'unknown') return leaderMayHaveSent()
        // In its session with no record of it here (a daemon killed between the two): recorded, not written again.
        if (key && deps.reached && await deps.reached(sid, mid).catch(() => false)) {
          deps.log('info', 'offline host: a message already in its session is not written again', { home, to: sid, messageId: mid })
          append(home, { kind: 'delivery', fromSessionId: '', toSessionId: sid, messageId: mid, ...heard, ...(handOff ? { handOff } : {}) }, false, under)
          if (keep) keptWordsBound(home)
          return ok({ delivered: true, targetSessionId: sid, messageId: mid, duplicate: true })
        }
        // Being started for another message right now (startForMessage, a fire): his waits for that one
        // start, no longer, and goes into the session that came up. It failed: started again below, by
        // the usual limits.
        const starting = liveHere(home, sid) ? null : startUnderWay(home, sid)
        if (starting) await starting
        if (!liveHere(home, sid)) {
          // A stopped session of this host (WP12): the person's message starts it again with
          // the command it last ran (resumeForTrigger's path and limits), journaled `resume`.
          if (!deps.resume) return fail('not_running', 'this session is not running; the Walnut server resumes it when it is back')
          const full = roomFor(home)
          if (full) return full
          const taskId = sessionOf(home, sid)?.taskId ?? ''
          const resumed = await resumeWithTaskRouting(home, sid, told, mid, taskId, true)
          if (!resumed.ok) return fail('not_running', `this session is stopped and could not be started again here: ${resumed.reason}`)
          append(home, { kind: 'resume', sid, ...(taskId ? { taskId } : {}), messageId: mid, ...heard, ...(handOff ? { handOff } : {}) }, false, under)
          if (keep) keptWordsBound(home)
          deps.log('info', 'offline host: a person\'s message resumed a stopped session while no server leads', { home, sid, taskId, messageId: mid })
          return ok({ delivered: true, resumed: true, targetSessionId: sid, messageId: mid })
        }
        const denied = roomFor(home)
        if (denied) return denied
        const delivered = await deliverWithTaskRouting(home, sid, told, mid, { person: true })
        if (!delivered.ok) return fail(delivered.notWritten ? 'not_running' : 'internal', `delivery failed: ${delivered.reason}`)
        append(home, { kind: 'delivery', fromSessionId: '', toSessionId: sid, messageId: mid, ...heard, ...(handOff ? { handOff } : {}) }, false, under)
        if (keep) keptWordsBound(home)
        deps.log('info', 'offline host: a person wrote to a session while no server leads', { home, to: sid, messageId: mid })
        return ok({ delivered: true, targetSessionId: sid, messageId: mid })
      })()
      if (!key) return await run
      const tracked = run.catch((err: Error) => fail('internal', `offline host error: ${err.message}`))
      humanInFlight.set(key, tracked)
      try { return await run } finally { dropInFlight(humanInFlight, key, tracked) }
    } catch (err) {
      deps.log('error', 'offline host: a person\'s message failed', { home, sid, error: (err as Error).message })
      return fail('internal', `offline host error: ${(err as Error).message}`)
    }
  }

  async function sweep(): Promise<number> {
    let n = 0
    const now = deps.now()
    for (const home of journal.homes()) {
      const j = journalOf(home)
      for (const row of Object.values(j.rows)) {
        if (row.status !== 'pending' || row.deadlineAt > now || isHandingOver(row.id)) continue
        if (row.online && deps.serverAnswers?.(home)) continue
        await notify(home, row, 'timeout'); n++
      }
    }
    return n
  }

  load()

  /** Who a caller is, as the copy names it, for a call the leader answers. */
  function callerOf(home: string, sid: string): { taskId?: string; title: string; host: string } {
    const me = callerIdentity(home, sid)
    return { ...(me.taskId ? { taskId: me.taskId } : {}), title: me.title, host: slices.get(home)?.host ?? '' }
  }

  /**
   * The thread ops held here for `home`, sent with a thread read the companion answers for its own
   * machine (core/leader/backup-gateway.ts BOX_THREAD_READS): it keeps the copy those reads are made
   * from, and this process alone what was written since, so a session there reads back what it wrote.
   * With the ones the leader took last (`ackLeaderAt`, the leader's clock at its ack): a leader gone
   * again before its next round of the copy would leave them in neither place. The companion drops
   * those its copy has. From the companion's machine only: what another host's sessions wrote never
   * goes to the companion. `threadWrites` is always there on such a read, empty when nothing is held;
   * past the size cap the oldest stay out, and `threadWritesCut` says how many.
   */
  function threadWritesFor(home: string, payload: Record<string, unknown>): { threadWrites?: Array<Record<string, unknown>>; threadWritesCut?: number } {
    if ((payload.name !== 'thread_list' && payload.name !== 'thread_get') || !onCompanionMachine(home)) return {}
    const rows = [...(threadsTaken.get(home) ?? []), ...recordsOf(home).filter(isHeldThreadOp).map(threadWriteRow)].sort((a, b) => Number(a.seq) - Number(b.seq))
    const sent: Array<Record<string, unknown>> = []
    let left = THREAD_WRITES_BYTES
    for (let i = rows.length - 1; i >= 0; i--) {
      left -= Buffer.byteLength(JSON.stringify(rows[i]))
      if (left < 0) break
      sent.unshift(rows[i]!)
    }
    return { threadWrites: sent, ...(rows.length > sent.length ? { threadWritesCut: rows.length - sent.length } : {}) }
  }
  /** The primary's slice names this machine the companion's own. */
  const onCompanionMachine = (home: string): boolean => slices.get(home)?.host === '__cloudbox__'
  const isHeldThreadOp = (r: OfflineJournalRecord): boolean => r.kind === 'op' && r.held === true && String(r.op).indexOf('thread_') === 0
  function threadWriteRow(r: OfflineJournalRecord): Record<string, unknown> {
    const { opId, seq, at, op, args, forTask, newThread, callerSid } = r as unknown as Record<string, unknown>
    return { opId, seq, at, op, args, forTask, newThread, callerSid }
  }
  /** Thread ops the leader took, by home, the newest THREADS_TAKEN_MAX (threadWritesFor). */
  function threadsAcked(home: string, acked: readonly OfflineJournalRecord[], leaderAt: number): void {
    if (!onCompanionMachine(home)) return
    const taken = acked.filter(isHeldThreadOp).map((r) => ({ ...threadWriteRow(r), ackLeaderAt: leaderAt }))
    if (taken.length) threadsTaken.set(home, [...(threadsTaken.get(home) ?? []), ...taken].slice(-THREADS_TAKEN_MAX))
  }

  /**
   * A read this host can answer for `home` from what it keeps, so a server that
   * does not answer can be skipped for it: a slice read, or a copy read of a kind
   * kept here (a note read on a host that keeps no notes still needs the server).
   */
  function answersRead(name: unknown, home: string): boolean {
    if (typeof name !== 'string') return false
    if (READ_OPS.indexOf(name) !== -1) return true
    return !!deps.replica && deps.replica.keeps(home, name)
  }

  /** Whether the call says it is a test run's. */
  function ofTestRun(payload: Record<string, unknown>): boolean {
    return deps.testRunLabel ? deps.testRunLabel(payload.testRun) !== undefined : payload.testRun !== undefined
  }

  /**
   * A test run's write (core/test-run.ts): nothing on this host takes it, neither this daemon's journal nor
   * this host's own Walnut server's, for a record has no label and the Mac would replay an ordinary write.
   * It goes to a leader (the Mac, or the companion while it leads), or is refused.
   */
  function testRunWrite(payload: Record<string, unknown>, home: string): boolean {
    return ofTestRun(payload) && !answersRead(payload.name, home)
  }

  /**
   * Any record the leading Mac can take that it has not taken yet, made while it was away
   * or not (a record parked for a newer Mac is not one: an old Mac would drain forever).
   */
  function hasRecords(home: string | undefined): boolean {
    return !!home && journal.drainableCount(home, drainsOf(home)) > 0
  }

  /**
   * The slice of `home` as the leader pushed it, for a host's Walnut service that keeps no copy
   * (`follower.slice`, 'copyless-service-v1'; replica/slice-source.ts): its rows as they came,
   * never folded with the journal (the service folds `follower.pending` over them, as over a
   * copy). Lane and environment sessions stay out, as in `sessionsOf`. Null: no slice yet.
   */
  function sliceRowsOf(home: string): { host: string; asOf: number; tasks: OfflineSliceTask[]; sessions: OfflineSliceSession[]; requests: OfflineSliceRequest[]; boards: OfflineSliceBoard[]; boardOf: Record<string, string> } | null {
    const slice = slices.get(home)
    if (!slice) return null
    return {
      host: slice.host, asOf: slice.asOf, tasks: slice.tasks, sessions: slice.sessions.filter((s) => !s.aside),
      requests: slice.requests, boards: slice.boards ?? [], boardOf: slice.boardOf ?? {},
    }
  }

  /** The replica's overlay (`follower.pending`): pending records past `sinceSeq` and their blobs, a create's own key left out (handleFollower). */
  function pendingFor(home: string, sinceSeq: unknown) {
    const out = journal.pending(home, typeof sinceSeq === 'number' && sinceSeq > 0 ? sinceSeq : 0)
    out.records = out.records.map((r) => {
      if (r.kind !== 'task-create' || (r as { createKey?: unknown }).createKey === undefined) return r
      const { createKey: _key, ...shown } = r as typeof r & { createKey?: unknown }
      return shown as typeof r
    })
    const offset = leaderOffsets.get(home), ackAt = leaderAckAt.get(home)
    // What its sessions opened at the leader and no list has named yet: the follower looks a request up
    // here after its own copy (away-replies.ts requestLookup). An older one reads the records alone.
    const opened = openedRequests?.list(home) ?? []
    return { ...out, ...(offset === undefined ? {} : { leaderOffsetMs: offset }), ...(ackAt === undefined ? {} : { leaderAckAt: ackAt }), ...(opened.length ? { opened } : {}) }
  }

  /** The journal line of `follower.status` (the away line and observability). */
  function journalStats(home: string) {
    return journal.stats(home, drainsOf(home))
  }

  // ── notes written while away (WP11, docs/plan/walnut-replica-servers-impl.md section 6) ──
  // One writer per home on this host: a phone save (through the replica's follower.op)
  // and a session's note_write / note_edit (through the gateway) both land here, are
  // checked against what the overlay shows (the pending save, else the copy), and are
  // journaled as `note` records that coalesce by append. The copy keeps its base until
  // the Mac took the record and a later copy round stored the note (held keys).

  const NOTE_MAX_BYTES = 1024 * 1024
  /** What the held thread ops of one read's frame may weigh (threadWritesFor). */
  const THREAD_WRITES_BYTES = 1024 * 1024
  const THREADS_TAKEN_MAX = 200
  const threadsTaken = new Map<string, Array<Record<string, unknown>>>()
  const NOTE_AWAIT_MS = 10 * 60_000
  /** home -> note key -> the leader's clock at the ack that took its last record (awaiting a copy). */
  const noteAwait = new Map<string, Map<string, number>>()
  /** home -> the read overlay of its pending note records, keyed by the records it was built from. */
  const noteViews = new Map<string, { sig: string; view: Map<string, { body: string; h: string; n: number; m?: Record<string, unknown> } | null> }>()

  // The key as the caller named it. When the primary keeps one tree by project, an older path
  // queued here still lands right: the primary's resolver follows the move (note-path-moves.ts).
  function noteKeyOf(raw: unknown): string | null {
    let s = typeof raw === 'string' ? raw.trim().split('\\').join('/').replace(/^\.\/+/, '').replace(/^\/+/, '') : ''
    if (!s || /[\u0000-\u001f\u007f]/.test(s)) return null
    if (!/\.md$/i.test(s)) s += '.md'
    if (s.split('/').some((seg) => seg === '..' || seg === '' || seg.startsWith('.'))) return null
    return s.length > 1024 ? null : s
  }

  /** The pending note records of a home, the latest per key (seq order). */
  function pendingNotes(home: string): Map<string, OfflineRecordV2 & Record<string, unknown>> {
    const out = new Map<string, OfflineRecordV2 & Record<string, unknown>>()
    for (const r of recordsOf(home)) {
      const rec = r as unknown as OfflineRecordV2 & Record<string, unknown>
      if (rec.kind === 'note' && typeof rec.path === 'string' && !rec.dropped) out.set(rec.path, rec)
    }
    return out
  }

  function frontmatterId(body: string): string | undefined {
    const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)
    const line = m ? /(?:^|\n)id:[ \t]*([^\r\n]*)/.exec(m[1]) : null
    const v = line ? line[1].trim().replace(/^["']|["']$/g, '') : ''
    return v || undefined
  }

  function noteTitle(key: string, body: string): string {
    const m = /^#\s+(.+)$/m.exec(body)
    return m ? m[1].trim() : path.posix.basename(key).replace(/\.md$/i, '')
  }

  /** What every copy read shows for this home's pending note writes (host-replica-core rowsOf). */
  function noteOverlay(home: string): Map<string, { body: string; h: string; n: number; m?: Record<string, unknown> } | null> | null {
    if (!deps.replica) return null
    const recs = pendingNotes(home)
    if (recs.size === 0) { noteViews.delete(home); return null }
    const sig = [...recs.values()].map((r) => `${r.seq}:${r.rev ?? 1}`).join(',')
    const memo = noteViews.get(home)
    if (memo && memo.sig === sig) return memo.view
    const view = new Map<string, { body: string; h: string; n: number; m?: Record<string, unknown> } | null>()
    for (const [key, r] of recs) {
      if (r.mode === 'delete') { view.set(key, null); continue }
      const buf = journal.blobBody(r.oursBlob)
      if (!buf) continue // a body a sweep took: the copy answers until the record is acked
      const body = buf.toString('utf8')
      const id = frontmatterId(body) ?? (typeof r.noteId === 'string' ? r.noteId : undefined)
      view.set(key, { body, h: deps.replica.hashOf(body), n: buf.length, m: { title: noteTitle(key, body), updatedAt: new Date(typeof r.at === 'number' ? r.at : deps.now()).toISOString(), ...(id ? { id } : {}) } })
    }
    noteViews.set(home, { sig, view })
    return view
  }

  /** Keys a copy manifest of `asOf` (the leader's clock) must not replace or remove. */
  function notesHeld(home: string, asOf: number): Set<string> {
    const out = new Set<string>(pendingNotes(home).keys())
    const waits = noteAwait.get(home)
    if (waits) {
      for (const [key, ackAt] of [...waits]) {
        // Let go once a manifest from after the ack stored it, or after 10 minutes.
        if (asOf > ackAt || deps.now() + (leaderOffsets.get(home) ?? 0) - ackAt > NOTE_AWAIT_MS) waits.delete(key)
        else out.add(key)
      }
      if (waits.size === 0) noteAwait.delete(home)
    }
    return out
  }

  /** Acked note records: their keys wait for a copy round from after the ack. */
  function notesAcked(home: string, acked: Array<Record<string, unknown>>, leaderAt: number): void {
    const keys = acked.filter((r) => r.kind === 'note' && typeof r.path === 'string').map((r) => String(r.path))
    if (!keys.length) return
    let waits = noteAwait.get(home)
    if (!waits) { waits = new Map(); noteAwait.set(home, waits) }
    for (const k of keys) waits.set(k, leaderAt)
    noteViews.delete(home)
    deps.log('info', 'offline host: note records acked, their copies wait for a later round', { home, notes: keys.length })
  }

  // A replica with no journal view (a partial one) keeps today's copy: nothing is held.
  if (deps.replica && typeof deps.replica.setJournalView === 'function') deps.replica.setJournalView({ overlay: noteOverlay, held: notesHeld })

  /**
   * One note save while away, checked against what the overlay shows (the pending save,
   * else the copy) and journaled as a `note` record. `expectedHash` (the notes
   * contentHash, 12 hex) is the lock: a mismatch answers 409 `conflict` with
   * `{serverHash, serverContent}`, as the v1 route does, so the editor merges.
   */
  function notesNotKept(): GatewayResult {
    return fail('needs_leader', 'your notes are kept only on your Mac, so this needs your Mac', { detail: { why: 'not_kept_here' } })
  }

  function notePut(home: string, req: {
    path: unknown; content?: unknown; expectedHash?: unknown; mode?: 'put' | 'delete'; createOnly?: boolean
    actor: import('./offline-journal-core.js').JournalActor; opId?: string; budgetKey: string
  }): GatewayResult {
    const replica = deps.replica
    if (replica && typeof replica.isOff === 'function' && replica.isOff(home, 'notes')) return notesNotKept()
    if (!replica || !replica.has(home, 'notes')) return fail('needs_leader', 'this host keeps no copy of the notes; that needs your Mac', { detail: { why: 'kind_not_copied' } })
    if (!drainsKind(home, 'note')) return fail('needs_leader', 'your Mac runs an older Walnut that cannot take a note change later; it needs your Mac', { detail: { why: 'mac_too_old' } })
    const key = noteKeyOf(req.path)
    if (!key) return fail('bad_request', 'a note save needs a vault-relative path')
    // The copy's own rule (a folder or one note left out, a note too large; any case, as the
    // Mac's APFS vault): host-replica-core.ts keepsNote, the twin of core/replication/keep-rule.ts.
    const lower = key.toLowerCase()
    const keep = replica.notesKeep(home)
    const notKept = typeof replica.keepsNote === 'function'
      ? !replica.keepsNote(home, key)
      : keep.keepExclude.some((f) => { const lf = f.toLowerCase(); return lower === lf || lower.startsWith(`${lf}/`) }) || keep.tooBig.some((t) => t.toLowerCase() === lower)
    if (notKept) {
      return fail('needs_leader', 'this note is kept only on your Mac, so it can only be changed there', { detail: { why: 'not_kept_here' } })
    }
    const view = noteOverlay(home)
    const shown = view && view.has(key) ? view.get(key) : undefined
    const current = shown === undefined ? replica.copyBody(home, key) : shown === null ? null : shown.body
    const currentHash = current === null ? null : replica.hashOf(current)
    // A locked or hidden note is changed only on the Mac, by its owner (docs/reference/locked-notes.md).
    const kind = noteProtection(current)
    if (kind) return fail('needs_leader', `this note is ${kind}, so it is changed only in Walnut on your Mac`, { detail: { why: `note_${kind}` } })
    const nextKind = req.mode !== 'delete' && typeof req.content === 'string' ? noteProtection(req.content) : null
    if (nextKind) {
      return fail('needs_leader', nextKind === 'locked' ? 'this text is a locked note\'s file: only Walnut\'s Lock on your Mac writes one' : 'this text hides the note: a note is hidden only in Walnut on your Mac', { detail: { why: `${nextKind}_note_text` } })
    }
    const expected = typeof req.expectedHash === 'string' && req.expectedHash ? req.expectedHash : null
    const content = req.mode === 'delete' ? null : req.content
    if (req.mode === 'delete') {
      if (current === null) return fail('not_found', 'Note not found')
    } else {
      if (typeof content !== 'string') return fail('bad_request', 'content (string) is required')
      if (Buffer.byteLength(content) > NOTE_MAX_BYTES) return fail('needs_leader', 'notes over 1 MB can only be changed on your Mac', { detail: { why: 'note_too_large' } })
      if (req.createOnly && current !== null) return fail('conflict', 'Note already exists', { detail: { serverHash: currentHash, serverContent: current } })
    }
    if (expected && current !== null && currentHash !== expected) {
      return fail('conflict', 'Note was modified since it was read', { detail: { serverHash: currentHash, serverContent: current } })
    }
    const mode = req.mode === 'delete' ? 'delete' as const : current === null ? 'create' as const : 'put' as const
    // The id the Mac's copy shows, never one from a pending save (a body the writer chose):
    // an `id:` line typed into a save must not send it to another note on the drain.
    const copied = replica.copyBody(home, key)
    const noteId = (copied !== null ? frontmatterId(copied) : undefined) ?? (() => {
      const row = replica.noteRow(home, key)
      return row && row.m && typeof row.m.id === 'string' ? row.m.id : undefined
    })()
    const oursHash = typeof content === 'string' ? replica.hashOf(content) : null
    const saved = journal.appendNote(home, {
      path: key, ...(noteId ? { noteId } : {}), mode, baseHash: currentHash,
      base: current === null ? null : Buffer.from(current, 'utf8'), ours: typeof content === 'string' ? Buffer.from(content, 'utf8') : null, oursHash,
    }, {
      actor: req.actor, ...(req.opId ? { opId: req.opId } : {}),
      admit: (() => admitWrite(req.budgetKey)) as unknown as () => { ok: false; error: { code: string; message: string; retryAfterMs?: number } } | null,
    })
    const no = refusal(saved)
    if (no || !saved.ok) return no ?? fail('internal', 'not saved')
    noteViews.delete(home)
    if (!saved.duplicate) { try { deps.onJournal?.(home) } catch { /* a notify failure never loses the record */ } }
    deps.log('info', 'offline host: note write queued', {
      home, path: key, mode, opId: saved.opId, seq: saved.seq, rev: saved.rev, actor: req.budgetKey,
      ...(saved.coalesced ? { coalesced: true } : {}), ...(saved.duplicate ? { duplicate: true } : {}), ...(saved.dropped ? { dropped: true } : {}),
    })
    return ok({
      queued: true, offline: true, kind: 'note', path: key.replace(/\.md$/i, ''), mode, seq: saved.seq, opId: saved.opId, rev: saved.rev,
      // `noteId`, never `id`: the daemon's reply spreads this over its own `{ id }` (the request id).
      ...(oursHash ? { contentHash: oursHash } : {}), ...(noteId ? { noteId } : {}), updatedAt: new Date(deps.now()).toISOString(),
      ...(saved.coalesced ? { coalesced: true } : {}), ...(saved.duplicate ? { duplicate: true } : {}),
      outcome: `Saved on this host; the Walnut server applies it when it is back. ${offlineNote(home)}`,
    })
  }

  /** The gateway's note_write while away (a session on this host): as the op online, create-only without expectedHash. */
  function opNoteWrite(home: string, callerSid: string, args: Record<string, unknown>): GatewayResult {
    const r = notePut(home, { path: args.path, content: args.content, expectedHash: args.expectedHash, createOnly: args.expectedHash === undefined, actor: { kind: 'session', sid: callerSid }, budgetKey: callerSid })
    if (!r.ok && r.error.code === 'conflict' && args.expectedHash === undefined) {
      return fail('conflict', `note exists; pass expectedHash from note_read to update ${String(args.path)} (note_read, then note_write), or use note_edit for a partial change`, { detail: r.error.detail })
    }
    return r
  }

  /** The gateway's note_edit while away: the replacement made on what this host shows, locked by its hash. */
  function opNoteEdit(home: string, callerSid: string, args: Record<string, unknown>): GatewayResult {
    const read = deps.replica!.answer(home, 'note_read', { ...(args.path !== undefined ? { path: args.path } : {}), ...(args.id !== undefined ? { id: args.id } : {}) }, '')
    if (!read) return needsServer('"note_edit"')
    if (!read.ok) return read
    const note = read.result as { path: string; content: string; contentHash: string }
    const oldStr = typeof args.old_str === 'string' ? args.old_str : ''
    const newStr = typeof args.new_str === 'string' ? args.new_str : ''
    if (!oldStr) return fail('bad_request', 'old_str is required')
    if (typeof args.expectedHash === 'string' && args.expectedHash && args.expectedHash !== note.contentHash) {
      return fail('conflict', `conflict: ${note.path} changed since you read it (expectedHash ${args.expectedHash}, current ${note.contentHash}); note_read it again and redo the edit on the current text`)
    }
    const occurrences = note.content.split(oldStr).length - 1
    if (occurrences === 0) return fail('bad_request', `old_str not found in ${note.path}; it must match the note byte-for-byte (whitespace and line breaks included)`)
    if (occurrences > 1 && args.replace_all !== true) return fail('bad_request', `old_str appears ${occurrences} times in ${note.path}; include more surrounding text or pass replace_all: true`)
    const next = args.replace_all === true ? note.content.split(oldStr).join(newStr) : note.content.replace(oldStr, () => newStr)
    const r = notePut(home, { path: note.path, content: next, expectedHash: note.contentHash, actor: { kind: 'session', sid: callerSid }, budgetKey: callerSid })
    if (!r.ok) return r
    return ok({ ...r.result, replacements: args.replace_all === true ? occurrences : 1 })
  }

  /** follower.op note_put / note_delete: a phone save through the replica (WP11). */
  function followerNote(home: string, name: string, args: Record<string, unknown>, actor: import('./offline-journal-core.js').JournalActor, opId: string): GatewayResult {
    const budgetKey = budgetOfActor(actor)
    if (actor.kind === 'device' && !drainsKind(home, 'device-actor')) {
      return fail('needs_leader', 'your Mac runs an older Walnut that cannot take this change later; it needs your Mac', { detail: { why: 'mac_too_old' } })
    }
    return notePut(home, {
      path: args.path, content: args.content, expectedHash: args.expectedHash, ...(name === 'note_delete' ? { mode: 'delete' as const } : {}),
      createOnly: args.createOnly === true, actor, opId, budgetKey,
    })
  }

  return {
    /** The slices on disk again (the boot migration copied some here). */
    reloadSlices: load,
    /** The copies whose file write waits for its gap (persistSlice), written now. */
    flushSlices,
    /** Resolves once no slice write is out (tests). */
    slicesWritten,
    /** This host's name in the slice the leader gave for `home` (the Mac's name for it), or null. */
    hostOf: (home: string): string | null => slices.get(home)?.host ?? null,
    configure, sessionLeft, foldHome, holdsSlice, heldSlice, hasHome, ownerOf, runtimeOwnerOf, pendingHandover, hasRecords, drain, ack, noteSettings, noteStop, takesSessionActs, noteSessionAct, sessionActs, handle, handleLocal, handleFollower, holdWrite, holdOwnClose, withHeldClose, holdsOwnCloses,
    /** A same-host send handleLocal may take (its message id set on the payload): the gateway hands it to a follower that answers it. */
    localCandidate: (home: string, rawCallerSid: string, capability: string, payload: Record<string, unknown>): boolean => localCall(home, rawCallerSid, capability, payload) !== null,
    /** A follower's peer message (`follower.peer`): the write into the live CLI and its records. */
    handleFollowerPeer,
    /** The stop that stands over each of the home's sessions (session-stop-facts.ts). */
    sessionStops: (home: string) => deps.sessionStopsOf?.(recordsOf(home)) ?? new Map(),
    /** What a leader's answer to a relayed call says of requests, and an answer relayed to it (opened-requests-core.ts). */
    noteLeaderAnswer, noteAnswerRelayed,
    /** A same-host send handed to this host's Walnut server while the server answers: written once, by it or by the relay. */
    openOnline, endOnline,
    /** handleFollower, waiting out another process's journal lock (whenUnlocked): the twins' follower.op. */
    handleFollowerWaiting: (home: string, req: Parameters<typeof handleFollower>[1]) => whenUnlocked(home, String(req.op ?? ''), () => handleFollower(home, req)),
    /** noteSession, waiting out another process's journal lock (whenUnlocked): the twins' host ask. */
    noteSessionWaiting: (home: string, rec: Parameters<typeof noteSession>[1], opId?: string, by?: unknown) => whenUnlocked(home, 'session', () => noteSession(home, rec, opId, by)),
    /** noteRoutineTask, waiting out another process's journal lock: a routine run's task (clock-host-start-v1). */
    noteRoutineTaskWaiting: (home: string, rec: Parameters<typeof noteRoutineTask>[1], opId: string, jobId: string) => whenUnlocked(home, 'task-create', () => noteRoutineTask(home, rec, opId, jobId)),
    noteRoutineTask, checkRoutineRun, knowsSession,
    pendingFor, journalStats, onResult, sweep, deliverTrigger, deliverTriggerTo, liveSessionsOf, heldSends, heldSendWent, heldSendOffered, targetOfCall, deliverFromLeader, deliverHuman, callerOf, threadWritesFor, heldFieldRefusal, withHeldHere, queuesTaskWrite, statusWhileLed, taskWritesForOwnServer, ownServerTook, noteTakenByOwnServer, answersRead, testRunWrite, sessionsOf, sliceRowsOf, noteSession, checkSession, checkTaskStart, engineOf, noteEngineStarted, taskStarted, sessionsOfTask, startedRuns, onCompanionMachine, triggerHolds, triggerHoldsByHome, applyTriggerHolds, homes: () => [...slices.keys()], freshHomes, journal, QUEUEABLE, RETIRED_TASK_INPUTS, CLOSE_NEEDS_SERVER, whileTakenOver, pendingStopOf, runsForLeader, /** The follower's read of this Walnut's triggers here (follower.triggers, follower-triggers-v1). */
    followerTriggers,
    /** The follower's trigger_test (follower.trigger.test): the check run once here, as this host's own trigger_test runs it. */
    followerTriggerTest: (home: string, req: { actor?: unknown; args?: unknown }): Promise<GatewayResult> => {
      const actor = actorOf(req.actor, home)
      if (actor === 'older' || !actor) return Promise.resolve(fail('bad_request', 'follower.trigger.test needs a session or a plugin job'))
      if (!deps.triggers) return Promise.resolve(fail('needs_leader', 'this host runs no trigger checks', { detail: { why: 'routine_writes_need_mac' } }))
      const args = (req.args && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args : {}) as Record<string, unknown>
      return opTriggerTest(home, budgetOfActor(actor), args)
    },
  }
}

/**
 * The offline host with its journal store. The twins pass the store they built (it also
 * migrates v1 journals and serves offline.blob); any other caller gets one in `deps.dir`.
 */
export function createOfflineHost(deps: OfflineHostDeps) {
  return createOfflineHostCore({
    ...deps,
    labels: deps.labels ?? createTriggerLabel(),
    memoryRoom: deps.memoryRoom ?? createAgentMemoryRoom(),
    watches: deps.watches ?? createTriggerWatches(),
    triggerTarget: deps.triggerTarget ?? pickHostTriggerTarget,
    hostActs: deps.hostActs ?? { of: hostActsOf, words: hostActsWords },
    sessionStopsOf: deps.sessionStopsOf ?? sessionStopsOf,
    cardNote: deps.cardNote ?? withCardNote,
    testRunLabel: deps.testRunLabel ?? parseTestRunLabel,
    requestIdOf: deps.requestIdOf ?? requestIdOfMessage,
    openedRequests: deps.openedRequests ?? createOpenedRequests,
    journal: deps.journal ?? createOfflineJournal({
      fs: deps.fs, path: deps.path, dir: deps.dir, now: deps.now, randomHex: deps.randomHex, keyOf: deps.keyOf, log: deps.log,
      sha256: (body) => createHash('sha256').update(body).digest('hex'), maxRecords: deps.maxRecords ?? OFFLINE_MAX_RECORDS,
    }),
  })
}

export type OfflineHost = ReturnType<typeof createOfflineHostCore>
