/**
 * A decision and what the reader has not read of its own Request are one message (2026-12-28): an update that says to wait
 * with the press, and an hour later the decision that says it all again, are two things to read for one choice. Before it
 * was told only of a reply of the same turn, and only to a thread_update.
 *
 * Only the node knows whether its decision holds all that still counts, so it says so: covers="yes" on the card line, or
 * `covers` on the thread_update with that Request's number (covers-scope.ts); both take off the unread messages of that Request alone,
 * never one on another matter. Where it left that out, it is told once, as the decision is put: the words he still has to read there and
 * the short call. Nothing is compared, nothing is taken off by itself. Pure but for besideLine.
 */
import { log } from '../../logging/index.js';
import { isCallId } from '../../lib/op-call-id.js';
import { requestHolding, requestRef } from './covers-scope.js';
import { actedOn, validReplies, type ThreadReply } from './thread-requests.js';
import { SUMMARY_KEY } from './thread-status5.js';
import type { OrgThread } from './threads-model.js';
import { unreadHere, type UnreadWords } from './unread-here.js';

/** What the note quotes of the unread words, and of one of them: enough to judge, the rest by thread_get. */
const QUOTED_MAX = 900, ONE_MAX = 400;

/** Written by a call: a line's reply is filed at its turn's end, so it is an earlier turn's though its time may be past that end. */
export const byOp = (r: ThreadReply): boolean => (r.write ? isCallId(r.write) : !!r.sid);

/** The decision that waits on `t` and the messages of its Request: `holds` says whether what stands under a message of his (none: under the first post) is of that Request. */
export interface AskedRequest { ask: ThreadReply; /** How `covers` names that Request (covers-scope.ts requestRef). */ ref: string; holds: (under: string | undefined) => boolean }

/** The newest decision he has not answered on `t`, with its Request as the card draws it (request-groups.ts drawnRequests); null when none is stored. */
export function askedRequest(t: OrgThread): AskedRequest | null {
  const asks = [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies).filter((r) => r.kind === 'ask' && !actedOn(r)).map((ask) => ({ ask, under: h === t.opener ? undefined : (h as { id: string }).id })));
  const last = asks.reduce<(typeof asks)[number] | undefined>((a, x) => (!a || x.ask.at >= a.ask.at ? x : a), undefined);
  if (!last) return null;
  return { ask: last.ask, ref: requestRef(t, last.under), holds: requestHolding(t, last.under) };
}

/** What he has not read in the Request of the decision that waits on `t`, oldest first (unread-here.ts), and the `covers` that names it alone; null when no decision waits there. */
export function unreadBesideAsk(t: OrgThread, now: number): { ask: ThreadReply; unread: UnreadWords[]; covers?: string } | null {
  const asked = t.state === 'needs' && !t.closed ? askedRequest(t) : null;
  if (!asked) return null;
  const unread = unreadHere(t, now).read.filter((x) => x.id !== SUMMARY_KEY && asked.holds(x.under)), last = unread.at(-1);
  return { ask: asked.ask, unread, ...(last ? { covers: `${asked.ref} ${last.at}` } : {}) };
}

const quoted = (text: string): string => { const words = text.replace(/\s+/g, ' ').trim(); return `"${words.length > ONE_MAX ? `${words.slice(0, ONE_MAX).trimEnd()}\u2026` : words}"`; };

/** The note for the session that put the decision on `t` in the turn begun after `since` (not known: whenever it was put); none for one put before, or with nothing beside it to read. */
export function besideAskNote(t: OrgThread, since: string | undefined, now: number): string | undefined {
  const beside = unreadBesideAsk(t, now);
  if (!beside?.covers || (since && beside.ask.at <= since)) return undefined;
  const { unread } = beside, one = unread.length === 1;
  const words = unread.map((x) => `${x.at} ${quoted(x.text)}`).join('; ');
  const shown = words.length > QUOTED_MAX || unread.some((x) => x.text.length > ONE_MAX) ? `${words.slice(0, QUOTED_MAX)} (whole: thread_get {"id":"${t.id}","unread":true})` : words;
  return `Beside this decision on ${t.id} he still has ${one ? 'a message' : `${unread.length} messages`} of the same Request to read, and he should read one: ${shown}. `
    + `Once the decision's words hold every point of ${one ? 'it' : 'them'} that still counts (what is bad, what differs, what is not done), send thread_update {"id":"${t.id}","covers":"${beside.covers}"}, with "state":"needs","decision":"same","reply":"<its words with that point>" when one is missing. ${one ? 'About another matter, leave it.' : 'If one is about another matter, leave them.'}`;
}

/** The sessions that wrote reply `r` of `t`: its own, else those of the turn marks of its write (turn-wrote.ts), as a card line's words keep only their row. Empty: not on record. */
const writersOf = (t: OrgThread, r: ThreadReply): string[] => (r.sid ? [r.sid] : (t.turnWrites ?? []).flatMap((w) => (r.write && (w.row ?? w.call) === r.write ? [w.sid] : [])));

/**
 * After a card line of session `sid` put its decision on `thread`: with covers="yes" what he has not read in that Request goes,
 * the decision holds it, when that session wrote all of it, by op or by card line. With any other there (another task's, another
 * session's, one whose session is not on record) all stay, told. The note's parts for the session where something is left to
 * read, else undefined. Never throws: the decision is up whatever comes of this.
 */
export async function besideLine(taskId: string, thread: string, x: { covers: boolean; sid: string; since?: string }): Promise<[thread: string, ask: string, note: string] | undefined> {
  try {
    const store = await import('./threads-store.js'), by = `task:${taskId}` as const;
    const read = async () => (await store.readThreads(taskId)).threads.find((t) => t.id === thread);
    let t = await read();
    const beside = t && unreadBesideAsk(t, Date.now());
    if (!t || !beside?.unread.length) return undefined;
    if (x.covers) {
      const was = t, replies = new Map([t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).map((r) => [r.id, r] as const));
      const its = ({ id }: UnreadWords): boolean => { const r = replies.get(id), sids = r ? writersOf(was, r) : []; return !!r && (!r.by || r.by === by) && sids.length > 0 && sids.every((s) => s === x.sid); };
      // Refused where one came since this read: nothing goes, and the note names them all.
      if (beside.covers && beside.unread.every(its)) t = await store.patchThread(taskId, thread, { covers: beside.covers }, by).catch(read);
    }
    const note = t && besideAskNote(t, x.since, Date.now());
    return note ? [thread, beside.ask.id ?? beside.ask.at, note] : undefined;
  } catch (err) {
    log.task.warn('org threads: what he has not read beside a decision was not looked at', { taskId, thread, error: err instanceof Error ? err.message : String(err) });
    return undefined;
  }
}
