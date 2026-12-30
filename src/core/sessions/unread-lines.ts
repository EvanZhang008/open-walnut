/**
 * The lines the old session of a switch or a move had in its input and never read. A line written into
 * a live CLI waits in that process's own queue, which ends with it. Walnut's queue keeps its own rows
 * until the CLI took them, but a host writes some lines itself (a task_send between two sessions of that
 * host, a trigger's fire, the phone's words by the host's direct path): those are on no queue, so once
 * the CLI is stopped only its transcript says they came. Read there once the stop is confirmed, they join
 * the switch's rows (its transit), and go where those go: to the new session, or back when it fails.
 *
 * Judged from the CLI's own log of its input (`queue-operation`), never from the parsed history's
 * `queued`: that is a display flag, gone once anything is written after the line, such as the marker a
 * stopped turn leaves.
 *
 * 2026-12-30: a message written 0.3 s before a move stopped the old CLI was answered "queued" and
 * reached neither session.
 */
import { createHash } from 'node:crypto';
import type { EngineSwitchState, SessionRecord } from '../types.js';
import type { QueuedMessage } from '../session-queue-store.js';
import { log } from '../../logging/index.js';
import { queuedCommandText } from '../history-parse.js';
import { typedUserText } from '../../lib/history-injected-banner.js';
import { transcriptSentBy } from './transcript-sent-by.js';
import { isSwitchStop } from './switch-stop.js';

interface RawLine {
  type?: string; timestamp?: string; operation?: string; content?: unknown;
  message?: { content?: unknown };
  attachment?: { type?: string; prompt?: unknown };
}
/** `raw`: the line as it was written, which a row of Walnut's own queue is found by; `text`: what is sent again. */
export interface UnreadLine { at: string; raw: string; text: string; sentBy: 'person' | 'agent' }

/** How much of the transcript's end is read: what waits in a CLI's input is among its newest lines. */
const TAIL_BYTES = 4 * 1024 * 1024;
/** The switch's time is this server's clock, the transcript's its host's. */
const CLOCK_SLACK_MS = 5_000;

const textOf = (content: unknown): string => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((b) => ((b as { type?: string })?.type === 'text' ? String((b as { text?: unknown }).text ?? '') : '')).filter(Boolean).join('\n') : '');
/** Whether `inside` is `text`, or whole lines of it: one line of the transcript joins several sends. */
const holds = (text: string, inside: string): boolean => !!inside.trim() && `\n${text.trim()}\n`.includes(`\n${inside.trim()}\n`);

/**
 * The lines the CLI logged as queued and never gave to the model, oldest first: their words are in no
 * later prompt, and no turn began on them. Not one from before `after` (a person's Stop dropped it), nor
 * one the CLI's input had moved past (a later one was read): the process it waited in ended long ago. One
 * the CLI was told to drop counts only when that was at `cutAt` or later: the switch dropped it with the
 * turn it stopped. `lost`: how many had no words to send again (a picture's line is logged without any).
 */
export function unreadLines(lines: readonly RawLine[], o: { after?: number; cutAt?: number } = {}): { lines: UnreadLine[]; lost: number } {
  const prompts: Array<{ at: number; text: string }> = [];
  lines.forEach((l, at) => {
    const text = l.type === 'user' ? textOf(l.message?.content) : l.type === 'attachment' && l.attachment?.type === 'queued_command' ? queuedCommandText(l.attachment.prompt) ?? '' : '';
    if (text) prompts.push({ at, text });
  });
  const waiting: Array<{ at: number; line: RawLine; read: boolean; dropped?: true }> = [];
  const named = new Set<number>();
  lines.forEach((l, at) => {
    if (l.type !== 'queue-operation' || l.operation !== 'enqueue') return;
    const words = textOf(l.content);
    const by = words ? prompts.filter((p) => p.at > at && holds(p.text, words)) : [];
    by.forEach((p) => named.add(p.at));
    waiting.push({ at, line: l, read: by.length > 0 });
  });
  // A dequeue names no line. Where the prompt after it is no queued line's words (a command is written in its own
  // form), the oldest one still unaccounted for was taken. With nothing written after it, the CLI ended on the way.
  lines.forEach((l, at) => {
    if (l.type !== 'queue-operation' || l.operation !== 'dequeue') return;
    const next = lines.findIndex((n, i) => i > at && (n.type === 'assistant' || (n.type === 'user' && !textOf(n.message?.content).startsWith('[Request interrupted'))));
    if (next < 0 || named.has(next)) return;
    const taken = waiting.find((w) => w.at < at && !w.read);
    if (taken) taken.read = true;
  });
  // Taken out of the queue unread. (One a running turn took is logged so too, and its words are in that turn's attachment.)
  lines.forEach((l, at) => {
    if (l.type !== 'queue-operation' || (l.operation !== 'remove' && l.operation !== 'popAll') || Date.parse(l.timestamp ?? '') >= (o.cutAt ?? Infinity)) return;
    const words = textOf(l.content).trim();
    const gone = waiting.filter((w) => w.at < at && !w.read && !w.dropped && (l.operation === 'popAll' || !words || textOf(w.line.content).trim() === words));
    for (const w of l.operation === 'popAll' ? gone : gone.slice(0, 1)) w.dropped = true;
  });
  const lastRead = waiting.reduce((n, w) => (w.read ? w.at : n), -1);
  const out: UnreadLine[] = [];
  let lost = 0;
  for (const w of waiting) {
    if (w.read || w.dropped || w.at < lastRead || !w.line.timestamp || Date.parse(w.line.timestamp) < (o.after ?? -Infinity)) continue;
    const text = textOf(w.line.content);
    if (!text.trim()) { lost++; continue; }
    const by = transcriptSentBy({ role: 'user', text });
    // The CLI's own (a background task's end): what ran is told by the move itself (left-running.ts).
    if (by === 'cli' || text.trimStart().startsWith('<task-notification>')) continue;
    // The notes Walnut put round a person's words are made anew for the next line.
    out.push({ at: w.line.timestamp, raw: text, text: by === 'person' ? typedUserText(text) || text : text, sentBy: by });
  }
  return { lines: out, lost };
}

/** The end of `old`'s transcript, line by line, from the host it ran on. */
async function transcriptTail(old: SessionRecord): Promise<RawLine[]> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const { isSafeForProjectEncoding, remoteJsonlPath } = await import('../session-file-reader.js');
  const { readHostOf } = await import('./session-row-owner.js');
  const host = readHostOf(old) ?? '__local__';
  const reader = new DaemonFileReader(host);
  let path = old.cwd && isSafeForProjectEncoding(old.cwd) ? remoteJsonlPath(old.claudeSessionId, old.cwd, host) : null;
  let stat = path ? await reader.stat(path) : null;
  if (!stat) {
    const { findTranscript } = await import('../transfer/daemon-transfer-client.js');
    const found = await findTranscript(host, old.claudeSessionId);
    path = found.kind === 'one' ? found.path : null;
    stat = path ? await reader.stat(path) : null;
  }
  const read = path && stat ? await reader.readFileRangeBuffer(path, Math.max(0, stat.size - TAIL_BYTES)) : null;
  if (!read) throw new Error('its transcript was not found');
  // Most sessions left nothing waiting and nothing queued near their end: then no line is parsed.
  if (!read.buf.includes('"enqueue"')) return [];
  return read.buf.toString('utf8').split('\n').flatMap((l) => {
    try { return l.trim() ? [JSON.parse(l) as RawLine] : []; } catch { return []; /* the cut first line, or a torn one */ }
  });
}

/** The rows of Walnut's own queue whose line is in `sessionId`'s CLI, read before a switch stops anything: that stop parks them, or gives them back. */
export async function rowsInCli(sessionId: string): Promise<QueuedMessage[]> {
  const { getStore } = await import('../session-queue-store.js');
  return ((await getStore().catch(() => null))?.queues[sessionId] ?? []).filter((r) => r.status === 'processing' || r.lineInDoubt);
}

/**
 * Put those lines of `old`, whose CLI is stopped, into switch `sw`'s transit, and answer the rows. A line
 * that carried rows of Walnut's own queue (`inCli`: what rowsInCli said before the stop) makes no second
 * one: such a row goes on under its own id when this switch's stop set it aside, and stays where it is when
 * it went back to its sender. Never throws: a transcript that cannot be read fails no switch.
 */
export async function takeUnreadLines(old: SessionRecord, sw: Pick<EngineSwitchState, 'id' | 'at' | 'turn_cut'>, inCli: readonly QueuedMessage[]): Promise<QueuedMessage[]> {
  const sid = old.claudeSessionId;
  const { engineCaps } = await import('../agents/engine-registry.js');
  if (engineCaps(old.engine).historySource === 'acp-journal') return [];
  try {
    const stops = [old.personStop?.at, old.stopRequest && !isSwitchStop(old.stopRequest) ? old.stopRequest.requestedAt : undefined].map((t) => Date.parse(t ?? '')).filter(Number.isFinite);
    const { lines, lost } = unreadLines(await transcriptTail(old), {
      ...(stops.length ? { after: Math.max(...stops) } : {}), ...(sw.turn_cut ? { cutAt: Date.parse(sw.at) - CLOCK_SLACK_MS } : {}),
    });
    if (lost) log.session.warn('engine switch: the old session never read a line that has no words to send again', { sessionId: sid, switchId: sw.id, lines: lost });
    if (!lines.length) return [];
    const { getStore } = await import('../session-queue-store.js');
    const { takeIntoTransit, adoptIntoTransit } = await import('../session-queue-transit.js');
    const { leaveParked } = await import('../queue-held-spans.js');
    const { STOP_PARKED_REASON } = await import('../relay-fates.js');
    const store = await getStore();
    const own = [...inCli, ...(store.queues[sid] ?? []), ...(store.transit?.[sw.id]?.rows ?? []), ...Object.values(store.cancelled?.[sid] ?? {}).flatMap((c) => c.rows)];
    const setAside = (r: QueuedMessage) => r.status === 'processing' || !!r.lineInDoubt || (r.status === 'parked' && r.parkedReason === STOP_PARKED_REASON && (r.parkedAt ?? '') >= sw.at);
    const back = await takeIntoTransit(sw.id, 'switch', sid, (r) => setAside(r) && lines.some((l) => holds(l.raw, r.message)), (r) => {
      if (r.status === 'parked') leaveParked(r);
      r.status = 'pending';
      delete r.lineUuid; delete r.lineTries; delete r.lineTracked; delete r.lineInDoubt; delete r.lineAt;
    });
    const made: QueuedMessage[] = lines.filter((l) => !own.some((r) => holds(l.raw, r.message))).map((l) => ({
      id: `qm-unread-${createHash('sha256').update(`${sid}\n${l.at}\n${l.raw}`).digest('hex').slice(0, 32)}`,
      sessionId: sid, message: l.text, status: 'pending', enqueuedAt: l.at, sentBy: l.sentBy,
    }));
    await adoptIntoTransit(sw.id, 'switch', sid, made);
    log.session.info('engine switch: lines the old session never read go on with the task', { sessionId: sid, switchId: sw.id, own: back.length, hostWritten: made.length });
    return [...back, ...made];
  } catch (err) {
    log.session.warn('engine switch: whether the old session left lines unread could not be read', { sessionId: sid, switchId: sw.id, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}
