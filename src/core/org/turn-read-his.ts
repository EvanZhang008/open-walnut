/**
 * Which of his messages the turn that ends now read (docs/reference/threads.md, "A turn answers what it read"): what its
 * lines may take to a thread and what its words may answer.
 *
 * A turn's span of time (after what the last end read, up to its own end) names them while the leader hears every end as it
 * happens. It does not when several turns ended while the leader's link was down: the end written first then spans them all,
 * so one reply took the messages of every turn before it to its own thread and stood as the answer to each, and the turns
 * that had answered them found nothing to file under. So where the span may hold more than this turn, the
 * messages it read are named (ReplyTurn.read), each by the best record there is of it:
 *
 *   1. the session's transcript: his line is a row of this turn, or of another one;
 *   2. the order the leader heard things in: his line was taken after the end before this one and before this end;
 *   3. an end known between his message and this one: a turn that said something ended after he wrote, so whose it is cannot
 *      be told, and it is not this turn's. (One that failed or said nothing answered him nothing: the next one that speaks does.) A message left so stands unanswered, which he can see; one called answered by words
 *      about something else he cannot.
 *
 * With none of these the span is one turn, as it always read. A transcript is read only when 2 does not name every message.
 */
import type { ThreadMessage } from './thread-message-types.js';
import type { OrgThread } from './thread-types.js';
import type { ReplyTurn } from './thread-mark-types.js';
import { rowHolds, rowMatches, type AnswerRow } from './thread-row-words.js';
import { ROW_AFTER_MS, ROW_BEFORE_MS } from './thread-answer-rows.js';
import { answeringEnds, SAME_END_MS } from '../sessions/turn-ends.js';
import { log } from '../../logging/index.js';

/** A line sent into the session, as its transcript has it. */
export type HisRow = AnswerRow;
/** The lines sent into the session as its transcript has them: those of this turn (`own`), and those of the turns around it. */
export interface HisRows { own: readonly HisRow[]; other: readonly HisRow[] }

/** What is known of the turn beside its span. */
export interface TurnEvidence {
  /** Its transcript's lines; null: not read, or this turn is not found in it. */
  rows: HisRows | null;
  /** The queue rows its CLI took since the end before this one (providers/lines-taken-since.ts takenByTurn). */
  taken: ReadonlySet<string>;
  /** The ends known of the session that said something (ms), this one's included. */
  ends: readonly number[];
  /** A newer end was written before this one: where its span starts is not known. */
  outrun?: boolean;
}

const rowIds = (m: Pick<ThreadMessage, 'key' | 'delivery'>): string[] => [m.key, m.delivery?.queued].filter((x): x is string => !!x);

/**
 * His messages this turn may have read: sent to its session by its end and not still in line, and either in its span or held
 * as chat from before it (no end placed them yet). Oldest first. Pure.
 */
export function mayHaveRead(threads: readonly OrgThread[], turn: ReplyTurn): ThreadMessage[] {
  if (turn.queuedAll) return [];
  const from = new Date(Date.parse(turn.upTo) - ROW_AFTER_MS).toISOString();
  return threads.filter((t) => !t.movedTo && !t.mergedInto).flatMap((t) => t.messages.filter((m) => m.sid === turn.sid && m.via !== 'letter' && m.at <= turn.upTo
    && (m.at > (turn.after ?? from) || (!!t.chatOnly && m.at > from)) && !turn.queued?.includes(m.id))).sort((a, b) => a.at.localeCompare(b.at));
}

/** Whether what is known without the transcript already names every one of `his` as this turn's. Pure. */
export const allTaken = (his: readonly ThreadMessage[], taken: ReadonlySet<string>): boolean => his.every((m) => rowIds(m).some((id) => taken.has(id)));

/** How far before his message its row may be dated: the two are dated by two machines. A row that far before is his only where none after it is. */
const CLOCK_SLACK_MS = 2_000;

/**
 * Whether each of `his` is in a row of this turn (true), of another (false), or none is found for it (undefined). By its words:
 * the row nearest his message in time that he can have sent as it, each such row once, so words sent twice are two rows; else a
 * row that holds it beside others sent together, which serves each of them. Nearest, not first: the same words sent a second
 * before, in the turn before, are that turn's row, and taken first they left this turn's own message unanswered. Pure.
 */
function placedIn(his: readonly ThreadMessage[], rows: HisRows): Map<string, boolean> {
  const all = [...rows.own.map((row) => ({ row, own: true })), ...rows.other.map((row) => ({ row, own: false }))].sort((a, b) => a.row.timestamp.localeCompare(b.row.timestamp));
  const out = new Map<string, boolean>(), used = new Set<HisRow>();
  for (const m of his) {
    const at = Date.parse(m.at);
    const gap = (x: (typeof all)[number]) => Math.abs(Date.parse(x.row.timestamp) - at);
    const nearest = (hits: typeof all) => hits.filter((x) => Date.parse(x.row.timestamp) >= at - CLOCK_SLACK_MS).reduce<(typeof all)[number] | undefined>((best, x) => (!best || gap(x) < gap(best) ? x : best), undefined)
      ?? hits.filter((x) => Date.parse(x.row.timestamp) >= at - ROW_BEFORE_MS).at(-1);
    const own = nearest(all.filter((x) => !used.has(x.row) && rowMatches(x.row, m)));
    const hit = own ?? nearest(all.filter((x) => rowHolds(x.row, m)));
    if (own) used.add(own.row);
    if (hit) out.set(m.id, hit.own);
  }
  return out;
}

/** `turn` with the messages of his it read named, where its span alone does not say (see the header); `turn` itself where it does. Pure. */
export function namedTurn(turn: ReplyTurn, his: readonly ThreadMessage[], known: TurnEvidence): ReplyTurn {
  if (!his.length) return known.outrun ? { ...turn, read: [] } : turn;
  const end = Date.parse(turn.upTo);
  const placed = known.rows ? placedIn(his, known.rows) : new Map<string, boolean>();
  const endedSince = (m: ThreadMessage): boolean => known.ends.some((e) => e > Date.parse(m.at) && end - e >= SAME_END_MS);
  const read = his.filter((m) => placed.get(m.id) ?? (rowIds(m).some((id) => known.taken.has(id)) || (!known.outrun && !endedSince(m))));
  const inSpan = !known.outrun && his.every((m) => !turn.after || m.at > turn.after);
  return read.length === his.length && inSpan ? turn : { ...turn, read: read.map((m) => m.id) };
}

/** The end whose turn is asked about: its own words and message ids, and for one heard late its transcript's lines, read with it (turn-lines-durable.ts lateTurnMessages). */
export interface EndAsked { taskId: string; trace?: string; record?: Parameters<typeof answeringEnds>[1]; words?: string; replyIds?: readonly string[]; his?: HisRows | null; outrun?: boolean }

/** `turn` with the messages of his it read named where its span may hold more (namedTurn). Never throws: what cannot be read leaves the turn as it was. */
export async function turnReadOf(turn: ReplyTurn, end: EndAsked): Promise<ReplyTurn> {
  try {
    const [{ readThreads }, { takenByTurn }] = await Promise.all([import('./threads-store.js'), import('../../providers/lines-taken-since.js')]);
    // Behind a newer end's, the mark its span starts at is that end's.
    const { after, ...rest } = turn, own: ReplyTurn = end.outrun ? rest : { ...rest, ...(after ? { after } : {}) };
    const his = mayHaveRead((await readThreads(end.taskId)).threads, own), taken = takenByTurn(turn.sid, end.trace);
    let rows = end.his ?? null;
    if (!rows && end.his === undefined && his.length && !allTaken(his, taken)) {
      const { hisRowsAtEnd } = await import('./turn-lines-durable.js');
      rows = await hisRowsAtEnd(turn.sid, { ...(end.replyIds ? { ids: end.replyIds } : {}), ...(end.words ? { words: end.words } : {}), untilMs: Date.parse(turn.upTo) });
      log.task.info('reply turn: which of his messages it read, from its transcript', { taskId: end.taskId, sessionId: turn.sid, his: his.length, found: !!rows });
    }
    const named = namedTurn(own, his, { rows, taken, ends: answeringEnds(turn.sid, end.record), ...(end.outrun ? { outrun: true } : {}) });
    if (named.read) log.task.info('reply turn: his messages in its span that another turn read, or whose turn cannot be told', { taskId: end.taskId, sessionId: turn.sid, read: named.read, left: his.filter((m) => !named.read!.includes(m.id)).map((m) => m.id).slice(-20), ...(end.outrun ? { outrun: true } : {}) });
    return named;
  } catch (err) {
    log.task.warn('reply turn: which of his messages it read is not known', { taskId: end.taskId, sessionId: turn.sid, error: err instanceof Error ? err.message : String(err) });
    return turn;
  }
}
