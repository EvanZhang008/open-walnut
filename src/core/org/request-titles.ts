/**
 * The title of a Request (experiment threads_request_response; 2026-12-25, the user: "I want AI when create out a
 * title for the request", and "if the request change a bit u can change the title to make it more fitting"). A Request
 * exists only once it has one: his words with none are drawn as his words (web request-runs.ts requestHeads).
 *
 * Stored once, on the first message of the Request: `asks`, the title, and `asksAbout`, its description (thread-requests.ts
 * RequestFields). Which messages are one Request is what the agents said (same-question.ts headsOf), else each number
 * is one. THE one write of both, whatever the door: a card line (request-words-write.ts), thread_update `request`
 * (request-call.ts), the lines added to older threads (request-asks-fill.ts).
 *
 * A title is no message. It goes on the threads as they were read (`last`, after every wrapper of the store's write), so
 * whatever else is due on the node is left due, and no state, time, mark or number moves with it; the page that shows
 * the card is told, so it draws the head line at once.
 */
import { headsOf } from './same-question.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { isPointerThread, requestKey } from './thread-requests.js';
import { ThreadError, threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';

/** The request a message of his is of; none for his thanks, a choice, or one not numbered yet. */
export const askedKey = (m: Pick<Msg, 'req' | 'reqNode' | 'reactsTo'> | undefined): string | null => (!m || m.req === undefined || m.reactsTo ? null : requestKey(m.req, m.reqNode));

/** What names the Request a message is in: the same for every message of it. */
export function requestRoots(e: Edit): (m: Msg) => string {
  const heads = headsOf(e.msgs);
  return (m) => heads.get(m.id) ?? askedKey(m)!;
}

export interface RequestTitle { title?: string; about?: string; /** An older prompt's asks=: only where the Request has no title. */ once?: boolean }

/** The Request message `of` is in takes `w`. What `w` leaves out stays as it is; a description with no title anywhere describes nothing, and is left. */
export function titleRequest(e: Edit, of: Msg, w: RequestTitle): void {
  const rootOf = requestRoots(e), own = rootOf(of);
  const at = e.msgs.flatMap((m, i) => (askedKey(m) && rootOf(m) === own ? [i] : []));
  const now = at.map((i) => e.msgs[i]!).find((m) => m.asks?.trim());
  const title = w.title ?? now?.asks;
  if (!title || (w.once && now)) return;
  const about = w.about ?? now?.asksAbout;
  at.forEach((i, k) => {
    const [asks, asksAbout] = k ? [] : [title, about];
    const m = e.msgs[i]!;
    if (m.asks !== asks || m.asksAbout !== asksAbout) e.setMessage(i, { asks, asksAbout });
  });
}

/** The name an untitled thread takes from a line: its title for the thread, else for the Request; one that has a name is named by its own words alone. Pure. */
export const threadTitleOf = (c: { title?: string; requestTitle?: string }, t: { titled?: unknown }): string | undefined => c.title ?? (t.titled ? undefined : c.requestTitle);

/** The threads `step` changed, each with what it is now. */
export type TitledThreads = ReadonlyMap<OrgThread, OrgThread>;

/**
 * Write what `step` makes of the titles on thread `threadId` of `taskId`; answers its id now. Nothing changed: no
 * event. Refused where it is not there, or closed (`closedToo`: a closed one takes it).
 */
export async function writeTitles(taskId: string, threadId: string, step: (home: OrgThread, read: ThreadsFile) => TitledThreads, opts: { closedToo?: boolean } = {}): Promise<string> {
  const { writeThreadsFor } = await import('./threads-store.js');
  let id = threadId;
  const homeOf = (file: ThreadsFile): OrgThread => titledHome(file, taskId, threadId, opts.closedToo);
  await writeThreadsFor(taskId, (cur) => {
    const home = homeOf(cur);
    return { file: cur, out: null, ...(step(home, cur).size ? { changed: { kind: 'updated' as const, threadId: home.id } } : {}) };
  }, {
    keepsChatOnly: true,
    // The step may run again on a fresh read: the last run is what stands.
    last: (read) => {
      const home = homeOf(read);
      id = home.id;
      const to = step(home, read);
      return to.size ? { ...read, threads: read.threads.map((t) => to.get(t) ?? t) } : read;
    },
  });
  return id;
}

/** The thread a title is written on, or why it takes none. Pure. */
export function titledHome(file: ThreadsFile, taskId: string, threadId: string, closedToo = false): OrgThread {
  const id = threadIdNow(file, threadId);
  const t = file.threads.find((x) => x.id === id && !isPointerThread(x));
  if (!t) throw new ThreadError('no_thread', 404, `No thread ${threadId} on ${taskId}.`);
  if (t.closed && !closedToo) throw new ThreadError('thread_closed', 409, `Thread ${t.id} is closed.`);
  return t;
}
