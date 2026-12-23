/**
 * What the check before a turn's end (the Stop hook, reply-card-stop.ts) leaves for the turn's end
 * (reply-card.ts applyReplyCards): the lines it read and the decisions it wrote, and the check still
 * running, which the turn's end waits a moment for. Moved out of reply-card.ts to keep it under 500 lines.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { CHECK_WAIT_MS, STOP_WRITE_WAIT_MS } from './reply-card-wait.js';
import type { LineRefusal } from './reply-card-told.js';
import type { SaidRefusal } from './thread-requests-said.js';

/**
 * The lines a session's reply held when its turn end was checked (the Stop hook, reply-card-stop.ts),
 * kept until the turn ends: the words it adds after being sent back are the turn's last message, and
 * the lines of the reply before them still count. `asked`: the decision lines already written then.
 * `refused`: the decision lines the store refused then, with why, by needsKey: when the check gave up
 * before its answer (the Stop hook had stopped waiting), the session never heard them, so the turn's
 * end names them in its refused list and writes none of them a second time. `said`: the places its
 * written lines named that the store refused (threads_reply_said): the turn's end writes those lines
 * no more, so it tells these, whether or not the check's answer reached the session. `early`: the
 * threads whose decision was stored while the held turn went on, and when (reply-held-decision.ts).
 */
const held = new Map<string, { at: number; cards: CardTag[]; asked: Set<string>; refused: Map<string, LineRefusal>; said: SaidRefusal[]; early: Map<string, string>; turn?: { gaveUp?: boolean } }>();
const HELD_MS = 60 * 60_000;
const HELD_MAX = 500;

/**
 * The check still running for a session (reply-card-stop.ts): it goes on after its three seconds ran
 * out, and may still be writing a decision line. The turn's end waits a moment for it; while it is
 * writing a line (`writing`, by needsKey or closeKey: a decision's whole-card read takes up to
 * card-whole.ts WHOLE_CAP_MS) it waits for that write, up to STOP_WRITE_WAIT_MS. Then it forgets the
 * check: a write the check has not begun is never begun (stopCheckLive), and a line still being
 * written then is not written a second time.
 */
const checking = new Map<string, { turn: object; run: Promise<unknown>; writing: Set<string> }>();
export { STOP_WRITE_WAIT_MS };

export function noteStopCheck(sessionId: string, turn: object, run: Promise<unknown>): void {
  checking.set(sessionId, { turn, run, writing: new Set() });
  void run.then(() => {}, () => {}).then(() => { if (checking.get(sessionId)?.turn === turn) checking.delete(sessionId); });
}

/** Whether the turn's end still waits for this check: one it forgot writes nothing more. */
export function stopCheckLive(sessionId: string, turn: object): boolean {
  return checking.get(sessionId)?.turn === turn;
}

/** The check begins (`on`) or ends writing one line. */
export function noteStopWrite(sessionId: string, turn: object, key: string, on: boolean): void {
  const cur = checking.get(sessionId);
  if (cur?.turn !== turn) return;
  if (on) cur.writing.add(key); else cur.writing.delete(key);
}

/** Waits for the check as above; answers the lines it was still writing when the wait ended (none: it finished). */
export async function stopCheckDone(sessionId: string): Promise<Set<string>> {
  const cur = checking.get(sessionId);
  if (!cur) return new Set();
  const done = cur.run.then(() => true, () => true);
  const within = (ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([done, new Promise<false>((r) => { timer = setTimeout(() => r(false), ms); timer.unref?.(); })]).finally(() => { if (timer) clearTimeout(timer); });
  };
  let finished = await within(CHECK_WAIT_MS);
  if (!finished && cur.writing.size) finished = await within(STOP_WRITE_WAIT_MS);
  const still = finished ? new Set<string>() : new Set(cur.writing);
  if (checking.get(sessionId)?.turn === cur.turn) checking.delete(sessionId);
  return still;
}

/** `turn`: the check that holds them (reply-card-stop.ts); one the turn's end no longer waits for holds nothing. */
export function holdCards(sessionId: string, cards: readonly CardTag[], asked: Iterable<string> = [], now = Date.now(), turn?: object, refused: ReadonlyMap<string, LineRefusal> = new Map(), said: readonly SaidRefusal[] = []): void {
  if (turn && checking.get(sessionId)?.turn !== turn) return;
  held.delete(sessionId);
  held.set(sessionId, { at: now, cards: [...cards], asked: new Set(asked), refused: new Map(refused), said: [...said], early: new Map(), ...(turn ? { turn: turn as { gaveUp?: boolean } } : {}) });
  if (held.size > HELD_MAX) held.delete(held.keys().next().value!);
}

/**
 * A decision line of the held reply is written while the turn goes on (at `at`): the turn's end writes it no second
 * time. Noted before the write, which may outlast its place in the queue; answers what takes the note back when
 * nothing was written. `said`: where the write puts the places the store refused, for the turn's end to tell.
 */
export function noteAskedEarly(sessionId: string, thread: string, key: string, at: string): { said: SaidRefusal[]; undo: () => void } {
  const h = held.get(sessionId);
  h?.asked.add(key);
  h?.early.set(thread, at);
  return { said: h?.said ?? [], undo: () => { h?.asked.delete(key); h?.early.delete(thread); } };
}

/** Whether a check before the turn's end left lines for this session, or is still reading them. */
export function holdsCards(sessionId: string): boolean {
  return held.has(sessionId) || checking.has(sessionId);
}

/** What the check left: its lines, the decisions it wrote, (only when its answer never reached the session) the ones it refused, and the places it was refused. */
export function takeHeld(sessionId: string, now: number): { cards: CardTag[]; asked: Set<string>; refused: Map<string, LineRefusal>; said: SaidRefusal[]; early: Map<string, string> } {
  const h = held.get(sessionId);
  held.delete(sessionId);
  if (!h || now - h.at > HELD_MS) return { cards: [], asked: new Set(), refused: new Map(), said: [], early: new Map() };
  return { cards: h.cards, asked: h.asked, refused: h.turn?.gaveUp ? h.refused : new Map(), said: h.said, early: h.early };
}

/** Tests only: forget every held line and check. */
export function clearHeld(): void {
  held.clear();
  checking.clear();
}
