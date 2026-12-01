/**
 * The threads a reply's card lines spoke for (org/reply-card.ts; experiment threads_reply_tag): the
 * status question after that turn does not ask about them again, which is the model pass the line
 * saves (2026-11-25, the user: the reply is "both its reply to me and its reply to the thread").
 * Kept per task, in memory, as its last turn's end left it: the next turn's end replaces it, and a
 * thread he wrote in since (a message newer than the one the line saw) is asked again. After a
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

/** Of these threads, the ones a card line spoke for and that hold nothing of his newer than it. Pure but for the record. */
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
 * anything else is (2026-11-25: the write once followed a transcript read, which a real server
 * finished after the question, and an isolated one never started).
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
 * question no longer waits for holds no later write either (review 2026-11-25: one hung write held
 * every later turn's lines of that session). It goes on by itself; its lines land when it ends.
 */
export const CARD_WRITE_HOLD_MS = CARDS_WAIT_MAX_MS;

/**
 * Per session, every queued write until its own work ends, past its hold bound too: the question
 * waits for these, never for the chain alone (2026-12-01: a write held its chain its 10 s, the chain
 * went on, and the question then read it as written while its decision line was still being read).
 */
const unfinished = new Map<string, Set<Promise<void>>>();
/**
 * The writes their session's status question went on without (cardsWritten gave up at its bound while
 * they still ran): each reads its own mark once at its end (the `wentOn` its work is handed) and tells
 * late what it refused. Kept per write, never per session: another turn's write of that session that
 * ends first reads nothing left for this one (review 2026-12-01). A hung write loses its mark.
 */
const wentOn = new WeakSet<Promise<void>>();

/**
 * A write still running this long after it was queued is hung: no later question waits for it (review
 * 2026-11-25: one hung write held every later turn's lines of its session; waited for here, it would
 * hold every later question its full bound and count no line as spoken for). Well past the slowest
 * real write (a decision's reads, each capped under ten seconds).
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
    wentOn.delete(ended);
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
 * CARD_WRITE_HOLD_MS); the question waits for both. `write` is handed `wentOn`: whether the session's
 * status question went on before this write ended, read once (it answers and forgets). Never rejects.
 */
export function queueCardWrite(sessionId: string, write: (wentOn: () => boolean) => Promise<unknown>, holdMs = CARD_WRITE_HOLD_MS, hungMs = UNFINISHED_MAX_MS): Promise<void> {
  let ended!: () => void;
  const mine = new Promise<void>((r) => { ended = r; });
  noteUnfinished(sessionId, mine, hungMs);
  const run: Promise<void> = (writing.get(sessionId) ?? Promise.resolve()).then(() => heldAtMost(sessionId, () => write(() => wentOn.delete(mine)), holdMs, ended));
  writing.delete(sessionId);
  writing.set(sessionId, run);
  if (writing.size > TASKS_MAX) writing.delete(writing.keys().next().value!);
  void run.then(() => { if (writing.get(sessionId) === run) writing.delete(sessionId); });
  return run;
}

/**
 * Wait for the session's card writes to end, at most `maxMs`. False when one still runs at the
 * bound (one past its hold bound too): the session's question goes on without it, which each write
 * still running hears at its end (its `wentOn`).
 */
export async function cardsWritten(sessionId: string | undefined, maxMs = CARDS_WAIT_MAX_MS): Promise<boolean> {
  const own = sessionId ? unfinished.get(sessionId) : undefined;
  if (!sessionId || !own?.size) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([Promise.all([...own]).then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), maxMs); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
  if (!done) for (const write of unfinished.get(sessionId) ?? []) wentOn.add(write);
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
 * these threads covers" counts them (2026-11-26, a live trial: a job's thread had its working line
 * in the reply, the question left it out, and the session opened a second thread for the same job).
 * `shown`: a title as the question shows it. '' for none. Pure.
 */
export function spokenPart(spoken: readonly SpokenThread[], shown: (title: string) => string): string {
  if (!spoken.length) return '';
  // By title alone: the state stored now may be older than the line's write still on its way.
  const named = spoken.slice(0, SPOKEN_SHOWN_MAX).map((t) => `"${shown(t.title)}"`);
  const more = spoken.length - named.length;
  return `Open threads your reply's card lines already keep (no line here): ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}
