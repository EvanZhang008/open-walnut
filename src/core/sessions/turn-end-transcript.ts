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
 *           no earlier than the reader accepts (the session's latest turn end, and the reader's own
 *           `notBefore`; neither known: never) and less than JOIN_MS ago; a build that answered is not
 *           kept, and one that failed is not joined. Each reader gets its own copy of the rows.
 *
 * A reader's own deadline stays its own: a build that runs out of one reader's time keeps running for
 * the others, and nothing builds a second copy beside it.
 *
 * The thread answers (org/thread-answers.ts rowsSinceRead, 1.5 s after each turn's result) read their
 * pages here too (answerPage): the newest from the same short tail, an older one in bounded windows that
 * stop at the turn its rows begin in. They never join the shared build: its rows are the slim tail, and
 * it is gone once it answered, long before they read.
 */
import type { BuildTranscriptOptions, SessionTranscript } from '../session-projection.js';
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

type Row = { role: string; text: string; kind?: string; opensTurn?: true; afterStop?: true; wholeAgain?: true };
/** His message that opens a turn (not an interrupt marker). */
export const opensTurnRow = (m: Row): boolean => m.role === 'user' && !INTERRUPT_MARKER.test(m.text.trim());
/** A reply that said words (no tool or thinking row). */
export const saidRow = (m: Row): boolean => m.role === 'assistant' && !m.kind && !!m.text.trim();

/**
 * What a turn's rows said at its end: its last message, after each reply it had ended on before a Stop hook's
 * note sent it on (`afterStop`): that reply stays the answer, and the last message only adds to it. An older note
 * asked for the whole reply again (`wholeAgain`): the last message is the answer alone. A turn that said nothing
 * more (a wake that only ran tools) leaves what was said before it.
 */
export function saidAtEnd(rows: readonly Row[]): string[] {
  let kept: string[] = [];
  let earlier: string[] = [];
  let last = '';
  for (const m of rows) {
    if (m.opensTurn) {
      const said = last ? [...kept, last] : kept;
      if (said.length) earlier = said;
      kept = m.afterStop && !m.wholeAgain ? said : [];
      last = '';
    }
    if (saidRow(m)) last = m.text;
  }
  const said = last ? [...kept, last] : kept;
  return said.length ? said : earlier;
}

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

type Build = (sessionId: string, opts: { tailBytes?: number; onHistory?: (shape: { messages: number; tail: number }) => void }) => Promise<SessionTranscript>;
/** Tests only: what a build does in the place of the projection builder (null: the builder), and every build in flight forgotten. */
let buildForTesting: Build | null = null;
export function _setTurnEndBuildForTesting(build: Build | null): void { buildForTesting = build; shared.clear(); }

/** What a reader reads of the rows: `turn`, the last turn and the reply before it (endHeld); `last`, only the last row. */
export type TurnEndNeed = 'turn' | 'last';

async function build(sessionId: string, need: TurnEndNeed): Promise<SessionTranscript> {
  const make: Build = buildForTesting ?? (async (sid, opts) => (await import('../session-projection.js')).buildSessionTranscript(sid, opts));
  let shape: { messages: number; tail: number } | undefined;
  const near = await make(sessionId, { tailBytes: TURN_END_SHORT_BYTES, onHistory: (s) => { shape = s; } });
  // Not truncated: the whole history was read (a transcript inside the short tail). More messages than
  // the projection keeps (past the edge): its rows are the very rows the wide read keeps.
  const capped = !!shape && shape.messages >= shape.tail + EDGE_ROWS;
  // The last row: any short read that holds a row holds it.
  const held = need === 'last' ? near.messages.length > 0 : endHeld(near.messages);
  return !near.truncated || capped || held ? near : make(sessionId, {});
}

/** A reader's own copy: its rows are its own to change. */
const copyOf = (t: SessionTranscript): SessionTranscript => ({ ...t, messages: t.messages.slice() });

/**
 * The session's tail projection for a reader of its last turn (see the header): rejects as the
 * projection builder does, so each reader keeps its own fallback.
 *
 * `notBefore`: the earliest start of a build in flight the reader takes, no earlier than the session's
 * latest turn end. A reader in the middle of a turn, or before its end is noted (the Stop check, an
 * approval's asker, a phase edge from task_update), passes now; a turn edge passes when its turn ended.
 * Without it the floor is the latest end alone, and a session with none noted (a chat lane, an embedded
 * or taskless session: their triage notes no end) never joins: a build begun earlier in the same turn
 * holds none of the rows written since.
 *
 * `need: 'last'`: only the last row (the Stop check's final reply): the short read answers whenever it
 * holds a row. Such a build is shared only with readers that need no more.
 */
export function turnEndTranscript(sessionId: string, opts: { notBefore?: number; need?: TurnEndNeed } = {}): Promise<SessionTranscript> {
  const now = Date.now();
  const need = opts.need ?? 'turn';
  const ended = latestEnd(sessionId, null);
  const floor = ended === undefined && opts.notBefore === undefined ? Infinity : Math.max(ended ?? -Infinity, opts.notBefore ?? -Infinity);
  const joinable = (w: Shared | undefined): w is Shared => !!w && w.startedAt >= floor && now - w.startedAt < JOIN_MS;
  // A reader of the last row takes a whole-turn build too; one of the turn only a whole-turn one.
  const was = [shared.get(sessionId), need === 'last' ? shared.get(lastKey(sessionId)) : undefined].find(joinable);
  if (was) return was.read.then(copyOf);
  const key = need === 'last' ? lastKey(sessionId) : sessionId;
  const me: Shared = { startedAt: now, read: build(sessionId, need) };
  shared.delete(key);
  shared.set(key, me);
  while (shared.size > SESSIONS_MAX) shared.delete(shared.keys().next().value!);
  // Gone once it settles: its rows are never kept beside the projection's own caches.
  const forget = () => { if (shared.get(key) === me) shared.delete(key); };
  me.read.then(forget, forget);
  return me.read.then(copyOf);
}

const lastKey = (sessionId: string): string => `last|${sessionId}`;

/**
 * One page of the thread answers' read of a chat from `since` (org/thread-answers.ts rowsSinceRead):
 * rows whole up to the live budget (`live`), the lines Walnut took out of a reply (`rich`), each row's
 * chat message (`ids`), back to `since` or 200 rows a reader sees; an older page ends at `before`
 * (and `beforeId`'s place). Rejects as the projection builder does.
 *
 * 2026-12-15 03:19Z, the Mac: `org-thread-answers<session:result +369 MB in 498 ms`. The newest page
 * was built from the 4 MB tail window, and each older page stretched back to 200 visible rows: the
 * whole file under the full read's ceiling, else up to four 4 MB windows, parsed whole. The answers
 * need only the rows from `since` on and the start of the turn they begin in (`reach`):
 *
 *   newest  the last TURN_END_SHORT_BYTES first. Its page is the wide read's when the whole history was
 *           read or its rows begin past the read's edge, and it serves when it holds that turn's start.
 *           Else its rows past the edge are the page (paging on from there reads the rest in windows);
 *           only a short read with no such rows, or one that reaches `since` without the turn's start,
 *           is read again from the 4 MB tail, as before.
 *   older   windows only, stopped once they hold that turn's start (session-history-pages.ts).
 */
export async function answerPage(sessionId: string, opts: { since: string; before?: string; beforeId?: string }): Promise<SessionTranscript> {
  const { buildSessionTranscript } = await import('../session-projection.js');
  // `lean`: the answers read the rows' words only; an older window on another host crosses the link
  // without tool arguments, results or whole thinking (sessions/history-lean-rows.ts).
  const page: BuildTranscriptOptions = { live: true, rich: true, visible: 200, since: opts.since, ids: true, lean: true };
  if (opts.before !== undefined) {
    return buildSessionTranscript(sessionId, { ...page, reach: opts.since, before: opts.before, ...(opts.beforeId !== undefined ? { beforeId: opts.beforeId } : {}) });
  }
  let shape: { start?: number; reached?: boolean } | undefined;
  const near = await buildSessionTranscript(sessionId, { ...page, reach: opts.since, tailBytes: TURN_END_SHORT_BYTES, onHistory: (s) => { shape = s; } });
  // A builder that tells nothing of its read (a test's) answers as it is.
  if (!near.truncated || !shape || (shape.start ?? 0) >= EDGE_ROWS || shape.reached) return near;
  const from = pastEdge(near.messages);
  const rows = from < 0 ? [] : near.messages.slice(from);
  if (rows.length && rows[0]!.timestamp > opts.since) {
    // Its rows start later than the read's: what the builder said of reaching `since` is not theirs.
    const out: SessionTranscript = { ...near, messages: rows };
    delete out.sinceReached;
    return out;
  }
  return buildSessionTranscript(sessionId, page);
}

/**
 * Where a short read's rows begin past its edge: the first row of the history message after the first
 * EDGE_ROWS (the rows of one message share its id), so a page before it holds that cut message whole.
 * -1 when they do not reach past it, or a row names no message.
 */
function pastEdge(rows: readonly { msgId?: string }[]): number {
  let seen = 0;
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i]!.msgId;
    if (id === undefined) return -1;
    if (i > 0 && id === rows[i - 1]!.msgId) continue;
    if (seen++ === EDGE_ROWS) return i;
  }
  return -1;
}
