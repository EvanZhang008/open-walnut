/**
 * The threads a reply's card lines spoke for (org/reply-card.ts): the
 * status question after that turn does not ask about them again, which is the model pass the line
 * saves: one reply answers both the user and the thread.
 * Kept per task, in memory, as its last turn's end left it: the next turn's end replaces it, and a
 * thread the user wrote in since (a message newer than the one the line saw) is asked again. After a
 * restart nothing is kept and the question asks every thread once more, so nothing is lost.
 */
import { log } from '../../logging/index.js';

const TASKS_MAX = 500;
/** Per task: thread id -> its newest message's id ('' for none) that the line saw. */
const carded = new Map<string, Map<string, string>>();

/** Record what the turn that just ended spoke for (none: the record goes). */
export function noteCarded(taskId: string, threads: ReadonlyArray<{ id: string; upTo: string }>): void {
  carded.delete(taskId);
  if (!threads.length) return;
  carded.set(taskId, new Map(threads.map((t) => [t.id, t.upTo])));
  if (carded.size > TASKS_MAX) carded.delete(carded.keys().next().value!);
}

/** Of these threads, the ones a card line spoke for and that hold no message newer than it. Pure but for the record. */
export function cardedNow(taskId: string, threads: ReadonlyArray<{ id: string; messages: ReadonlyArray<{ id: string }> }>): Set<string> {
  const mine = carded.get(taskId);
  const out = new Set<string>();
  if (!mine) return out;
  for (const t of threads) {
    const upTo = mine.get(t.id);
    if (upTo !== undefined && (t.messages[t.messages.length - 1]?.id ?? '') === upTo) out.add(t.id);
  }
  return out;
}

/**
 * The write of a turn's card lines still on its way, per session. It starts in the step that arms
 * that turn's status question (session-hooks/builtins.ts, org/reply-card.ts turnEndedWith), from the
 * turn's own last words, and the question waits for it before it lists the threads
 * (status-thread-question.ts): a line is noted before its thread can be listed, however slow
 * anything else is. The write must not follow a transcript read, which can finish after the
 * question or never start.
 */
const writing = new Map<string, Promise<void>>();
/**
 * The longest a question waits for that write. At the bound it is built as with the switch off
 * (every open thread that needs a line is asked); the write goes on and its lines land when it ends,
 * and a decision line it refuses then is told to the session at once (org/reply-card-told.ts).
 */
export const CARDS_WAIT_MAX_MS = 10_000;

/**
 * The longest one write holds the session's chain: the bound the question waits, so a write the
 * question no longer waits for holds no later write either (else one hung write would hold every
 * later turn's lines of that session). It goes on by itself; its lines land when it ends.
 */
export const CARD_WRITE_HOLD_MS = CARDS_WAIT_MAX_MS;

/**
 * Per session, every queued write until its own work ends, past its hold bound too: the question
 * waits for these, never for the chain alone: the chain goes on at a write's hold bound, and the
 * question would then take it as written while its decision line is still being read.
 */
const unfinished = new Map<string, Set<Promise<void>>>();

/**
 * A write still running this long after it was queued is hung: no later question waits for it (else
 * it would hold every later question its full bound and count no line as spoken for). Well past the
 * slowest expected write (a decision's reads, each capped under ten seconds).
 */
export const UNFINISHED_MAX_MS = 60_000;

/** A write queued for `sessionId`: kept until `ended` settles or it is hung (then its mark goes too). */
function noteUnfinished(sessionId: string, ended: Promise<void>, maxMs = UNFINISHED_MAX_MS): void {
  const own = unfinished.get(sessionId) ?? new Set<Promise<void>>();
  own.add(ended);
  unfinished.set(sessionId, own);
  if (unfinished.size > TASKS_MAX) unfinished.delete(unfinished.keys().next().value!);
  const gone = () => {
    own.delete(ended);
    if (!own.size && unfinished.get(sessionId) === own) unfinished.delete(sessionId);
  };
  const hung = setTimeout(gone, maxMs);
  hung.unref?.();
  void ended.then(() => { clearTimeout(hung); gone(); });
}

/** `write`, done for the chain when it ends or at the bound, whichever is first; `ended` when it really ends. Never rejects. */
function heldAtMost(sessionId: string, write: () => Promise<unknown>, maxMs: number, ended: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ran = Promise.resolve().then(write).then(() => {}, () => {}).finally(ended);
  const bound = new Promise<void>((r) => {
    timer = setTimeout(() => {
      log.session.warn('reply card lines: a write ran past its bound, the next one goes on', { sessionId, boundMs: maxMs });
      r();
    }, maxMs);
    timer.unref?.();
  });
  return Promise.race([ran, bound]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * Run `write` after the session's write still on its way, if any (each one held at most
 * CARD_WRITE_HOLD_MS); the question waits for both. Never rejects.
 */
export function queueCardWrite(sessionId: string, write: () => Promise<unknown>, holdMs = CARD_WRITE_HOLD_MS, hungMs = UNFINISHED_MAX_MS): Promise<void> {
  let ended!: () => void;
  const mine = new Promise<void>((r) => { ended = r; });
  noteUnfinished(sessionId, mine, hungMs);
  const run: Promise<void> = (writing.get(sessionId) ?? Promise.resolve()).then(() => heldAtMost(sessionId, write, holdMs, ended));
  writing.delete(sessionId);
  writing.set(sessionId, run);
  if (writing.size > TASKS_MAX) writing.delete(writing.keys().next().value!);
  void run.then(() => { if (writing.get(sessionId) === run) writing.delete(sessionId); });
  return run;
}

/** A card write of the session runs or waits its turn. */
export const cardWriteRuns = (sessionId: string): boolean => !!unfinished.get(sessionId)?.size;

/** Another card write of the session waits behind the one running now: for a check made inside a write. */
export const cardWriteWaits = (sessionId: string): boolean => (unfinished.get(sessionId)?.size ?? 0) > 1;

/**
 * Wait for the session's card writes to end, at most `maxMs`. False when one still runs at the
 * bound (one past its hold bound too): the session's question goes on without it.
 */
export async function cardsWritten(sessionId: string | undefined, maxMs = CARDS_WAIT_MAX_MS): Promise<boolean> {
  const own = sessionId ? unfinished.get(sessionId) : undefined;
  if (!sessionId || !own?.size) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([Promise.all([...own]).then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), maxMs); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
  return done;
}

/** Tests only. */
export function resetCarded(): void {
  carded.clear();
  writing.clear();
  unfinished.clear();
}

/** An open thread the reply's card line spoke for this turn: named in the question, asked no line. */
export interface SpokenThread { id: string; title: string }
/** How many of them the question names. */
export const SPOKEN_SHOWN_MAX = 6;

/**
 * The threads the reply's card lines already keep, named in the status question so its "none of
 * these threads covers" counts them: if the question left out a thread whose working line is in
 * the reply, the session could open a second thread for the same work.
 * `shown`: a title as the question shows it. '' for none. Pure.
 */
export function spokenPart(spoken: readonly SpokenThread[], shown: (title: string) => string): string {
  if (!spoken.length) return '';
  // By title alone: the state stored now may be older than the line's write still on its way.
  const named = spoken.slice(0, SPOKEN_SHOWN_MAX).map((t) => `"${shown(t.title)}"`);
  const more = spoken.length - named.length;
  return `Open threads your reply's card lines already keep (no line here): ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}
