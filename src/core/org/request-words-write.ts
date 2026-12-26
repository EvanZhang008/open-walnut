/**
 * The write of what a card line says of his newest message on its thread (experiment
 * threads_request_response). Each question of his is a Request and the reply to it its Response; the
 * agent that answers knows which question it is, so it says so on the line it ends its reply with, and
 * Walnut never guesses it from his words. One small write at the turn's end (reply-card.ts writeCards),
 * after the turn's replies are filed, so no filing reads it and it runs once per line.
 *
 * - same="#57": his message asks #57 again. Stored as a pointer (RequestFields.sameAs), read back by
 *   same-question.ts. Several numbers are one union: the later question points at the earlier, so no
 *   circle is made. same="" takes the newest grouping of his the reply saw there off, whole: his message
 *   that says "these are two questions" is newer than the grouped ones, and is itself no part of them.
 * - follows="#57": his message is a new question that goes on from #57 (RequestFields.followsTo).
 *   follows="" takes it off his newest message.
 * - title="..." about="...": the title and description of the Request his message is in, after what same said of it
 *   (request-titles.ts): it opens that Request, or titles it again, as often as the title no longer fits.
 *   asks="..." is an older prompt's title: written once, only where that Request has none.
 * - "His newest message" is the newest one of his the reply saw (reply-card.ts sawMessage): one he sent
 *   while the turn ran, or still queued, is never spoken for by a line that did not read it.
 * - A number that is no message of his on this thread refuses that attribute whole, in the words a
 *   refused continues gets (thread-requests-said.ts notHere), told once at the turn's end.
 *   The line itself is written all the same.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { headsOf } from './same-question.js';
import { requestResponseNow } from './request-response-switch.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { askedKey, titleRequest, writeTitles } from './request-titles.js';
import { isPointerThread, splitRequestKey } from './thread-requests.js';
import { keyOf, notHere, requestHomes, type RequestHomes, type SaidRefusal } from './thread-requests-said.js';
import { ThreadError, threadIdNow, type OrgThread, type ThreadMessage } from './threads-model.js';

/** What a line says of his newest message there. */
export type RequestWords = Pick<CardTag, 'same' | 'follows' | 'asks' | 'requestTitle' | 'requestAbout'>;
type Attr = 'same' | 'follows';
type Why = Pick<SaidRefusal, 'code'> & { why: string };
type Saw = (t: OrgThread, m: ThreadMessage) => boolean;
type Homes = () => RequestHomes;

/** `t` with what a line says of his newest message there that `saw` keeps (itself when all of it stands already), and each attribute refused. `closing`: this turn's own line closed it. Pure. */
export function withRequestWords(t: OrgThread, said: RequestWords, saw: Saw, homes: Homes, closing = false): { t: OrgThread; refused: Array<Why & { what: Attr }> } {
  const refused: Array<Why & { what: Attr }> = [];
  let now = t;
  for (const what of ['same', 'follows'] as const) {
    const nos = said[what];
    if (!nos) continue;
    const got = shut(now, closing) ?? (what === 'same' ? withSameQuestion : withFollows)(now, nos, saw, homes);
    if (isWhy(got)) refused.push({ what, ...got }); else now = got;
  }
  return { t: withTitleWords(now, said, saw, closing), refused };
}

/** Whether a line titles a Request. */
const titles = (c: RequestWords): boolean => !!(c.requestTitle || c.requestAbout || c.asks);

/** `t` with the Request his newest message there `saw` keeps is in titled as a line says (itself when it stands so). His thanks asks nothing: the title of the Request before it is not that turn's to write. Pure. */
export function withTitleWords(t: OrgThread, said: RequestWords, saw: Saw, closing = false): OrgThread {
  if (!titles(said) || shut(t, closing)) return t;
  const e = new Edit(t);
  const newest = [...e.msgs].reverse().find((m) => saw(t, m));
  if (newest && askedKey(newest)) titleRequest(e, newest, said.requestTitle || said.requestAbout ? { title: said.requestTitle, about: said.requestAbout } : { title: said.asks, once: true });
  return e.t;
}

function shut(t: OrgThread, closing: boolean): Why | null {
  if (t.movedTo) return { code: 'moved', why: `${t.id} moved to ${t.movedTo.task}: it takes no word of yours` };
  return t.closed && !closing ? { code: 'closed', why: `${t.id} is closed` } : null;
}

const hisSeen = (e: Edit, t: OrgThread, saw: Saw): Msg[] => e.msgs.filter((m) => m.req !== undefined && !m.reactsTo && saw(t, m));
const noneSeen = (t: OrgThread): Why => ({ code: 'nothing', why: `${t.id} holds no numbered message of his you have read` });

/** His newest message goes on from request `nos[0]`, or from none. */
function withFollows(t: OrgThread, nos: readonly number[], saw: Saw, homes: Homes): OrgThread | Why {
  const e = new Edit(t);
  const newest = hisSeen(e, t, saw).at(-1);
  if (!newest) return noneSeen(t);
  let followsTo: string | undefined;
  if (nos.length) {
    const key = keyOf(e, nos[0]!);
    if (!key) return notHere(e, nos[0]!, homes);
    if (!e.msgs.some((m) => askedKey(m) === key)) return { code: 'opener', why: `#${nos[0]} is the first post of ${t.id}, not a message of his` };
    const own = askedKey(newest)!;
    // Read there already by the box he typed it in: the line says what stands (thread-requests-write.ts askedIn).
    if (rootOf(e, key) === rootOf(e, own) && e.msgs.some((m) => askedKey(m) === own && m.sameAs && m.sameAs === m.re)) return t;
    if (rootOf(e, key) === rootOf(e, own)) return { code: 'own', why: `#${nos[0]} is that same question: name the earlier one it goes on from` };
    followsTo = firstOf(e, key).id;
  }
  if (newest.followsTo !== followsTo) e.setMessage(e.msgs.indexOf(newest), { followsTo });
  return e.t;
}

/** His newest message asks the questions `same` names again, or (none named) its newest grouping comes off. */
function withSameQuestion(t: OrgThread, same: readonly number[], saw: Saw, homes: Homes): OrgThread | Why {
  const e = new Edit(t);
  const his = hisSeen(e, t, saw);
  const newest = his[his.length - 1];
  if (!newest) return noneSeen(t);
  if (!same.length) return ungrouped(e, his, t.id);
  const own = askedKey(newest)!;
  const named: string[] = [];
  for (const n of same) {
    const key = keyOf(e, n);
    if (!key) return notHere(e, n, homes);
    if (!e.msgs.some((m) => askedKey(m) === key)) return { code: 'opener', why: `#${n} is the first post of ${t.id}, not a message of his` };
    // He took it out of that question himself: his word stands over the agent's (request-apart.ts).
    if (key !== own && takenOutOf(e, own, key)) return { code: 'apart', why: `he made #${splitRequestKey(own).req} a request of its own, apart from #${n}` };
    if (key !== own) named.push(key);
  }
  if (!named.length) return { code: 'own', why: `#${splitRequestKey(own).req} is that message itself: name the earlier one it asks again` };
  const order = e.keys();
  const place = (k: string) => order.indexOf(k);
  for (const key of named.sort((a, b) => place(b) - place(a))) {
    const [mine, other] = [rootOf(e, own), rootOf(e, key)];
    if (mine === other) continue;
    const [later, earlier] = place(mine) > place(other) ? [mine, other] : [other, mine];
    // His newest message points at the one named; a question already grouped is joined by its head.
    point(e, later, later === own ? newest.id : firstOf(e, later).id, firstOf(e, later === own ? key : earlier).id);
  }
  return e.t;
}

const firstOf = (e: Edit, key: string): Msg => e.msgs.find((m) => askedKey(m) === key)!;
/** The request that heads the question of request `key`. */
function rootOf(e: Edit, key: string): string {
  const head = headsOf(e.msgs).get(firstOf(e, key).id);
  return head === undefined ? key : askedKey(e.msgs.find((m) => m.id === head)!)!;
}

/** He took request `own` out of the question request `key` stands in. */
function takenOutOf(e: Edit, own: string, key: string): boolean {
  const heads = headsOf(e.msgs);
  const from = e.msgs.find((m) => askedKey(m) === own && m.apartFrom && !m.sameAs)?.apartFrom;
  return !!from && (heads.get(from) ?? from) === (heads.get(firstOf(e, key).id) ?? firstOf(e, key).id);
}

/** Request `key` holds one pointer: `from`, a message of it, at message `to`. */
function point(e: Edit, key: string, from: string, to: string): void {
  e.msgs.forEach((m, i) => {
    if (askedKey(m) !== key) return;
    const sameAs = m.id === from ? to : undefined;
    if (m.sameAs !== sameAs) e.setMessage(i, { sameAs });
  });
}

/** The question of the newest grouped message of `his`, taken apart: every pointer that made it off. */
function ungrouped(e: Edit, his: readonly Msg[], thread: string): OrgThread | Why {
  const heads = headsOf(e.msgs);
  const last = [...his].reverse().find((m) => heads.has(m.id));
  if (!last) return { code: 'nothing', why: `no messages of his on ${thread} are grouped` };
  const head = heads.get(last.id);
  e.msgs.forEach((m, i) => { if (heads.get(m.id) === head && m.sameAs !== undefined) e.setMessage(i, { sameAs: undefined }); });
  return e.t;
}

const refusalOf = (thread: string, said: RequestWords, { what, code, why }: Why & { what: Attr }): SaidRefusal => {
  const attr = `${what}="${said[what]!.map((n) => `#${n}`).join(' ')}"`;
  return { thread, what, code, text: `${thread}: its line's ${attr} was not applied (${why}), so his messages there stand as they were.` };
};
const noThread = (err: unknown): void => { if (!(err instanceof ThreadError && err.code === 'no_thread')) throw err; };
const isWhy = (x: OrgThread | Why): x is Why => 'why' in x && 'code' in x;

/** Write what the turn's lines say of his messages, each line once (the last line naming a thread wins); answers what was refused. `closing`: the threads this turn's lines closed. */
export async function writeRequestWords(taskId: string, cards: readonly CardTag[], saw: Saw, closing: ReadonlySet<string> = new Set()): Promise<SaidRefusal[]> {
  if (!requestResponseNow()) return [];
  const by = new Map(cards.filter((c) => (c.same || c.follows || titles(c)) && !c.merge).map((c) => [c.thread, c]));
  const refused: SaidRefusal[] = [];
  const { writeThreadsFor } = await import('./threads-store.js');
  for (const [thread, said] of by) {
    if (said.same || said.follows) refused.push(...await writeThreadsFor(taskId, (cur) => {
      const id = threadIdNow(cur, thread);
      const t = cur.threads.find((x) => x.id === id && !isPointerThread(x));
      // A line for a thread that is not here is refused as a whole line already (reply-card.ts cardLines).
      if (!t) return { file: cur, out: [] as SaidRefusal[] };
      const got = withRequestWords(t, { same: said.same, follows: said.follows }, saw, () => requestHomes(cur.threads), closing.has(thread));
      const out = got.refused.map((r) => refusalOf(t.id, said, r));
      if (got.t === t) return { file: cur, out };
      return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? got.t : x)) }, out, changed: { kind: 'updated' as const, threadId: t.id } };
    }));
    // On its own, as every title: no state, time or mark moves with it. A thread that is not here is refused as a whole line already.
    if (titles(said)) await writeTitles(taskId, thread, (home) => { const to = withTitleWords(home, said, saw, closing.has(thread)); return new Map(to === home ? [] : [[home, to]]); }, { closedToo: true }).catch(noThread);
  }
  return refused;
}
