/**
 * What the check before a turn's end (the Stop hook, reply-card-stop.ts) leaves for the turn's end
 * (reply-card.ts applyReplyCards): the lines it read, and the check still running, which the turn's
 * end waits a moment for.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { CHECK_WAIT_MS } from './reply-card-wait.js';
import type { SaidRefusal } from './thread-requests-said.js';

/**
 * The lines a session's reply held when its turn end was checked, kept until the turn ends: the words
 * it adds after being sent back are the turn's last message, and the lines of the reply before them
 * still count. Of the decisions stored while that turn went on (reply-held-decision.ts): `asked`, their
 * lines (needsKey), which the turn's end writes no second time; `early`, their threads and when; `said`,
 * the places those lines named that the store refused (threads_reply_said), for the turn's end to tell.
 */
const held = new Map<string, { at: number; cards: CardTag[]; asked: Set<string>; said: SaidRefusal[]; early: Map<string, string> }>();
const HELD_MS = 60 * 60_000;
const HELD_MAX = 500;

/** The check still running for a session: the turn's end waits a moment for it, then forgets it. */
const checking = new Map<string, { turn: object; run: Promise<unknown> }>();

export function noteStopCheck(sessionId: string, turn: object, run: Promise<unknown>): void {
  checking.set(sessionId, { turn, run });
  void run.then(() => {}, () => {}).then(() => { if (checking.get(sessionId)?.turn === turn) checking.delete(sessionId); });
}

/** Waits for the check as above. */
export async function stopCheckDone(sessionId: string): Promise<void> {
  const cur = checking.get(sessionId);
  if (!cur) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([cur.run.then(() => {}, () => {}), new Promise<void>((r) => { timer = setTimeout(r, CHECK_WAIT_MS); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
  if (checking.get(sessionId)?.turn === cur.turn) checking.delete(sessionId);
}

/** `turn`: the check that holds them (reply-card-stop.ts); one the turn's end no longer waits for holds nothing. */
export function holdCards(sessionId: string, cards: readonly CardTag[], now = Date.now(), turn?: object): void {
  if (turn && checking.get(sessionId)?.turn !== turn) return;
  held.delete(sessionId);
  held.set(sessionId, { at: now, cards: [...cards], asked: new Set(), said: [], early: new Map() });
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

/** The lines the check left, taken once. */
export function takeHeld(sessionId: string, now: number): { cards: CardTag[]; asked: Set<string>; said: SaidRefusal[]; early: Map<string, string> } {
  const h = held.get(sessionId);
  held.delete(sessionId);
  if (!h || now - h.at > HELD_MS) return { cards: [], asked: new Set(), said: [], early: new Map() };
  return { cards: h.cards, asked: h.asked, said: h.said, early: h.early };
}

/** Tests only: forget every held line and check. */
export function clearHeld(): void {
  held.clear();
  checking.clear();
}
