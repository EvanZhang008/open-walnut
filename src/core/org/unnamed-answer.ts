/**
 * What an answer that names none of his Requests stands for (2026-12-26). An agent often answers with a thread_update alone,
 * which names no message of his. While one Request of his waits, that answer is its answer, wherever it waits in the thread,
 * or he reads "No reply yet" for ever and the card can never close. While several wait nobody can tell which it answers: it
 * stands for none of them, and the write tells the agent which wait and how to name one (whichText). A decision it asks him is an
 * answer like any other (2026-12-26, the user): the Request it answers waits for him then, and says Needs you.
 *
 * The same is told of words that did go under one of them while another still waits: a plain line answers the newest question
 * of its turn, and only the agent knows whether it meant the other, or both. Each waiting question is told of once
 * (ThreadReply.othersWaited), and those words said again on a line stand for exactly what that line names.
 *
 * Only questions that need an answer of their own Request count (ThreadMessage.ownAnswer, request-groups.ts answerStands). One
 * stored before that rule is such a one from the moment an answer comes while it says "No reply yet" (asItWaits, keepAsWaited);
 * one that does not say so then takes any answer, as it did: no card he has finished comes back. What waits is the status's own list (thread-status5.ts unansweredOf);
 * one out with a task waits for that task, so it is left out while another waits here.
 * Asked where a write files the words: the requests layer (thread-requests-replies.ts fileReplies) and the answer slots
 * (reply-part.ts itsRequestOnly). Pure, browser-safe.
 */
import { askedTogether } from './request-groups.js';
import { eachMessageRead } from './reads-nothing.js';
import { unreadByNode } from './thread-requests-edit.js';
import { unansweredOf, withOthers, type Status5Thread } from './thread-status5.js';
import { reachedAt } from './thread-reply-standing.js';
import { isTold, validReplies, type RequestThread } from './thread-requests.js';

type His = { id: string; at: string; arrivedAt?: string; req?: number; reqNode?: string; ownAnswer?: true; passedAt?: string };
/** A Request that waits: its newest waiting message's number, with the node that gave it when another. */
export interface WaitingRequest { req?: number; node?: string }

export interface UnnamedAnswer {
  /** The messages of his it answers, oldest first; none: it answers nothing. */
  to: string[];
  /** The Requests that wait, when there are several. */
  which: WaitingRequest[];
}

const asWaiting = (ms: readonly His[]): WaitingRequest => { const m = ms[ms.length - 1]!; return { ...(m.req !== undefined ? { req: m.req } : {}), ...(m.reqNode ? { node: m.reqNode } : {}) }; };

/** When the agent first said something on `t` after each time given, its "on it" aside; '' for never. */
function saidAfter(t: Pick<RequestThread, 'messages' | 'opener'>): (at: string) => string {
  const said = [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).filter((r) => !isTold(r)).map((r) => r.at).sort();
  return (at) => said.find((x) => x > at) ?? '';
}

/**
 * `t` as an answer written now finds it, his questions that say "No reply yet" with what each needs:
 * - one stored before the rule needs an answer of its own Request too (2026-12-26: an answer to another took its "No reply
 *   yet"). Not on a closed thread, nor where an answer the thread has stands for it once the thread is handed back: only the
 *   work going on made that one read as waiting;
 * - one the agent spoke after was passed over (`passedAt`): what he asked there since is another question beside it, where lines
 *   he sends one after the other are one (request-groups.ts askedTogether). One out with a task was not.
 * `t` itself where nothing changes. Pure.
 */
export function asItWaits<T extends Pick<RequestThread, 'messages' | 'opener'>>(t: T): T {
  if (!eachMessageRead()) return t;
  const s = t as unknown as Status5Thread, his = t.messages as unknown as readonly His[];
  if (his.every((m) => m.ownAnswer && m.passedAt)) return t;
  const now = new Set(unansweredOf(s));
  if (!now.size) return t;
  let back: Set<string> | undefined, after: ((at: string) => string) | undefined;
  const stays = (id: string): boolean => (back ??= s.state === 'answered' || s.state === 'pending' ? now : new Set(unansweredOf({ ...s, state: 'answered' }))).has(id);
  const out = new Set(withOthers(s));
  const messages = his.map((m) => {
    if (!now.has(m.id) || !(m.ownAnswer || (!s.closed && stays(m.id)))) return m;
    const passed = m.passedAt || out.has(m.id) ? '' : (after ??= saidAfter(t))(m.at);
    return m.ownAnswer && !passed ? m : { ...m, ownAnswer: true as const, ...(passed ? { passedAt: passed } : {}) };
  });
  return messages.every((m, i) => m === his[i]) ? t : { ...t, messages } as unknown as T;
}

/** The thread a write is changing, and how a message of it is (thread-requests-edit.ts Edit). */
interface Changing { msgs: ReadonlyArray<{ id: string }>; setMessage(i: number, set: { ownAnswer?: true; passedAt?: string }): void }

/** What each question that waited needs (asItWaits of the thread `before`), kept on it by the write that files words of the agent's, whatever door they came by: from then on they answer it only so. */
export function keepAsWaited(e: Changing, before: RequestThread): void {
  const was = asItWaits(before);
  if (was === before) return;
  const waited = new Map((was.messages as unknown as readonly His[]).filter((m, i) => (m as unknown) !== before.messages[i]).map((m) => [m.id, m]));
  e.msgs.forEach((m, i) => { const now = waited.get(m.id); if (now) e.setMessage(i, { ownAnswer: true, ...(now.passedAt ? { passedAt: now.passedAt } : {}) }); });
}

/** His questions on `t` that wait for the agent: by Request those that need an answer of their own (`away`: only ones out with a task are left), and those stored before that rule. */
function waitingOn(thread: RequestThread): { own: His[][]; away: boolean; before: string[] } {
  if (!eachMessageRead()) return { own: [], away: false, before: [] };
  const t = asItWaits(thread), s = t as unknown as Status5Thread, owed = new Set(unansweredOf(s));
  // One he is still sending is no question the agent answers.
  const waits = (t.messages as unknown as readonly His[]).filter((m) => owed.has(m.id) && !unreadByNode(m as never));
  const own = waits.filter((m) => m.ownAnswer), out = new Set(own.length ? withOthers(s) : []), here = own.filter((m) => !out.has(m.id));
  const groups = new Map<string | undefined, His[]>();
  if (own.length) {
    const of = askedTogether(t);
    for (const m of here.length ? here : own) groups.set(of.get(m.id), [...(groups.get(of.get(m.id)) ?? []), m]);
  }
  return { own: [...groups.values()], away: !here.length, before: waits.filter((m) => !m.ownAnswer).map((m) => m.id) };
}

/** What an answer naming none stands for on `t`, as `t` was before it; null: no Request the rule is for waits, so it goes where it went. */
export function unnamedAnswer(t: RequestThread): UnnamedAnswer | null {
  const { own, before } = waitingOn(t);
  if (!own.length) return null;
  return own.length === 1 ? { to: own[0]!.map((m) => m.id), which: [] } : { to: before, which: own.map(asWaiting) };
}

/** When the agent was last told of Requests that wait on `t`, '' for never. `since`: what the same turn's end told a moment ago is left out, for it is said again, whole, in that one's place. */
export const toldAt = (t: RequestThread, since?: string): string => [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies))
  .flatMap((r) => (r.othersWaited && !(since && r.othersWaited >= since) ? [r.othersWaited] : [])).sort().pop() ?? '';

/** The Requests that wait on the agent now. `told` (toldAt): those that waited then are left out, for each is told once. */
export function stillWaiting(t: RequestThread, told = ''): WaitingRequest[] {
  const { own, away } = waitingOn(t);
  if (!own.length || away) return [];
  return own.filter((ms) => reachedAt(ms[ms.length - 1]!) > told).map(asWaiting);
}

/** What a write says of the Requests that wait: its words answer none of them (`none`), went under those (`on`), or stood there before and were not filed again (`again`). */
export interface WaitingSaid { which: WaitingRequest[]; how: 'none' | 'again' | { on: number[] } }

/** The most Requests a line names; the rest are counted. */
const NAMED_MAX = 3;
/** How the agent names a Request, on the line above which its answer stands. */
export const nameIt = (w: { req?: number }): string => `continues="#${w.req}"`;
const all = (nos: ReadonlyArray<number | undefined>): string => nos.slice(0, NAMED_MAX).map((n) => `#${n}`).join(', ') + (nos.length > NAMED_MAX ? ` and ${nos.length - NAMED_MAX} more` : '');
/**
 * What the write's answer says of the Requests that wait, and the way out, which holds for each and for both: a line's
 * continues with every number the words answer. It gives no number to copy: only the agent knows which. 165 to 200 bytes with a thread id, 20 more for each two Requests over two. Pure.
 */
export function whichText(thread: string, { which, how }: WaitingSaid): string {
  const nos = which.map((w) => w.req), wait = `${all(nos)} ${which.length > 1 ? 'wait' : 'waits'}`;
  const name = 'say them on a card line that names each: continues="#N #M".';
  if (how === 'none') return `${thread}: ${wait} for an answer; these words name none, so they answer none. If they answer any, ${name}`;
  return `${thread}: these words ${how === 'again' ? 'were there already and are not filed again' : `went to ${all(how.on)}`}; ${wait} for an answer. If they answer ${how === 'again' ? 'it' : 'it too, or instead'}, ${name}`;
}

type Told = { thread: string; what: string };
/**
 * A turn's end files its words in two writes, the line's and then its answers': what the later one says of the Requests that
 * wait on a thread it answered (`answered`) takes the place of what the first said, or takes it off. Everything else it refused (`more`) is added. Changes `out`.
 */
export function toldAnew<T extends Told>(out: T[], answered: readonly string[], more: readonly T[]): void {
  if (answered.length) out.splice(0, out.length, ...out.filter((x) => x.what !== 'answers' || !answered.includes(x.thread)));
  out.push(...more);
}

/** Takes off `out` what was told of Requests that wait on a thread where none does once the whole turn is written. Changes `out`. */
export async function dropAnswered<T extends Told>(out: T[], threads: () => Promise<ReadonlyArray<RequestThread & { id: string }>>): Promise<void> {
  const now = new Map((await threads()).map((t) => [t.id, t]));
  const waits = (id: string): boolean => { const t = now.get(id); return !t || stillWaiting(t).length > 0; };
  out.splice(0, out.length, ...out.filter((x) => x.what !== 'answers' || waits(x.thread)));
}
