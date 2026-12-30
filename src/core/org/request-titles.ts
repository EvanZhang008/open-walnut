/**
 * The title of a Request (experiment threads_request_response). An agent writes it when it creates the Request, and may
 * change it when the Request changes, so that the title still fits. A Request
 * exists only once it has one: his words with none are drawn as his words (web request-runs.ts requestHeads).
 *
 * Stored on the message the Request stands on (request-groups.ts RequestGroup.head): `asks`, the title, and `asksAbout`, its
 * description (thread-requests.ts RequestFields). Which messages are one Request is that one grouping's word, the same the
 * card draws by. A title a later message had before it was put with this Request stays on it, unseen, and is its title
 * again when it is taken apart. THE one write of both, whatever the door: a card line (request-words-write.ts), thread_update `request`
 * (request-call.ts), the lines added to older threads (request-asks-fill.ts).
 *
 * A title is no message. It goes on the threads as they were read (`last`, after every wrapper of the store's write), so
 * whatever else is due on the node is left due, and no state, time, mark or number moves with it; the page that shows
 * the card is told, so it draws the head line at once.
 */
import { writtenTitleWithoutCredentials } from '../credential-text.js';
import { requestGroups, titledIn, type RequestGroup } from './request-groups.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { isPointerThread, requestKey, type RequestThread, type ThreadReply } from './thread-requests.js';
import { ThreadError, threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';

/** The request a message of his is of; none for his thanks, a choice, or one not numbered yet. */
export const askedKey = (m: Pick<Msg, 'req' | 'reqNode' | 'reactsTo'> | undefined): string | null => (!m || m.req === undefined || m.reactsTo ? null : requestKey(m.req, m.reqNode));

/** The Request message `of` is in; `read`: among the messages up to it only (a line that opens one for the newest he sent that the turn read, never for a later one). Pure. */
export function groupOf(e: Edit, of: Pick<Msg, 'id'>, read = false): RequestGroup {
  const t = e.t as unknown as RequestThread;
  return requestGroups(read ? { ...t, messages: t.messages.slice(0, t.messages.findIndex((m) => m.id === of.id) + 1) } : t).find((g) => g.ids.includes(of.id)) ?? { ids: [of.id], times: 1, head: of.id };
}

/** The message whose title names group `g` now; none, it is no Request yet. Pure. */
export const titledNow = (e: Edit, g: RequestGroup): Msg | undefined => titledIn(g, new Map(e.msgs.map((m) => [m.id, m])));

export interface RequestTitle { title?: string; about?: string; /** Only a Request with no title takes it. */ once?: boolean }

/** Request `g` takes `w`; answers whether it has a title now. What `w` leaves out stays as it is; a description with no title anywhere describes nothing, and is left. */
export function titleRequest(e: Edit, g: RequestGroup, w: RequestTitle): boolean {
  const now = titledNow(e, g);
  // A code or a password in his words is never in the head he reads, as in a thread's title (credential-text.ts).
  const asks = w.title === undefined ? now?.asks : writtenTitleWithoutCredentials(w.title);
  if (!asks || (w.once && now)) return !!now;
  const asksAbout = w.about === undefined ? now?.asksAbout : writtenTitleWithoutCredentials(w.about);
  const i = e.msgs.findIndex((m) => m.id === g.head), m = e.msgs[i]!;
  if (m.asks !== asks || m.asksAbout !== asksAbout) e.setMessage(i, { asks, asksAbout });
  return true;
}

/** The Request that the first post heads, or a message of the agent's (`head`), takes `w`: its title stands on that message as on his. Itself where it is so already; null where nothing would name it. Pure. */
export function titleOwnHead(t: OrgThread, head: string, w: RequestTitle): OrgThread | null {
  type Titled = { asks?: string; asksAbout?: string };
  const put = <M extends object>(m: M): M | null => {
    const was = m as Titled, asks = w.title === undefined ? was.asks : writtenTitleWithoutCredentials(w.title), asksAbout = w.about === undefined ? was.asksAbout : writtenTitleWithoutCredentials(w.about);
    return !asks ? null : was.asks === asks && was.asksAbout === asksAbout ? m : { ...m, asks, ...(asksAbout ? { asksAbout } : {}) };
  };
  // The first post's own id is one of a reply's form too.
  if (head === 'opener' || head === (t.opener as { id?: string } | undefined)?.id) { const opener = t.opener && put(t.opener); return !opener ? null : opener === t.opener ? t : { ...t, opener }; }
  let hit: 'none' | 'same' | 'put' = 'none';
  const inReplies = <M extends object>(m: M): M => {
    const its = (m as { replies?: ThreadReply[] }).replies, i = its?.findIndex((r) => r.id === head) ?? -1;
    const now = i < 0 ? null : put(its![i]!);
    if (!now) return m;
    hit = now === its![i] ? 'same' : 'put';
    return hit === 'same' ? m : { ...m, replies: its!.map((r, j) => (j === i ? now : r)) };
  };
  const made = { ...t, ...(t.opener ? { opener: inReplies(t.opener) } : {}), messages: t.messages.map(inReplies) };
  return hit === 'none' ? null : hit === 'same' ? t : made;
}

/** The name an untitled thread takes from a line: its title for the thread, else for the Request; one that has a name is named by its own words alone. Pure. */
export const threadTitleOf = (c: { title?: string; requestTitle?: string }, t: { titled?: unknown }): string | undefined => c.title ?? (t.titled ? undefined : c.requestTitle);

/** The threads `step` changed, each with what it is now. */
export type TitledThreads = ReadonlyMap<OrgThread, OrgThread>;

/**
 * Write what `step` makes of the titles on thread `threadId` of `taskId`; answers its id now. Nothing changed: no
 * event. Refused where it is not there. A closed one takes it and stays closed: a title is no message (2026-12-27).
 */
export async function writeTitles(taskId: string, threadId: string, step: (home: OrgThread, read: ThreadsFile) => TitledThreads): Promise<string> {
  const { writeThreadsFor } = await import('./threads-store.js');
  let id = threadId;
  const homeOf = (file: ThreadsFile): OrgThread => titledHome(file, taskId, threadId);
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

/** The thread a title is written on, open or closed, or why it takes none. Pure. */
export function titledHome(file: ThreadsFile, taskId: string, threadId: string): OrgThread {
  const id = threadIdNow(file, threadId);
  const t = file.threads.find((x) => x.id === id && !isPointerThread(x));
  if (!t) throw new ThreadError('no_thread', 404, `No thread ${threadId} on ${taskId}.`);
  return t;
}
