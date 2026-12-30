/**
 * Session rewind — "take this conversation back to that message".
 *
 * ## Why this is possible at all (print-mode CLI, no fork patches)
 *
 * Walnut drives `claude -p --input-format stream-json`, where the interactive
 * `/rewind` command is unavailable (`supportsNonInteractive: false`). Both halves
 * of rewind are nevertheless reachable from print mode, through two DIFFERENT
 * channels — that split is the whole design:
 *
 *  1. **Files** — the `rewind_files` control_request over the session's existing
 *     stdin FIFO (same channel as side_question / apply_flag_settings). It restores
 *     every file the session touched since a given USER message, and with
 *     `dry_run:true` it answers with a preview (files changed, insertions,
 *     deletions) without writing anything. Requires the CLI to have been spawned
 *     with `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1` (the non-interactive gate
 *     in the CLI's `fileHistoryEnabled()`) — the daemon sets it for every session,
 *     but a session spawned by an OLD daemon has no checkpoints, which surfaces
 *     here as `canRewind:false` + "No file checkpoint found for this message."
 *
 *  2. **Conversation** — the hidden `--resume-session-at <message uuid>` flag,
 *     which loads a resumed transcript only up to and including that message.
 *
 *     ⚠️ The flag is INCLUSIVE, and a rewind is EXCLUSIVE. The CLI's own
 *     interactive /rewind restores "the point BEFORE you sent this message":
 *     `messages.slice(0, index)` plus that message's text back in the input box
 *     (REPL.tsx restoreMessageSync → textForResubmit). So the flag is handed the
 *     message just BEFORE the target on the CLI-loaded chain (the RESUME ANCHOR,
 *     resumeAnchorBefore in transcript-rewind-core.ts) and the target's text
 *     rides back to the composer as `restoredPrompt`. Handing it the target
 *     itself is the bug this replaced: the message the human was taking back
 *     stayed in the model's context and their edit landed after it.
 *
 *     Two modes, both CLI-native:
 *
 *     **in-place** (the default): `--resume <sid> --resume-session-at <anchor>`
 *     WITHOUT `--fork-session`. The CLI keeps the SAME session id and appends
 *     the new branch to the SAME transcript, hanging it off the anchor via
 *     parentUuid. The file alone cannot say which branch was rewound away
 *     (innocent forks — api_error re-parents, mid-turn slash-command branches
 *     — are topologically identical), so the commit records the cut on the
 *     session record (`inPlaceRewinds: {uuid = the ANCHOR, lastUuidAtCommit,
 *     at}`) and the history parser replays it against the file at every read
 *     (computeRewindDeadSet, src/core/transcript-chain.ts), hiding exactly the
 *     region after the anchor up to the commit-time last tree line — which is
 *     the rewound message itself plus everything that followed it.
 *     `pendingResumeSessionAt` is also set — pure cold-resume spawn plumbing,
 *     no display role. The conversation visibly rewinds inside its own panel.
 *
 *     **fork**: pair the flag with `--fork-session` — the truncated
 *     conversation lands in a fresh session, the source is archived (never
 *     deleted) and stays readable as the abandoned branch.
 *
 * ## What an IN-PLACE rewind does, in order
 *
 *   verify              → resolveRewindTarget: the rewind uuid must be ON the
 *                         chain the CLI would load (computeCliLoadedChain — the
 *                         CLI exits 1 at respawn on a uuid it can't resume to,
 *                         e.g. one behind the last compact boundary or on an
 *                         abandoned branch), AND it must have a resume anchor
 *                         before it that survives the CLI's own resume-time
 *                         message filters. Runs BEFORE anything mutates, and
 *                         previewSessionRewind shares it, so the dialog's dry
 *                         run already refuses with the reason.
 *   preview (optional)  → dry-run `rewind_files`, so the human sees the blast radius
 *   restore files       → `rewind_files` on the LIVE CLI (skipped, with a reason,
 *                         when the session has no live CLI to ask)
 *   stop the CLI        → the transcript must be quiet before committing
 *   commit              → get the cut's end anchor (the last tree line) + any
 *                         trailing enqueue keys — from the host's daemon
 *                         (transcript.rewindProbe) or, on an old daemon, one raw
 *                         read of the JSONL here — then append
 *                         the cut to record.inPlaceRewinds + set
 *                         pendingResumeSessionAt, drop every history cache (the
 *                         FILE didn't change, its MEANING did — mtime caches
 *                         would serve the abandoned turns forever). Any failure
 *                         after the stop respawns the session best-effort
 *                         before rethrowing — a refusal never leaves it dead.
 *   respawn in place    → same session id, `--resume <sid> --resume-session-at
 *                         <anchor>`, empty first message (warm draft semantics —
 *                         waits for the human's next instruction), then a second
 *                         cache invalidation (barrier against a pre-commit
 *                         in-flight read re-caching the unfiltered parse)
 *
 * ## What a FORK rewind does, in order
 *
 *   restore files → terminate source → spawn `--resume <source>
 *   --resume-session-at <anchor> --fork-session` under a new id → archive source
 *   (best-effort, AFTER the spawn so a failed archive can never leave the task
 *   with no session at all; `keepSource` skips it).
 *
 * ## A session its host runs and judges (docs/plan/one-service-every-host.md, phase 2)
 *
 * Everything an in-place rewind touches is that host's: the live CLI, the
 * transcript, the parse its history reads answer from, and the two fields of the
 * row the rewind writes (`inPlaceRewinds`, `pendingResumeSessionAt`: host fields,
 * sessions/session-row-owner.ts). So the leader hands the whole in-place rewind
 * to the host as one `lifecycle` call (host-judged-controls.ts
 * rewindInPlaceOnHost → host-lifecycle.ts rewindSessionInPlace), which runs the
 * steps above on its own row, and keeps only its own part: his words in the
 * task (user-asks.ts) and the history this server holds of the session.
 * 2026-12-23: the leader ran the commit itself, its write of both fields was
 * left out as another server's (session-tracker.ts ownedPartOf), and the rewind
 * answered `rewound` with nothing rewound: the message still in the history
 * and the CLI back at the abandoned turn.
 *
 * The cut reaches the leader's copy of the row twice, on purpose: with the
 * call's answer (at once, so the first read after it is asked with the cut) and
 * as the host's own row record on the channel, where a changed cut drops this
 * server's history of the session whoever started the rewind and whether or not
 * its answer arrived (session-tracker.ts, the host's row changes).
 *
 * A fork rewind stays the leader's: it stops the source (handed to its host,
 * session-lifecycle.ts terminateSession) and starts a new session, which goes to
 * the host as any start does, its rewind point with it.
 */

import { keepStoreWork } from '../../lib/kept-work.js';
import { withoutCredentials } from '../credential-text.js';
import { randomUUID } from 'node:crypto';
import { SessionControlError, assertMayCopy } from './session-controls.js';
import { readProviderSessionHistory } from './session-lifecycle.js';
import { queuedAboveCopy } from './fork-join.js';
import { bus, EventNames } from '../event-bus.js';
import { log } from '../../logging/index.js';
import type { SessionHistoryMessage } from '../session-history.js';
import { engineCaps } from '../agents/engine-registry.js';
import { isByteCeilingError } from '../byte-ceiling.js';
import { cliHostOf, cliLinkOfReadName } from './session-row-owner.js';
import { judgeOf, taskSideOnLeader } from './judge-of.js';
import { personWordsOf } from './transcript-sent-by.js';
import { inheritedMode, namedModeFields } from './imported-mode.js';

/** File-rewind outcome as the CLI reports it (SDKControlRewindFilesResponse). */
export interface RewindFilesReport {
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
}

export interface RewindPreview extends RewindFilesReport {
  /** The message the rewind would cut at (echoed for client-side asserts). */
  messageUuid: string;
  /** Label of that message, so a confirm dialog can name it. */
  messageLabel?: string;
  /** How many transcript messages leave the conversation — the target message
   *  INCLUDED, because a rewind goes back to just before it was sent. */
  droppedMessages: number;
  /** The target message's text, which the composer restores for editing (the
   *  CLI's own /rewind does the same: textForResubmit → setInputValue). */
  restoredPrompt?: string;
  /** Why files can't be restored, when that's a Walnut-side fact rather than a
   *  CLI answer: 'session_not_live' (nothing to ask) / 'engine_unsupported'. */
  filesUnavailableReason?: 'session_not_live' | 'engine_unsupported';
}

export interface RewindResult {
  status: 'rewound';
  /** 'in-place' rewinds THIS session; 'fork' continues under a new id. */
  mode: 'in-place' | 'fork';
  sourceSessionId: string;
  /** The session that continues from the rewind point — SAME id as
   *  sourceSessionId for an in-place rewind, a fresh id for a fork. */
  sessionId: string;
  taskId?: string;
  title: string;
  host?: string;
  /** What actually happened to the files (absent when the caller didn't ask). */
  files?: RewindFilesReport & { skippedReason?: 'session_not_live' | 'engine_unsupported' };
  /** The rewound message's text, for the composer to restore so the human can
   *  edit and resend it. Absent when the message had no text (e.g. images only). */
  restoredPrompt?: string;
  /** True when the source session was archived (fork mode only). */
  sourceArchived: boolean;
}

/**
 * Cut a rewound session's inherited ANCESTOR transcript at its rewind point.
 *
 * A rewound session is a fork, so the history route prepends the parent's full
 * transcript — including the turns the human rewound away (the parent's JSONL is
 * deliberately never edited). The CLI's own copy is already truncated by
 * `--resume-session-at`, so this is where the two views are reconciled.
 *
 * The place is a ROW of that history, named by its id (`rewindCutRowOf`): the
 * rows are what is cut, and a row is not named by the transcript line the CLI
 * resumed at (an answer's row carries its API message id).
 *
 * `ancestorMessages` is the history the parent shows (fork-prefix.ts
 * `inheritedRows` joins a chain of forks so that each row is there once); an id
 * met twice is cut at its LAST occurrence. `found: false` means the row is gone (the parent compacted
 * its transcript, or the ancestor read was windowed past it) — callers report that
 * rather than silently serving the un-trimmed parent, because the visible symptom
 * ("the messages I rewound away are back") looks like the rewind never ran.
 */
export function cutAncestorHistoryAtRewindPoint<T extends { msgId?: string }>(
  ancestorMessages: T[],
  lastKeptRowId: string | undefined,
): { messages: T[]; found: boolean; dropped: number } {
  if (!lastKeptRowId) {
    return { messages: ancestorMessages, found: false, dropped: 0 };
  }
  if (lastKeptRowId === REWIND_KEEPS_NO_ROW) {
    return { messages: [], found: true, dropped: ancestorMessages.length };
  }
  let cutAt = -1;
  for (let i = 0; i < ancestorMessages.length; i++) {
    if (ancestorMessages[i].msgId === lastKeptRowId) cutAt = i;
  }
  if (cutAt < 0) return { messages: ancestorMessages, found: false, dropped: 0 };
  return {
    messages: ancestorMessages.slice(0, cutAt + 1),
    found: true,
    dropped: ancestorMessages.length - (cutAt + 1),
  };
}

/**
 * The row of its parent's history that a rewind's copy ends at: the one the
 * rewind recorded (`rewoundAtRowId`), else the resume point's own uuid, which
 * names a row only when that row is a message of the human's (a copy made
 * before the row was recorded).
 */
export function rewindCutRowOf(
  record: Pick<import('../types.js').SessionRecord, 'rewoundAtRowId' | 'rewoundAtMessageUuid'>,
): string | undefined {
  return record.rewoundAtRowId ?? record.rewoundAtMessageUuid;
}

/**
 * `rewoundAtRowId` of a copy that keeps none of its parent's rows: it went back
 * to before the first of them. (The line it resumes at is one that draws no
 * row, a hook's at the start of the transcript.) No row is named so.
 */
export const REWIND_KEEPS_NO_ROW = 'none';

/**
 * The last row a rewind to `target` keeps, by its id among the rows the rewind
 * was resolved with: the row before the line `target` was written on (messages
 * sent together are one line, and all of it goes). Any row counts, a notice
 * too: the line before the target is the one the CLI resumes at whatever it
 * is, and in place its row stays as well. A row still queued has no id that
 * lasts (`queue-…`), so it is never the one; nor is a line a fork queued above
 * its copy (fork-join.ts queuedAboveCopy): it stands above the target in the
 * file and below the copy, or nowhere, in what the fork shows.
 *
 * Nothing before the target: REWIND_KEEPS_NO_ROW when `whole` (the rows are the
 * whole history), undefined when they are a window of a long one, whose earlier
 * rows are not known here (the read then looks for the line's uuid, as before).
 */
export function lastRowKeptByRewind(
  messages: ReadonlyArray<Pick<SessionHistoryMessage, 'msgId' | 'lineUuid' | 'queued'> & Partial<Pick<SessionHistoryMessage, 'role' | 'timestamp'>>>,
  target: Pick<SessionHistoryMessage, 'msgId' | 'lineUuid'>,
  whole = true,
): string | undefined {
  const line = target.lineUuid ?? target.msgId;
  if (!line) return undefined;
  const first = messages.findIndex((m) => (m.lineUuid ?? m.msgId) === line);
  if (first < 0) return undefined;
  for (let i = first - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.msgId && !m.queued && !queuedAboveCopy(m, messages[first])) return m.msgId;
  }
  return whole ? REWIND_KEEPS_NO_ROW : undefined;
}

/** The CLI's own message uuids are v4 UUIDs. Walnut's parser also mints SYNTHETIC
 *  ids for lines that carry none (`queue-<ts>`, `<timestamp>-<index>`) and uses the
 *  API `msg_…` id for assistant rows — none of those exist in the CLI's transcript,
 *  so neither `--resume-session-at` nor `rewind_files` can resolve them. Reject
 *  early with a real explanation instead of letting the CLI exit 1 at spawn. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRewindableMessageId(msgId: string | undefined): boolean {
  return !!msgId && UUID_RE.test(msgId);
}

/**
 * The text a rewind hands back to the composer, so the human can edit the
 * message and resend it (the CLI's own /rewind does exactly this —
 * textForResubmit → setInputValue). The parser has already turned the CLI's
 * wrapper tags into their readable form (`<command-name>` → `/model sonnet`,
 * `<bash-input>` → `! cmd`), which is the same normalization textForResubmit
 * applies, so the displayed text IS the resubmit text.
 *
 * His words alone, of every row of the line the rewind takes back (`line`:
 * user-asks.ts lineRowsOf). A line can hold more than the message he pressed
 * Rewind on: a notice Walnut sent with it, another session's note, a second
 * message of his the CLI drained into the same line. The whole line leaves
 * the conversation, so each message of his in it comes back, one below the
 * other, and nothing he did not type does: sent again from the input box it
 * would go out as his own words (2026-12-24: the box held
 * `<walnut-message kind="notification" …>` beside what he wrote; and a line
 * whose last send was a notice gave back the notice alone). Who typed a row is
 * the sender rule's word (transcript-sent-by.ts personWordsOf, which the
 * composer's own recall reads by). A line with no words of his gives nothing
 * back. Every `restoredPrompt` is made here.
 */
function promptOf(line: readonly SessionHistoryMessage[]): string | undefined {
  const his = line.map((m) => personWordsOf(m)).filter((words) => words !== '').join('\n\n');
  return his ? his : undefined;
}

/** First line of the message a rewind goes back to, trimmed to a label length: of his words when its line holds any. */
function labelOf(line: readonly SessionHistoryMessage[]): string | undefined {
  // A code or a password never becomes the label (credential-text.ts).
  const first = withoutCredentials(promptOf(line) ?? line.at(-1)?.text ?? '').split('\n').find((l) => l.trim());
  if (!first) return undefined;
  const trimmed = first.trim();
  return trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed;
}

interface ResolvedTarget {
  record: import('../types.js').SessionRecord;
  messages: SessionHistoryMessage[];
  /** `messages` are a window of a long history, not all of it. */
  windowed: boolean;
  /** Where the first row of the target's line stands in `messages`: that row and all after it leave the conversation. */
  index: number;
  target: SessionHistoryMessage;
  /** The rows of the line `target` was written on, in order (one per send the CLI drained into it; `target` is its last). */
  line: SessionHistoryMessage[];
  /** The uuid handed to `--resume-session-at`: the chain message just BEFORE the
   *  target, so the conversation resumes without the message being taken back
   *  (the flag is inclusive; see resumeAnchorBefore). */
  resumeAnchorUuid: string;
}

// ── Host-local probe (capability 'rewind-probe-v1') ──
// Design-principle path (AGENTS.md): the daemon streams the session's OWN
// transcript and answers rewind's questions from it; only the small answer
// crosses the tunnel. The whole-file read below stays as the fallback for hosts
// whose daemon predates the capability — same functions, same answers — but it
// cannot serve a transcript past DaemonFileReader's byte ceiling at all, which
// is exactly why the probe exists.

// Generous by default because the callers that omit `timeoutMs` are the rewind
// GATE and the rewind COMMIT: a user-initiated action that must be correct, and
// whose whole cost is this one RPC. A caller on a latency-sensitive path (the
// history display read) passes its own, much shorter budget instead.
const REWIND_PROBE_TIMEOUT_MS = 60_000;

/** What the probe needs to reach the right host's transcript. Not a
 *  SessionRecord: the record keys the id as `claudeSessionId`, and the history
 *  read path (session-history.ts) has only the loose (sessionId, cwd, host). */
export interface RewindProbeTarget {
  sessionId: string;
  cwd?: string;
  host?: string | null;
}

/**
 * Ask the session host's daemon. Returns null when it can't answer (no
 * capability, not connected, transcript not found, RPC failure) — every caller
 * then falls back to its own read. Never dials: a disconnected host should fall
 * back, not block.
 */
export async function probeRewindViaDaemon(
  target: RewindProbeTarget,
  args: {
    uuid?: string;
    cuts?: readonly Pick<import('../types.js').InPlaceRewindCut,
      'uuid' | 'lastUuidAtCommit' | 'trailingQueueKeys'>[];
    /** Per-call RPC budget. Defaults to REWIND_PROBE_TIMEOUT_MS (gate/commit). */
    timeoutMs?: number;
  },
): Promise<import('../../providers/transcript-rewind-core.js').RewindProbeOutput | null> {
  let conn: import('../../providers/daemon-connection.js').DaemonConnection | null = null;
  try {
    const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
    // By the daemon link, whichever name the caller holds: a history read knows the session by the
    // name its files are read by, which on the host that runs it is the host's own key.
    const found = getConnectedDaemonConnection(cliLinkOfReadName(target.host));
    if (found && found.hasCapability('rewind-probe-v1')) conn = found;
  } catch { /* provider layer unavailable (tests) */ }
  if (!conn) return null;
  try {
    const res = await conn.send('transcript.rewindProbe', {
      sid: target.sessionId,
      ...(target.cwd ? { cwd: target.cwd } : {}),
      ...(args.uuid ? { uuid: args.uuid } : {}),
      ...(args.cuts && args.cuts.length > 0
        ? {
          cuts: args.cuts.map((c) => ({
            uuid: c.uuid,
            lastUuidAtCommit: c.lastUuidAtCommit,
            ...(c.trailingQueueKeys ? { trailingQueueKeys: c.trailingQueueKeys } : {}),
          })),
        }
        : {}),
    }, args.timeoutMs ?? REWIND_PROBE_TIMEOUT_MS);
    if (!res.ok || res.found !== true) return null;
    return res as unknown as import('../../providers/transcript-rewind-core.js').RewindProbeOutput;
  } catch (err) {
    log.session.debug('rewind probe via daemon failed — falling back to the transcript read', {
      sessionId: target.sessionId, host: target.host ?? '__local__',
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** A read the tunnel refused on size is not an errno the human should ever see:
 *  it means this host's daemon is too old to answer host-locally, and it fixes
 *  itself on the next auto-deploy. Returns null for any other error. */
function tooLargeForTheTunnel(err: unknown): SessionControlError | null {
  if (!isByteCeilingError(err)) return null;
  return new SessionControlError(
    'This transcript is too large to validate over the tunnel; the session host needs the current Walnut server (it updates itself on the next message you send it)',
    503,
  );
}

/** Parse a raw JSONL string into the line objects the chain machinery reads,
 *  each carrying the resume-filter facts a resume anchor needs (the daemon probe
 *  attaches the same facts while streaming — ONE implementation of both).
 *  Partial/corrupt lines are skipped — they are not transcript lines. */
async function parseTranscriptLines(
  content: string,
  forResume = false,
): Promise<import('../../providers/transcript-rewind-core.js').RewindTranscriptLine[]> {
  const { resumeFactsOf } = await import('../../providers/transcript-rewind-core.js');
  const { createCliTranscriptPrefilter } = await import('../transcript-chain-prefilter.js');
  const prefilter = forResume ? createCliTranscriptPrefilter(Buffer.byteLength(content)) : null;
  const parsedLines: import('../../providers/transcript-rewind-core.js').RewindTranscriptLine[] = [];
  for (const line of content.split('\n')) {
    if (!line) continue;
    try {
      const raw = JSON.parse(line) as Record<string, unknown>;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const parsed = raw as import('../../providers/transcript-rewind-core.js').RewindTranscriptLine;
      const resume = resumeFactsOf(raw);
      if (resume) parsed.resume = resume;
      prefilter?.push(Buffer.from(line), raw, parsedLines.length);
      parsedLines.push(parsed);
    } catch { /* partial/corrupt line — not a transcript line */ }
  }
  return prefilter ? prefilter.apply(parsedLines) : parsedLines;
}

/**
 * Why a message the page shows is no rewind point in this session, as a sentence a person can act on.
 * Two known limits (2026-12-23) answered "not part of this session's transcript" for a row on screen:
 * a copy shows its source's conversation until its own first message (it holds no line of its own
 * before that), and a long conversation is read from its newest part only.
 */
function notARewindPointHere(record: Pick<import('../types.js').SessionRecord, 'forkedFromSessionId'>, ownRows: number, windowed: boolean): string {
  if (record.forkedFromSessionId && ownRows === 0) {
    return 'This copy has no message of its own yet: what it shows is still the conversation it was copied from. Send it a message first, or go back in the session it was copied from.';
  }
  if (windowed) {
    return 'That message is older than the part of this long conversation Walnut reads at once, so it cannot be gone back to from here. Pick a later message.';
  }
  if (record.forkedFromSessionId) {
    return 'That message belongs to the session this one was copied from, and this copy never held it. Go back in that session instead.';
  }
  return 'That message is not part of this session\'s transcript';
}

/**
 * Shared validation for both entry points: the session exists, runs an engine
 * whose CLI understands rewind, and the requested uuid really is one of ITS user
 * messages. Rewinding to an assistant message is refused on purpose — file
 * checkpoints are only taken at user messages, so it would silently restore
 * nothing.
 *
 * Also the CHAIN gate: the uuid must be ON the chain the CLI itself would load
 * (computeCliLoadedChain — the getLastSessionLog port), computed by the session
 * HOST's daemon when it speaks `rewind-probe-v1` (a long transcript cannot cross
 * the tunnel at all). `--resume-session-at`
 * resolves against exactly that chain, so a uuid that merely EXISTS on disk but
 * sits off it (behind the last compact boundary, or on an abandoned branch)
 * makes the CLI exit 1 at respawn. Running the gate HERE — shared by
 * previewSessionRewind and the commit — means the dialog's dry run already
 * refuses with the reason (the affordance grays out and explains), and the
 * commit re-checks BEFORE gracefulStop and BEFORE rewind_files, so a refusal
 * can never leave a stopped CLI or a rolled-back working tree behind a 409.
 */
async function resolveRewindTarget(sessionId: string, messageUuid: string): Promise<ResolvedTarget> {
  if (!messageUuid || typeof messageUuid !== 'string') {
    throw new SessionControlError('message_uuid is required', 400);
  }
  if (!isRewindableMessageId(messageUuid)) {
    throw new SessionControlError(
      'This message has no CLI transcript id, so it cannot be used as a rewind point. Rewind to one of your own messages instead.',
      400,
    );
  }

  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);
  if (engineCaps(record.engine).rewind === 'unsupported') {
    throw new SessionControlError('Rewind is unavailable for this Codex session', 409, {
      code: 'REWIND_ENGINE_UNSUPPORTED',
    });
  }
  if (!record.cwd) {
    throw new SessionControlError('Session has no working directory — cannot rewind', 400);
  }

  const { messages, windowed } = await readProviderSessionHistory(sessionId, record, record.host);
  const index = messages.findIndex((m) => m.msgId === messageUuid);
  if (index < 0) {
    throw new SessionControlError(notARewindPointHere(record, messages.length, windowed === true), 404);
  }
  const target = messages[index];
  if (target.role !== 'user') {
    throw new SessionControlError(
      'Rewind points are your own messages — the CLI only checkpoints files there.',
      400,
    );
  }

  // ── Chain gate + resume anchor (see the doc above) ── the session HOST answers
  // both if it can (one small RPC, no bytes over the tunnel); otherwise one raw
  // read here.
  const OFF_CHAIN = 'That message is not on the conversation the CLI can resume (behind the last context compaction, or on an abandoned branch)';
  const NO_ANCHOR = 'This is the first message of the conversation, so there is nothing before it to go back to. Start a new session instead.';
  // `undefined` = nobody has answered yet. A daemon that speaks the capability
  // but predates the ANCHOR half returns onChain without the field, and treating
  // that as "no anchor" would refuse every rewind on that host until it
  // auto-upgrades — so undefined falls through to the read, null does not.
  let resumeAnchorUuid: string | null | undefined;
  const probe = await probeRewindViaDaemon(
    { sessionId, cwd: record.cwd, host: cliHostOf(record) }, { uuid: messageUuid },
  );
  if (probe && typeof probe.onChain === 'boolean') {
    if (!probe.onChain) throw new SessionControlError(OFF_CHAIN, 409);
    resumeAnchorUuid = probe.resumeAnchorUuid;
  }
  if (resumeAnchorUuid === undefined) {
    const { readSessionJsonlContent } = await import('../session-file-reader.js');
    let raw: Awaited<ReturnType<typeof readSessionJsonlContent>>;
    try {
      raw = await readSessionJsonlContent(sessionId, record.cwd, record.host ?? undefined);
    } catch (err) {
      throw tooLargeForTheTunnel(err) ?? err;
    }
    if (!raw?.content) {
      throw new SessionControlError('Could not read the session transcript to validate the rewind point', 500);
    }
    const { computeCliLoadedChain } = await import('../transcript-chain.js');
    const { resumeAnchorBefore } = await import('../../providers/transcript-rewind-core.js');
    const lines = await parseTranscriptLines(raw.content, true);
    const loaded = computeCliLoadedChain(lines);
    if (!loaded.chainUuids.has(messageUuid)) {
      throw new SessionControlError(OFF_CHAIN, 409);
    }
    resumeAnchorUuid = resumeAnchorBefore(lines, loaded.chain, messageUuid).uuid;
  }
  if (!resumeAnchorUuid) throw new SessionControlError(NO_ANCHOR, 409);

  // A line the CLI drained from several sends is one row per send, the line's id on its last row
  // (history-parse.ts emitJoinedSends): the rewind takes the whole line back.
  const { lineRowsOf } = await import('./user-asks.js');
  const line = lineRowsOf(messages, target);
  const first = messages.indexOf(line[0]!);
  return { record, messages, windowed: windowed === true, index: first >= 0 ? first : index, target, line, resumeAnchorUuid };
}

/** Live CLI handle, or null when nothing is attached/attachable. */
async function liveSession(sessionId: string) {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  try {
    return (await sessionRunner.getOrAttachLiveSession(sessionId)) ?? null;
  } catch (err) {
    log.session.info('rewind: no live session to ask for file state', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Dry run: what WOULD this rewind do? Never mutates anything — the file half is
 * asked with `dry_run:true`, and the conversation half is a count.
 */
export async function previewSessionRewind(sessionId: string, messageUuid: string): Promise<RewindPreview> {
  const { messages, index, line } = await resolveRewindTarget(sessionId, messageUuid);
  // The target's line leaves the conversation too — his words in it go back to the input box.
  const droppedMessages = Math.max(0, messages.length - index);
  const base: RewindPreview = {
    canRewind: false,
    messageUuid,
    ...(labelOf(line) ? { messageLabel: labelOf(line) } : {}),
    droppedMessages,
    ...(promptOf(line) ? { restoredPrompt: promptOf(line) } : {}),
  };

  const session = await liveSession(sessionId);
  if (!session) {
    return { ...base, filesUnavailableReason: 'session_not_live' };
  }
  try {
    const report = await session.rewindFiles(messageUuid, true);
    return { ...base, ...report };
  } catch (err) {
    // A CLI that predates the subtype, a dead FIFO, or "no checkpoint for this
    // message" all land here. The conversation half is still available, so this
    // is a partial answer, not a failure.
    return { ...base, canRewind: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface RewindInput {
  messageUuid: string;
  /** 'in-place' (default) rewinds THIS conversation; 'fork' continues under a
   *  new session id and archives the source (the original behavior). */
  mode?: 'in-place' | 'fork';
  /** Also restore the files to their state at that message. */
  restoreFiles?: boolean;
  /** Fork mode only: keep the abandoned branch on the board (skip archiving). */
  keepSource?: boolean;
  /** Fork mode only: optional first message for the rewound session. Empty =
   *  warm up and wait. (In-place always respawns warm — the human is already
   *  looking at the panel they rewound.) */
  message?: string;
}

/**
 * Rewind a session: restore files (optional), stop the abandoned branch, and
 * continue from `messageUuid` with the later turns gone — inside the same
 * session (in-place, default) or as a fresh fork.
 */
export async function rewindSessionToMessage(
  sessionId: string,
  input: RewindInput,
  source = 'web-api',
): Promise<RewindResult> {
  if ((input.mode ?? 'in-place') !== 'in-place') return rewindNow(sessionId, input, source);
  // One in-place rewind of a session at a time: each stops its CLI, adds its cut
  // to the list the row held when it began, and starts the CLI again. Two at
  // once would lose the first one's cut and stop a CLI the other is starting.
  if (rewindingInPlace.has(sessionId)) {
    throw new SessionControlError('This session is being rewound already. Wait for it to come back, then rewind again if it is still needed.', 409, { code: 'rewind_under_way' });
  }
  rewindingInPlace.add(sessionId);
  try {
    return await rewindNow(sessionId, input, source);
  } finally {
    rewindingInPlace.delete(sessionId);
  }
}

/** The sessions an in-place rewind is under way for, on this server. */
const rewindingInPlace = new Set<string>();

async function rewindNow(
  sessionId: string,
  input: RewindInput,
  source: string,
): Promise<RewindResult> {
  const { record, messages, windowed, index, target, line, resumeAnchorUuid } = await resolveRewindTarget(
    sessionId, input.messageUuid,
  );
  const droppedMessages = Math.max(0, messages.length - index);
  const inPlace = (input.mode ?? 'in-place') === 'in-place';

  // A rewind into a copy the session runner would refuse is refused here, as a fork's is
  // (session-controls.ts assertMayCopy): before a file is restored, the source is stopped, a task
  // is made for the copy and its row is seeded.
  if (!inPlace) await assertMayCopy(record);

  // A session its host runs and judges: that host rewinds it in place, whole
  // (see the header). Asked before the file restore, which is a step of the
  // host's own rewind, on its own live CLI.
  if (inPlace && judgeOf(sessionId) === 'host') {
    const { rowOfHis } = await import('./user-asks.js');
    return rewindInPlaceOnItsHost(sessionId, input, record, line, resumeAnchorUuid, droppedMessages, rowOfHis(messages, target));
  }

  // ── 1. Files first, while the source CLI is still alive ──
  // It holds the in-memory fileHistory state that `rewind_files` operates on, and
  // terminating it would force a cold resume to rebuild that chain.
  let files: RewindResult['files'];
  if (input.restoreFiles) {
    const session = await liveSession(sessionId);
    if (!session) {
      files = { canRewind: false, skippedReason: 'session_not_live' };
      log.session.warn('rewind: file restore skipped — no live CLI', { sessionId });
    } else {
      try {
        files = await session.rewindFiles(input.messageUuid, false);
      } catch (err) {
        // A file-restore failure must NOT abort the conversation rewind: the human
        // asked to go back, and reporting "nothing happened" while leaving the
        // transcript untouched is the worst of both. Surfaced in the result.
        files = { canRewind: false, error: err instanceof Error ? err.message : String(err) };
        log.session.warn('rewind: file restore failed, continuing with the conversation rewind', {
          sessionId, error: files.error,
        });
      }
    }
  }

  if (inPlace) {
    const { rowOfHis } = await import('./user-asks.js');
    return rewindInPlace(sessionId, input, record, line, resumeAnchorUuid, droppedMessages, files, rowOfHis(messages, target));
  }

  // ── FORK MODE ──
  // ── 2. Stop the branch being abandoned ──
  try {
    const { terminateSession } = await import('./session-lifecycle.js');
    // Not 'session_replaced': a message from before it belongs to no branch now, so this stop refuses it (switch-stop.ts).
    await terminateSession(sessionId, { force: true, by: 'walnut', why: 'history_rewritten' });
  } catch (err) {
    // Already dead / never spawned / cron-owner refusal with force — none of
    // these should block the rewind.
    log.session.info('rewind: source terminate was a no-op', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }

  // ── 3. Spawn the rewound continuation ──
  const rewoundId = randomUUID();
  const baseTitle = (record.title ?? sessionId.slice(0, 16)).replace(/\s*\(rewound\)$/i, '');
  const title = `${baseTitle} (rewound)`.slice(0, 200);
  // One session per task (one-session-per-task.ts): the rewound branch is a new
  // conversation, so it lives in a new task beside the source's.
  let rewoundTaskId = '';
  if (record.taskId) {
    const { createForkSiblingTask } = await import('./session-controls.js');
    const { task: sibling } = await createForkSiblingTask(record.taskId, {
      childTitle: title, source: 'rewind',
    });
    rewoundTaskId = sibling.id;
  }
  const { createSessionRecord } = await import('../session-tracker.js');
  // The copy runs in its source's mode, a Default somebody picked included (imported-mode.ts).
  const copyMode = inheritedMode(record);
  // Where the copy's inherited history ends, as a row of the history it was read with.
  const rewoundAtRowId = lastRowKeptByRewind(messages, target, !windowed);
  try {
    await createSessionRecord(rewoundId, rewoundTaskId, record.project ?? '', record.cwd, {
      title,
      ...namedModeFields(copyMode),
      ...(record.host ? { host: record.host } : {}),
      forkedFromSessionId: sessionId,
      // The ANCHOR, not the target: the line the copy's CLI resumes at. The
      // history route cuts the inherited ancestor rows at the row that holds it
      // (rewoundAtRowId), inclusive, which is exactly "everything up to just
      // before the rewound message".
      rewoundAtMessageUuid: resumeAnchorUuid,
      ...(rewoundAtRowId ? { rewoundAtRowId } : {}),
      ...(record.cliModel ? { cliModel: record.cliModel } : {}),
      ...(record.effort ? { effort: record.effort } : {}),
      ...(record.subagentModel ? { subagentModel: record.subagentModel } : {}),
      ...(record.profile ? { profile: record.profile } : {}),
      ...(record.lane ? { lane: record.lane } : {}),
      initialProcessStatus: 'idle',
      initialStatusReason: 'awaiting_spawn',
    });
  } catch (err) {
    // The client opens the rewound panel on this response; a missing record would
    // 404 its first read. Seeding is best-effort in the fork path for the same
    // reason it is here — the SESSION_START below re-persists on spawn.
    log.session.warn('rewind: pre-spawn record seed failed', {
      sessionId: rewoundId, error: err instanceof Error ? err.message : String(err),
    });
  }

  const { escapeHintTags } = await import('../hints/hint-format.js');
  bus.emit(EventNames.SESSION_START, {
    preassignedSessionId: rewoundId,
    taskId: rewoundTaskId,
    // The earlier message as the page shows it, or as he changed it: its own frame, if any, rides with
    // it, and a hint tag in it is his text (hints/hint-format.ts).
    message: escapeHintTags(input.message?.trim() ?? ''),
    attributed: true,
    attributionSource: 'rewind:stored-message',
    cwd: record.cwd,
    project: record.project ?? '',
    ...(copyMode ? { mode: copyMode } : {}),
    // Same rule as fork: the CLI does NOT inherit a model across --resume, and
    // cliModel is the only value that still carries the [1m] marker.
    ...(record.cliModel ? { model: record.cliModel } : {}),
    ...(record.effort ? { effort: record.effort } : {}),
    ...(record.subagentModel ? { subagentModel: record.subagentModel } : {}),
    title,
    ...(record.host ? { host: record.host } : {}),
    ...(record.lane ? { lane: record.lane } : {}),
    // The copy's first process takes its persona and its tool list from here, not from the row.
    ...(record.profile ? { profile: record.profile } : {}),
    forkedFromSessionId: sessionId,
    resumeSessionAtMessageUuid: resumeAnchorUuid,
    ...(rewoundAtRowId ? { rewoundAtRowId } : {}),
  }, ['session-runner'], { source });
  // The copy keeps his words up to the message it went back to, and that one as he sends it now.
  if (rewoundTaskId) {
    const { carryUserWords, fileLaunchWords, rowOfHis } = await import('./user-asks.js');
    const again = input.message?.trim() ?? '';
    void keepStoreWork(carryUserWords(record.taskId, rewoundTaskId, { rewoundTo: rowOfHis(messages, target), session: { id: sessionId, startedAt: record.startedAt } })
      .then(() => fileLaunchWords({ taskId: rewoundTaskId, message: again, source, sid: rewoundId })));
  }

  // ── 4. Archive the abandoned branch (best-effort, after the spawn) ──
  let sourceArchived = false;
  if (!input.keepSource) {
    try {
      const { patchSession } = await import('./session-lifecycle.js');
      await patchSession(sessionId, {
        archived: true,
        archive_reason: `rewound to an earlier message (continues as ${rewoundId})`,
      });
      sourceArchived = true;
      // Not a copy: the work moved to the rewound task, so the source task is done.
      if (record.taskId && rewoundTaskId) {
        const { updateTask, updateTaskRaw } = await import('../task-manager.js');
        await updateTaskRaw(rewoundTaskId, { transferred_from: record.taskId }, { source: 'rewind' });
        await updateTaskRaw(record.taskId, { transferred_to: rewoundTaskId }, { source: 'rewind' });
        await updateTask(record.taskId, { phase: 'COMPLETE' }, { source: 'rewind' });
        // A chat's session: the chat now continues in the rewound branch, so its
        // ask is the rewound task (else its next turn files yet another ask).
        const { parseLaneKey } = await import('./personal-ai-lane.js');
        const lane = parseLaneKey(record.lane);
        if (lane) {
          const { clearConversationAskTask, setConversationAskTask } = await import('../conversations.js');
          await clearConversationAskTask(lane.agentId, lane.conversationId, record.taskId);
          await setConversationAskTask(lane.agentId, lane.conversationId, rewoundTaskId);
        }
      }
    } catch (err) {
      log.session.warn('rewind: archiving the source session failed (it stays on the board)', {
        sessionId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  log.session.info('session rewound', {
    sessionId, rewoundId, taskId: record.taskId, messageUuid: input.messageUuid,
    resumeAnchorUuid,
    droppedMessages, restoredFiles: files?.canRewind ?? null, sourceArchived,
    targetLabel: labelOf(line)?.slice(0, 60),
  });

  return {
    status: 'rewound',
    mode: 'fork',
    sourceSessionId: sessionId,
    sessionId: rewoundId,
    ...(rewoundTaskId ? { taskId: rewoundTaskId } : {}),
    title,
    ...(record.host ? { host: record.host } : {}),
    ...(files ? { files } : {}),
    ...(promptOf(line) ? { restoredPrompt: promptOf(line) } : {}),
    sourceArchived,
  };
}

/**
 * The leader's half of an in-place rewind of a session its host runs and judges
 * (see the header). The host carries the rewind out whole and answers the
 * result; what is left here is this server's own: his words in the task, and
 * every copy of the session's history it holds, which reads the rewound turn
 * until it is dropped (the transcript did not change, its meaning did).
 *
 * Nothing of this server's is dropped before the rewind is known to have
 * happened: a refusal there (off the chain, the first message, an older host
 * that cannot take the call) leaves this side as it was. His words are owed
 * from the moment the host is asked (rewind-words-owed.ts) and dropped at the
 * first word that it happened: the host's row record with this rewind's cut
 * (session-tracker.ts applyHostChannelBatch, which drops this server's history
 * too) or the answer here. A call whose answer was lost (a timeout, a dropped
 * link) throws with them still owed, for its row to settle.
 */
async function rewindInPlaceOnItsHost(
  sessionId: string,
  input: RewindInput,
  record: import('../types.js').SessionRecord,
  line: readonly SessionHistoryMessage[],
  resumeAnchorUuid: string,
  droppedMessages: number,
  hisRow: import('./user-asks.js').RowOfHis,
): Promise<RewindResult> {
  const { rewindInPlaceOnHost } = await import('./host-judged-controls.js');
  const { oweRewoundWords, forgetRewoundWords, confirmRewoundWords } = await import('./rewind-words-owed.js');
  // Before the host is asked: its row record of the cut may be here before its answer is. The row
  // this rewind goes back to and the cuts this server's copy holds name that cut among any others.
  const words = oweRewoundWords(sessionId, {
    taskId: record.taskId, hisRow, anchor: resumeAnchorUuid, cuts: record.inPlaceRewinds?.length ?? 0,
  });
  let result: RewindResult;
  try {
    result = await rewindInPlaceOnHost(sessionId, {
      messageUuid: input.messageUuid,
      ...(input.restoreFiles ? { restoreFiles: true } : {}),
    });
  } catch (err) {
    // No answer is not a refusal: the host may have rewound it, and its row says so when it did.
    // Any other failure is one: nothing went back.
    if (!(err instanceof SessionControlError && err.extra?.code === 'host_rewind_unconfirmed')) forgetRewoundWords(sessionId, words);
    throw err;
  }
  // The rewind is done by now: what follows is this server catching up, and none of it turns the
  // answer into a failure. The history first: it is what the person looks at next.
  const { invalidateSessionHistoryCaches } = await import('../session-history.js');
  await invalidateSessionHistoryCaches(sessionId, record.host ?? undefined);
  await confirmRewoundWords(sessionId, words);
  log.session.info('session rewound in place by its host', {
    sessionId, taskId: record.taskId, host: record.host, messageUuid: input.messageUuid,
    droppedMessages, restoredFiles: result.files?.canRewind ?? null,
    targetLabel: labelOf(line)?.slice(0, 60),
  });
  // His words as this server read them, in the same line the host cut at; else the host's own
  // answer, read by the same rule (a host on an older version answers with the whole row).
  const { restoredPrompt: fromHost, ...rest } = result;
  const back = promptOf(line) ?? promptOf(fromHost === undefined ? [] : [{ role: 'user', text: fromHost, timestamp: '' }]);
  return {
    ...rest,
    ...(back ? { restoredPrompt: back } : {}),
    ...(record.taskId ? { taskId: record.taskId } : {}),
  };
}

/**
 * In-place rewind: same session id, same transcript. The CLI is stopped, the
 * rewind point is verified to be ON the chain the CLI would load
 * (computeCliLoadedChain), the record gets the cut appended to
 * `inPlaceRewinds` (the history parser's filter input, replayed against the
 * file at every read) plus `pendingResumeSessionAt` (re-sent as
 * `--resume-session-at` on every cold resume until the first completed turn —
 * spawn plumbing only), every history cache is dropped (the file's mtime
 * didn't change but its meaning did), and the CLI is respawned warm with
 * `--resume <sid> --resume-session-at <uuid>` — no fork, so it keeps the id
 * and appends the new branch to the same file, hung off the rewind point via
 * parentUuid.
 */
async function rewindInPlace(
  sessionId: string,
  input: RewindInput,
  record: import('../types.js').SessionRecord,
  line: readonly SessionHistoryMessage[],
  resumeAnchorUuid: string,
  droppedMessages: number,
  files: RewindResult['files'],
  /** The line it goes back to, with every message of his it holds (user-asks.ts). */
  hisRow: import('./user-asks.js').RowOfHis,
): Promise<RewindResult> {
  // ── 2. Quiet the transcript ── The CLI appends while a turn runs; the
  // commit below should happen on a quiet file. gracefulStop flushes + SIGINTs
  // first (same stop reinitialize() itself uses), and a session with no live
  // CLI is already quiet.
  const session = await liveSession(sessionId);
  if (session) {
    try {
      await session.gracefulStop(true);
    } catch (err) {
      log.session.info('rewind: gracefulStop was a no-op', {
        sessionId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ── 3. Commit ── The cut's end anchor, read off the quiet transcript — from
  // the host's daemon when it can answer, else one raw read here. The chain gate
  // already ran in resolveRewindTarget, BEFORE the stop
  // and before any file restore — so a refusal never reaches this point with a
  // stopped CLI behind it. Everything after the stop is wrapped: on ANY throw,
  // best-effort respawn the session and rethrow, because "rewind refused, and
  // your session is now dead" must never be an outcome.
  const { invalidateSessionHistoryCaches } = await import('../session-history.js');
  let lastUuidAtCommit = resumeAnchorUuid; // fallback = empty cut (no-op)
  try {
    // The anchor is the LAST tree line in the file right now — everything
    // between the rewind point and it is the branch being abandoned; everything
    // the CLI appends later sits past it and can never be swept into the cut.
    // Queue enqueue lines are uuid-less, so no uuid-anchored region reaches
    // them, and their identity keys have to ride the cut record or a rewound-away
    // message re-renders as a phantom Pattern-B row forever. TWO groups qualify,
    // on opposite sides of the region: enqueues PAST the anchor (a message the
    // human queued mid-turn and then rewound before the CLI drained it), and the
    // echo of the rewound message ITSELF, which the CLI logged when the message
    // arrived — i.e. just BEFORE its user line (see targetQueueKeys).
    let trailingQueueKeys: string[] = [];
    const probe = await probeRewindViaDaemon(
      { sessionId, cwd: record.cwd, host: cliHostOf(record) }, { uuid: input.messageUuid },
    );
    if (probe) {
      if (probe.lastUuidAtCommit) lastUuidAtCommit = probe.lastUuidAtCommit;
      trailingQueueKeys = [...(probe.trailingQueueKeys ?? []), ...(probe.targetQueueKeys ?? [])];
    } else {
      const { readSessionJsonlContent } = await import('../session-file-reader.js');
      let raw: Awaited<ReturnType<typeof readSessionJsonlContent>>;
      try {
        raw = await readSessionJsonlContent(sessionId, record.cwd, record.host ?? undefined);
      } catch (err) {
        throw tooLargeForTheTunnel(err) ?? err;
      }
      if (!raw?.content) {
        throw new SessionControlError('Could not read the session transcript to record the rewind', 500);
      }
      const { commitAnchorOf, targetQueueKeys } = await import('../../providers/transcript-rewind-core.js');
      const lines = await parseTranscriptLines(raw.content);
      const anchor = commitAnchorOf(lines);
      if (anchor.lastUuidAtCommit) lastUuidAtCommit = anchor.lastUuidAtCommit;
      trailingQueueKeys = [...anchor.trailingQueueKeys, ...targetQueueKeys(lines, input.messageUuid)];
    }
    const cutAt = new Date().toISOString();
    const { updateSessionRecord } = await import('../session-tracker.js');
    await updateSessionRecord(sessionId, {
      // The display filter's input: replayed against the file at every read
      // (computeRewindDeadSet). Appended, never replaced — a rewind of a rewind
      // unions its region with the earlier ones.
      inPlaceRewinds: [
        ...(record.inPlaceRewinds ?? []),
        {
          // The RESUME ANCHOR, not the message the human clicked: the dead
          // region is everything after it, which is exactly the rewound message
          // plus the branch that followed. Keeps the display and the CLI's own
          // context agreeing line for line.
          uuid: resumeAnchorUuid, lastUuidAtCommit, at: cutAt,
          ...(trailingQueueKeys.length > 0 ? { trailingQueueKeys } : {}),
        },
      ],
      // Spawn plumbing: every cold --resume until the first completed turn must
      // re-send --resume-session-at, or a CLI death in that window would resume
      // the ABANDONED branch tip (see the field's doc in types.ts).
      pendingResumeSessionAt: resumeAnchorUuid,
    });
    // His words in the task are the leader's to drop: on a host that runs this
    // session the task store is a copy, and its leader drops them when this
    // rewind answers (rewindInPlaceOnItsHost).
    if (!taskSideOnLeader(sessionId)) await (await import('./user-asks.js')).dropRewoundWords(record.taskId, sessionId, hisRow);
    await invalidateSessionHistoryCaches(sessionId, record.host ?? undefined);
  } catch (err) {
    // Never leave a stopped session behind an error: respawn best-effort, then
    // let the caller see the original failure.
    try {
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      await sessionRunner.reinitialize(sessionId);
    } catch (respawnErr) {
      log.session.warn('rewind: recovery respawn after a failed commit also failed', {
        sessionId, error: respawnErr instanceof Error ? respawnErr.message : String(respawnErr),
      });
    }
    throw err;
  }

  // ── 4. Respawn in place (warm, no turn) ── reinitialize() resolves resume
  // args from the record, so the spawn picks up pendingResumeSessionAt and the
  // CLI comes back holding the truncated conversation. A failed respawn does
  // NOT undo the rewind: the cut + pending flag are committed, so the history
  // already reads truncated and the next send()'s cold resume carries the flag.
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    await sessionRunner.reinitialize(sessionId);
  } catch (err) {
    log.session.warn('rewind: in-place respawn failed — next send will cold-resume at the rewind point', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  // Second invalidation, AFTER the respawn settles: a readSessionHistory that
  // entered before the commit resolved `rewindCuts = undefined` and, when it
  // finishes, re-caches the UNFILTERED parse right over the first invalidation
  // (the file's mtime never changed, so the poisoned entry would then serve
  // every same-mtime read). The respawn is a natural barrier that outlasts any
  // such in-flight read — invalidating again here evicts whatever it cached.
  await invalidateSessionHistoryCaches(sessionId, record.host ?? undefined);

  log.session.info('session rewound in place', {
    sessionId, taskId: record.taskId, messageUuid: input.messageUuid,
    resumeAnchorUuid, lastUuidAtCommit, droppedMessages,
    restoredFiles: files?.canRewind ?? null,
    targetLabel: labelOf(line)?.slice(0, 60),
  });

  return {
    status: 'rewound',
    mode: 'in-place',
    sourceSessionId: sessionId,
    sessionId,
    ...(record.taskId ? { taskId: record.taskId } : {}),
    title: record.title ?? sessionId.slice(0, 16),
    ...(record.host ? { host: record.host } : {}),
    ...(files ? { files } : {}),
    ...(promptOf(line) ? { restoredPrompt: promptOf(line) } : {}),
    sourceArchived: false,
  };
}
