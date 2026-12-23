/**
 * Walnut's check on a noisy trigger: one whose fires its session keeps answering with the agent-ack
 * line alone and nothing changed, which means its check fires on things that need nothing.
 *
 * 2026-12-17, the Walnut VP's overnight reflection: 337 fires in 12 hours, about 70 of them answered
 * with the ack line alone. A check that only listed new cells woke its session 21 times, 18 of them
 * for nothing (the session ran the same analysis and found every cell fine); another fired 23 times
 * while the Mac it waited for stayed busy. The walnut-trigger skill now says to judge in the check
 * ("Fire only on a finding"); this is the check behind it, for triggers written before that or without it:
 *   1. Each fire's queue row is noted with its fire (noteFireRow, from trigger-events.ts: the row's id
 *      is the fire's message id), and whether its message carried the line.
 *   2. At a turn's end (`session:result`), read in the same tick from the chat's stream buffer: a turn
 *      whose every line was a fire's row, the first before any output, records on each of those fires'
 *      History rows how it ended (cron/trigger-fire-answer.ts): `ack` for the agent-ack line alone
 *      (ack-on-person.ts isAckOnly) with no tool call that changes anything (isChangeCall), `words`
 *      otherwise. A turn that took anything else, began before its lines, failed, or was a quiet
 *      turn records nothing: unknown never counts as noise.
 *   3. The next fire of that trigger walks its newest answered fires (trigger-ack-streak.ts ackRun):
 *      at ACK_STREAK_LINE in a row, once per run, it logs so and, with the experiment
 *      trigger_ack_streak_note on, its message carries one more line asking the session to move what
 *      it ran to judge into the check, or to delete the trigger. trigger_list shows the count too.
 * Fire rows are kept in memory (bounded): a restart between a fire and its turn's end loses that one
 * answer (the run starts over), never a count already written. A host's own delivery while no server
 * claims the fire is noted only when its report comes, so a turn that ended before it records
 * nothing. A session whose engine never says which line it took (session:user-line: Claude Code's
 * stream sessions only, not the ACP engines) has no lines in the buffer and records nothing.
 * Leader only, where fires are delivered and the stream buffer lives.
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { turnAnswer } from '../sessions/turn-answer.js';
import { eventData } from '../event-types.js';
import { log } from '../../logging/index.js';
import { intermediateResult } from '../sessions/outliving-work.js';
import type { AnsweredEntry } from './trigger-ack-streak.js';
export { ACK_STREAK_LINE, ackRun, ackStreak, ackStreakDue, ackStreakNoteText } from './trigger-ack-streak.js';

/** A fire's queue row: its trigger, the fire its History row names, and whether it carried the line. */
interface FireRow { jobId: string; epoch?: string; seq: number; noted: boolean }
const MAX_ROWS = 2_000;
const fireRows = new Map<string, FireRow>();
const notedFires = new Set<string>();
const fireKey = (jobId: string, epoch: string | undefined, seq: number | undefined) => `${jobId}\n${epoch ?? ''}\n${seq ?? ''}`;

/**
 * A fire's message `messageId` went to a session queue (trigger-events.ts). `fire` is its History
 * row's identity (the batch's first fire); `noted`, its message carried the line. Never throws.
 */
export function noteFireRow(messageId: string, jobId: string, fire: { epoch?: string; seq: number }, noted = false): void {
  if (!messageId || !jobId || !Number.isFinite(fire.seq)) return;
  fireRows.delete(messageId);
  fireRows.set(messageId, { jobId, ...(fire.epoch ? { epoch: fire.epoch } : {}), seq: fire.seq, noted });
  if (fireRows.size > MAX_ROWS) fireRows.delete(fireRows.keys().next().value!);
  if (noted) {
    notedFires.add(fireKey(jobId, fire.epoch, fire.seq));
    if (notedFires.size > MAX_ROWS) notedFires.delete(notedFires.values().next().value!);
  }
}

/** The fire carried the line (written on its row once answered; until then known here). */
export function fireWasNoted(jobId: string): (e: AnsweredEntry) => boolean {
  return (e) => notedFires.has(fireKey(jobId, e.epoch, e.seq));
}

/**
 * Walnut ops the registry does not tag readonly that still only look or wait: what a check could
 * have run. Every other untagged op changes something. A name here that leaves the registry or gains
 * the readonly tag fails tests/core/routines/trigger-answers.test.ts.
 */
export const LOOK_OPS: ReadonlySet<string> = new Set([
  'host_exec', 'host_exec_pinned', 'trigger_test', 'password_use', 'approval_wait', 'password_wait',
  'locked_note_wait', 'task_watch', 'thread_benchmark',
]);
/** The registry's readonly ops (src/ops/registry.ts tags.readonly), loaded with the watch. */
let readonlyOps: ReadonlySet<string> = new Set();

function walnutOpChanges(op: string, input?: Record<string, unknown>): boolean {
  if (readonlyOps.has(op) || LOOK_OPS.has(op)) return false;
  // The api op reads with GET (its default).
  if (op === 'api') return typeof input?.method === 'string' && input.method.toUpperCase() !== 'GET';
  return true;
}

/**
 * A tool call that changed something: a file edit, a Walnut op that is not a read (the registry's
 * readonly tag) or a look (LOOK_OPS), any other MCP server's tool (unknown, so counted as a change),
 * or a shell command that runs a Walnut write op, commits or lands. Claude Code's own reads,
 * searches and shell analysis change nothing: they are what a check should have run.
 */
export function isChangeCall(name: string, input?: Record<string, unknown>): boolean {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return true;
  if (name.startsWith('mcp__')) {
    const [, server, ...op] = name.split('__');
    return server === 'walnut' ? walnutOpChanges(op.join('__'), input) : true;
  }
  if (name !== 'Bash' || typeof input?.command !== 'string') return false;
  const cmd = input.command;
  if (/\bgit\s+(commit|push)\b|\bwalnut-dev\s+land\b/.test(cmd)) return true;
  for (const m of cmd.matchAll(/\bwalnut\s+tools\s+call\s+['"]?([a-z_]+)/g)) if (walnutOpChanges(m[1]!)) return true;
  return false;
}

type TurnTook = { lines: (string[] | undefined)[]; startsWithLine: boolean; tools: { name: string; input?: Record<string, unknown> }[]; text?: string };

/** The fires a turn that ended took, when every line it took was one, the first before any output. Pure. */
export function fireTurnOf(took: TurnTook | undefined): { fires: FireRow[]; changed: boolean; text?: string } | null {
  if (!took?.startsWithLine || !took.lines.length) return null;
  const fires = new Map<string, FireRow>();
  for (const ids of took.lines) {
    if (!ids) return null;
    for (const id of ids) {
      const row = fireRows.get(id);
      if (!row) return null;
      fires.set(fireKey(row.jobId, row.epoch, row.seq), row);
    }
  }
  return { fires: [...fires.values()], changed: took.tools.some((t) => isChangeCall(t.name, t.input)), text: took.text };
}

/** Waits before another try for a fire whose row was not written yet (its delivery still running). */
const RETRY_MS = [3_000, 15_000];

async function record(fire: FireRow, answer: 'ack' | 'words', sessionId: string): Promise<void> {
  try {
    const { getCronService } = await import('../../web/routes/cron.js');
    const service = getCronService();
    if (!service) return;
    let wrote = await service.recordFireAnswer(fire.jobId, fire, answer, fire.noted);
    // A turn that ended within moments of its delivery may come before the fire's own row is written
    // (the delivery runs outside the store's lock and its row is appended after it).
    for (const ms of RETRY_MS) {
      if (wrote !== 'no-row') break;
      await new Promise((r) => setTimeout(r, ms).unref?.());
      wrote = await service.recordFireAnswer(fire.jobId, fire, answer, fire.noted);
    }
    log.cron.info('trigger fire answered', { jobId: fire.jobId, seq: fire.seq, sessionId, answer, wrote });
  } catch (err) {
    log.cron.warn('trigger fire answer not recorded', { jobId: fire.jobId, error: err instanceof Error ? err.message : String(err) });
  }
}

type StreamBuffer = { turnTookAndDid(sessionId: string): TurnTook | undefined };
let buffer: StreamBuffer | null = null;

/** One bus event. Exported for tests; the promise settles once its work is done. */
export async function onTriggerAnswerEvent(event: BusEvent): Promise<void> {
  if (event.late || event.name !== EventNames.SESSION_RESULT) return;
  const d = eventData<'session:result'>(event);
  // Not the turn's end yet (its team or a background command still runs), or it failed or stopped.
  if (!d.sessionId || intermediateResult(d) || d.isError || d.interrupted || d.processDied) return;
  // Read now, in the result's tick, before anything awaits: the next turn's first data replaces these blocks.
  const turn = fireTurnOf(buffer?.turnTookAndDid(d.sessionId));
  if (!turn) return;
  // Walnut's own quiet turn (an idle compaction) answers no fire. Loaded here: trigger-events.ts
  // imports this module, and the session modules stay out of its imports.
  const [{ isQuietTurn }, { isAckOnly }] = await Promise.all([import('../sessions/quiet-turn.js'), import('../sessions/ack-on-person.js')]);
  if (isQuietTurn(d.sessionId)) return;
  // Everything the turn wrote on its main lane, not only its last message: words to anyone, then the
  // ack line, is an answer in words.
  const said = turn.text?.trim() ? turn.text : turnAnswer(d);
  const answer = isAckOnly(said) && isAckOnly(turnAnswer(d)) && !turn.changed ? 'ack' : 'words';
  for (const fire of turn.fires) {
    fireRows.forEach((r, id) => { if (r === fire) fireRows.delete(id); });
    await record(fire, answer, d.sessionId);
  }
}

const SUBSCRIBER = 'trigger-answers';

export async function startTriggerAnswerWatch(): Promise<{ stop: () => void }> {
  buffer = (await import('../../web/session-stream-buffer.js')).sessionStreamBuffer;
  const { listOps } = await import('../../ops/index.js');
  readonlyOps = new Set(listOps().filter((op) => op.tags.readonly).map((op) => op.name));
  bus.subscribe(SUBSCRIBER, (event) => { void onTriggerAnswerEvent(event); }, { global: true, interest: [EventNames.SESSION_RESULT] });
  return { stop: () => bus.unsubscribe(SUBSCRIBER) };
}

/** Test seams. */
export function _setStreamBufferForTest(b: StreamBuffer | null): void { buffer = b; }
export function _setReadonlyOpsForTest(names: Iterable<string>): void { readonlyOps = new Set(names); }
export function _clearTriggerAnswersForTest(): void { fireRows.clear(); notedFires.clear(); }
