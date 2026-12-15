/**
 * The transcript the readers of a session's last words read when its turn ends (the request watch's
 * notice, the report's phase, the turn-end ask: session-request-notify.ts readLastTurn and
 * readLastTurnWroteWords; the reply language check: reply-language-stop.ts; an approval's asker:
 * approvals/asker-context.ts). Each reads only the end of the tail projection (the last turn, the row
 * that opened it, the reply said before it), and each built the projection itself from the history
 * tail reader's 4 MB window: four readers of one turn end parsed it four times at once
 * (2026-12-15 02:02Z, the Mac: the request watch grew the server 322 MB on one phase change of a task
 * whose session's transcript is 24 MB; tests/core/sessions/last-turn-allocation.test.ts measures it).
 *
 *   short   the projection is built from the transcript's last TURN_END_SHORT_BYTES first; the 4 MB
 *           tail is read only when that read was cut, holds fewer messages than the projection keeps,
 *           and its rows do not hold what the readers read (endHeld)
 *   shared  one build per session in flight, joined by a reader that asks while it runs when it began
 *           no earlier than the reader accepts (`notBefore`: by default the session's latest turn end,
 *           so it holds that turn's rows) and less than JOIN_MS ago; a build that answered is not kept,
 *           and one that failed is not joined. Each reader gets its own copy of the rows.
 *
 * A reader's own deadline stays its own: a build that runs out of one reader's time keeps running for
 * the others, and nothing builds a second copy beside it.
 */
import type { SessionTranscript } from '../session-projection.js';
import { latestEnd } from './turn-ends.js';

/** The tail read first: a turn's last rows are nearly always within it (a late end's turn read, org/turn-lines-durable.ts, starts with it too). */
export const TURN_END_SHORT_BYTES = 512 * 1024;
/** A build in flight longer than this is not joined (a host that hangs): the reader builds anew. */
export const JOIN_MS = 20_000;
/**
 * Rows at the start of a short read that its edge may have cut (a line split, a fold that needs the
 * row before): what such a read is trusted with lies past them. One margin for every short read here
 * and in org/turn-lines-durable.ts.
 */
export const EDGE_ROWS = 4;

/** A message the CLI writes when he stops a turn: no message of his, it opens no turn. */
export const INTERRUPT_MARKER = /^\[Request interrupted/;

type Row = { role: string; text: string; kind?: string };
/** His message that opens a turn (not an interrupt marker). */
export const opensTurnRow = (m: Row): boolean => m.role === 'user' && !INTERRUPT_MARKER.test(m.text.trim());
/** A reply that said words (no tool or thinking row). */
export const saidRow = (m: Row): boolean => m.role === 'assistant' && !m.kind && !!m.text.trim();

/**
 * Whether rows read from a short tail hold everything the last-words readers read: the message that
 * opened the last turn, and a reply said before it (the words a turn that said nothing falls back to),
 * both past the EDGE_ROWS the read's edge may cut. Rows that hold them answer every reader as the 4 MB
 * tail does: they are its newest rows, and no reader looks further back than that reply. Pure.
 */
export function endHeld(rows: readonly Row[]): boolean {
  let i = rows.length - 1;
  while (i >= 0 && !opensTurnRow(rows[i]!)) i--;
  for (i -= 1; i >= EDGE_ROWS; i--) if (saidRow(rows[i]!)) return true;
  return false;
}

interface Shared { startedAt: number; read: Promise<SessionTranscript> }
const shared = new Map<string, Shared>();
const SESSIONS_MAX = 100;

type Build = (sessionId: string, opts: { tailBytes?: number; onHistory?: (shape: { messages: number; windowed: boolean; tail: number }) => void }) => Promise<SessionTranscript>;
/** Tests only: what a build does in the place of the projection builder (null: the builder), and every build in flight forgotten. */
let buildForTesting: Build | null = null;
export function _setTurnEndBuildForTesting(build: Build | null): void { buildForTesting = build; shared.clear(); }

async function build(sessionId: string): Promise<SessionTranscript> {
  const make: Build = buildForTesting ?? (async (sid, opts) => (await import('../session-projection.js')).buildSessionTranscript(sid, opts));
  let shape: { messages: number; tail: number } | undefined;
  const near = await make(sessionId, { tailBytes: TURN_END_SHORT_BYTES, onHistory: (s) => { shape = s; } });
  // Not truncated: the whole history was read (a transcript inside the short tail). More messages than
  // the projection keeps (past the edge): its rows are the very rows the wide read keeps.
  const capped = !!shape && shape.messages >= shape.tail + EDGE_ROWS;
  return !near.truncated || capped || endHeld(near.messages) ? near : make(sessionId, {});
}

/** A reader's own copy: its rows are its own to change. */
const copyOf = (t: SessionTranscript): SessionTranscript => ({ ...t, messages: t.messages.slice() });

/**
 * The session's tail projection for a reader of its last turn (see the header): rejects as the
 * projection builder does, so each reader keeps its own fallback. `notBefore`: the earliest start of a
 * build in flight the reader takes (default: the session's latest turn end). A reader that runs before
 * the turn end is noted or in the middle of a turn (the Stop check, an approval's asker) passes now:
 * a build begun for the turn before is never its answer.
 */
export function turnEndTranscript(sessionId: string, opts: { notBefore?: number } = {}): Promise<SessionTranscript> {
  const now = Date.now();
  const was = shared.get(sessionId);
  const floor = Math.max(latestEnd(sessionId, null) ?? -Infinity, opts.notBefore ?? -Infinity);
  if (was && was.startedAt >= floor && now - was.startedAt < JOIN_MS) return was.read.then(copyOf);
  const me: Shared = { startedAt: now, read: build(sessionId) };
  shared.delete(sessionId);
  shared.set(sessionId, me);
  while (shared.size > SESSIONS_MAX) shared.delete(shared.keys().next().value!);
  // Gone once it settles: its rows are never kept beside the projection's own caches.
  const forget = () => { if (shared.get(sessionId) === me) shared.delete(sessionId); };
  me.read.then(forget, forget);
  return me.read.then(copyOf);
}
