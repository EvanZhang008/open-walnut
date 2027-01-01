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
 * - follows="#57", an older prompt's word: his message is in the Request of #57 (request-place.ts).
 *   follows="" takes a link stored before that off his newest message.
 * - request="new" title="..." about="...": the title and description of the Request his message is in, after what same said
 *   of it (request-titles.ts): it opens that Request, or titles it again. request="#57" titles the one #57 is in, as often as
 *   its title no longer fits. His messages of the turn no line titles are in the one going on (request-place.ts withHisPlaces). A line for an earlier request (continues, replaces) names that one by its number: with "new" its
 *   title goes nowhere, for his newest message is another matter, and the note says so. So with "new" where his newest message is
 *   in a Request an earlier one of his opened: that title is written over only by a line that names a message of that Request.
 *   asks="..." is an older prompt's title: written once, only where that Request has none.
 * - "His newest message" is the newest one of his the reply saw (reply-card.ts sawMessage): one he sent
 *   while the turn ran, or still queued, is never spoken for by a line that did not read it.
 * - A number that is no message of his on this thread refuses that attribute whole, in the words a
 *   refused continues gets (thread-requests-said.ts notHere), told once at the turn's end.
 *   The line itself is written all the same.
 */
import { namedStillWaits, withAnswerToo } from './answers-too.js';
import type { CardTag } from '../../lib/card-tag.js';
import { goingOn, requestNamed, withHisPlaces, withPlace, type HisInTurn } from './request-place.js';
import { headsOf } from './same-question.js';
import { requestResponseNow } from './request-response-switch.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { askedKey, groupOf, titledNow, titleOwnHead, titleRequest, writeTitles } from './request-titles.js';
import { isPointerThread, splitRequestKey, type RequestThread } from './thread-requests.js';
import { leftWaiting, notePassed, waitsSaid } from './unnamed-answer.js';
import { keyOf, meantWords, notHere, requestAt, requestHomes, type RequestHomes, type SaidRefusal } from './thread-requests-said.js';
import { ThreadError, threadIdNow, type OrgThread, type ThreadMessage } from './threads-model.js';

/** What a line says of his newest message there. */
export type RequestWords = Pick<CardTag, 'kept' | 'same' | 'follows' | 'asks' | 'request' | 'requestTitle' | 'requestAbout' | 'continues' | 'replaces'>;
type Attr = 'same' | 'follows' | 'request';
type Why = Pick<SaidRefusal, 'code'> & { why: string };
type Saw = (t: OrgThread, m: ThreadMessage) => boolean;
type Homes = () => RequestHomes;
const NO_HIS: HisInTurn = () => [];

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
  if (!titles(said)) return { t: now, refused };
  const got = withTitleWords(now, said, saw, homes, closing);
  if (isWhy(got)) refused.push({ what: 'request', ...got }); else now = got;
  return { t: now, refused };
}

/** Whether a line groups or titles his messages, itself or by what it holds for another Request. */
const titlesOrGroups = (c: RequestWords): boolean => !!c.same || !!c.follows || titles(c);
export const saysOfHis = (c: CardTag): boolean => [c, ...(c.also ?? [])].some(titlesOrGroups);

/** Whether a line titles a Request. */
const titles = (c: RequestWords): boolean => c.request !== undefined || !!c.requestAbout || !!c.asks;

/** `t` with the Request a line names titled as it says (itself when it stands so), or why it is not. His thanks asks nothing: the title of the Request before it is not that turn's to write. Pure. */
export function withTitleWords(t: OrgThread, said: RequestWords, saw: Saw, homes: Homes, closing = false): OrgThread | Why {
  const e = new Edit(t);
  const newest = [...e.msgs].reverse().find((m) => saw(t, m));
  if (said.request === undefined && (said.asks || !said.requestAbout)) {
    if (!shut(t, closing) && newest && askedKey(newest)) titleRequest(e, groupOf(e, newest, true), { title: said.asks, once: true });
    return e.t;
  }
  const no = shut(t, closing);
  if (no) return no;
  if (!said.request) return { code: 'unknown', why: `${said.request === 0 ? 'request' : 'about="..." goes with request, which'} is "new" (his newest message there) or a number of his ("#57")` };
  const w = { title: said.requestTitle, about: said.requestAbout };
  if (said.request === 'new') {
    // `kept`: where Walnut keeps its words, not a Request the line named.
    const late = said.kept ? undefined : said.continues?.at(-1) ?? said.replaces?.req;
    if (late !== undefined) return { code: 'own', why: `the line answers #${late}, not his newest: request="#${late}" titles that one` };
    if (!newest || !askedKey(newest)) return noneSeen(t);
    // Placed by an agent's line alone, never in a box he typed in: another matter after all, so it leaves that Request.
    if (newest.sameAs && newest.asksAgain?.length === 0 && !newest.asks && w.title && !said.same?.length && !said.follows?.length && !newest.re && !newest.replyTo && !newest.onQuestion) e.setMessage(e.msgs.indexOf(newest), { sameAs: undefined, asksAgain: undefined });
    const at = e.msgs.find((m) => m.id === newest.id)!, g = groupOf(e, at, true), has = titledNow(e, g), key = askedKey(has);
    if (has && key !== askedKey(newest) && has.asks !== w.title && !said.same?.some((n) => g.ids.some((id) => askedKey(e.msgs.find((m) => m.id === id)) === keyOf(e, n))))
      return { code: 'own', why: `his newest there is in the Request ${JSON.stringify(has.asks)}, which has its title: request="#${splitRequestKey(key!).req}" titles that one again` };
    return titleRequest(e, g, w) ? e.t : { code: 'nothing', why: 'title="..." is what opens a Request' };
  }
  const own = requestNamed(t, said.request), key = requestAt(e, said.request)?.key;
  if (!own && !key) return notHere(e, said.request, homes);
  if (own?.own || own?.post) return titleOwnHead(t, own.head, w) ?? { code: 'nothing', why: `#${said.request} has no title yet: title="..." gives it one` };
  const his = e.msgs.find((m) => askedKey(m) === key);
  if (!his) return { code: 'opener', why: `#${said.request} is the first post of ${t.id}, not a message of his` };
  return titleRequest(e, groupOf(e, his), w) ? e.t : { code: 'nothing', why: `#${said.request} is in no Request yet: title="..." opens it` };
}

/** The Request of a thread just opened for his chat takes its title: that of the messages it took, else its first post's. */
export async function titleOpened(taskId: string, thread: string, w: { title: string; about?: string }): Promise<void> {
  await writeTitles(taskId, thread, (home) => {
    const his = (home.messages as Msg[]).filter((m) => askedKey(m)), e = new Edit(home), newest = his.at(-1);
    if (newest && titleRequest(e, groupOf(e, newest), w)) return new Map([[home, withHisPlaces(e.t, { opens: true }, his)]]);
    const now = titleOwnHead(home, 'opener', w);
    return new Map(!now || now === home ? [] : [[home, now]]);
  });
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
    const key = requestAt(e, nos[0]!)?.key;
    if (!key) return notHere(e, nos[0]!, homes);
    // One of a named Request is in it. Between two of his with no title there is no Request to be in: the link stays what it was.
    const to = requestNamed(t, nos[0]!);
    if (to) return newest.asks || newest.re || newest.replyTo || newest.onQuestion ? t : withPlace(t, newest.id, to);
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
    const key = requestAt(e, n)?.key;
    if (!key) return notHere(e, n, homes);
    if (!e.msgs.some((m) => askedKey(m) === key)) return { code: 'opener', why: `#${n} is the first post of ${t.id}, not a message of his` };
    // He took it out of that question himself: his word stands over the agent's (request-apart.ts).
    if (key !== own && takenOutOf(e, own, key)) return { code: 'apart', why: `he made #${splitRequestKey(own).req} a request of its own, apart from #${n}` };
    if (key !== own) named.push(key);
  }
  if (!named.length) return { code: 'own', why: `#${splitRequestKey(own).req} is that message itself: name the earlier one it asks again` };
  // Said of the ones named, also where the box he typed in has them in one Request already.
  const again = [...new Set([...(newest.asksAgain ?? []), ...named.map((k) => firstOf(e, k).id)])];
  if (again.length !== (newest.asksAgain?.length ?? 0)) e.setMessage(e.msgs.indexOf(newest), { asksAgain: again });
  const order = e.keys();
  const place = (k: string) => order.indexOf(k);
  for (const key of named.sort((a, b) => place(b) - place(a))) {
    const [mine, other] = [rootOf(e, own), rootOf(e, key)];
    if (mine === other) continue;
    const [later, earlier] = place(mine) > place(other) ? [mine, other] : [other, mine];
    // His newest message points at the one named; a question already grouped is joined by its head.
    point(e, later, later === own ? newest.id : firstOf(e, later).id, standing(e, later === own ? key : earlier, newest).id);
  }
  return e.t;
}

const firstOf = (e: Edit, key: string): Msg => e.msgs.find((m) => askedKey(m) === key)!;
/** The message to point at for request `key`: a line of his that only leans on a later one is joined by that one, or the Request it is in would come apart (request-groups.ts); his newest message's own Request leans on nothing yet. */
function standing(e: Edit, key: string, newest: Msg): Msg {
  const first = firstOf(e, key);
  const g = groupOf(e, first);
  return headsOf(e.msgs).has(first.id) || g.ids.includes(newest.id) ? first : e.msgs.find((m) => m.id === g.head)!;
}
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

/**
 * `t` with the Request that stands on his message `join` one with the one that stands on `keep`, whichever is the older: what
 * same="#57" writes of his newest message, for any two (thread-one-request.ts). Both are heads of a Request (request-groups.ts),
 * which no pointer that counts is on, so no circle is made. Pure.
 */
export function askedAgainWith(t: OrgThread, keep: string, join: string): OrgThread {
  const e = new Edit(t), i = e.msgs.findIndex((m) => m.id === join), m = e.msgs[i]!;
  e.setMessage(i, { asksAgain: [...new Set([...(m.asksAgain ?? []), keep])] });
  point(e, askedKey(m)!, join, keep);
  return e.t;
}

/** The question of the newest grouped message of `his`, taken apart: every pointer that made it off. */
function ungrouped(e: Edit, his: readonly Msg[], thread: string): OrgThread | Why {
  const heads = headsOf(e.msgs);
  const last = [...his].reverse().find((m) => heads.has(m.id));
  if (!last) return { code: 'nothing', why: `no messages of his on ${thread} are grouped` };
  const head = heads.get(last.id);
  e.msgs.forEach((m, i) => { if (heads.get(m.id) === head && (m.sameAs !== undefined || m.asksAgain)) e.setMessage(i, { sameAs: undefined, asksAgain: undefined }); });
  return e.t;
}

/** The word a line is told of: agents are taught `request` alone. */
const wordOf = (what: Attr): string => (what === 'follows' ? 'request' : what);
const refusalOf = (thread: string, said: RequestWords, { what, code, why }: Why & { what: Attr }): SaidRefusal => {
  if (what === 'request') return { thread, what, code, text: `${thread}: its line's title for a Request was not written (${why}).` };
  const attr = `${wordOf(what)}="${said[what]!.map((n) => `#${n}`).join(' ')}"`;
  return { thread, what, code, text: `${thread}: its line's ${attr} was not applied (${why}), so his messages there stand as they were.` };
};
/** What a line that named a message of his by its place on the card is told, once its word was taken (requestAt). Pure. */
function meantOf(t: OrgThread, said: RequestWords, whats: readonly Attr[], refused: ReadonlyArray<{ what: string }>): SaidRefusal[] {
  const e = new Edit(t);
  return whats.filter((what) => !refused.some((r) => r.what === what)).flatMap((what) => [said[what] ?? []].flat().flatMap((n): SaidRefusal[] => {
    const at = typeof n === 'number' && n ? requestAt(e, n) : null;
    return at?.meant ? [{ thread: t.id, what, code: 'meant', text: meantWords(t.id, `${wordOf(what)}="#${n}"`, n as number, at.key) }] : [];
  }));
}
const noThread = (err: unknown): void => { if (!(err instanceof ThreadError && err.code === 'no_thread')) throw err; };
const isWhy = (x: OrgThread | Why): x is Why => 'why' in x && 'code' in x;

/** `t` with his messages `ids`, which this turn read and did not answer, noted so: what he asks after is another question (request-groups.ts askedTogether), though it is in the same Request. `apart`: a line of the turn named the message its words answer (notePassed). Pure but for the time. */
function withPassed(t: OrgThread, ids: ReadonlySet<string>, apart: boolean): OrgThread {
  const e = new Edit(t);
  notePassed(e, ids, new Date().toISOString(), apart);
  return e.changed ? e.t : t;
}

/** Write what the turn's lines say of his messages, each line once (the last line naming a thread wins); answers what was refused. `closing`: the threads this turn's lines closed. `his`: his messages of the turn, those it left waiting noted so; `places`: and put in the Request going on, not where another task holds the card. */
export async function writeRequestWords(taskId: string, cards: readonly CardTag[], saw: Saw, closing: ReadonlySet<string> = new Set(), his: HisInTurn = NO_HIS, places = true): Promise<SaidRefusal[]> {
  if (!requestResponseNow()) return [];
  // The last line of each thread, after what the turn said there for other Requests (CardTag `also`).
  const by = [...new Map(cards.filter((c) => saysOfHis(c) && !c.merge).map((c) => [c.thread, c])).entries()]
    .flatMap(([thread, c]) => [...(c.also ?? []), c].filter(titlesOrGroups).map((x) => [thread, x] as const));
  // Every line, one that says nothing of a Request too: his messages of the turn are in the one going on.
  const lines = new Map<string, CardTag[]>();
  for (const c of cards) if (!c.merge) lines.set(c.thread, [...(c.also ?? []), c]);
  const refused: SaidRefusal[] = [];
  const { writeThreadsFor, readThreads } = await import('./threads-store.js');
  // Read before they are put in one Request, where an answer to one would stand for the other.
  const file = his === NO_HIS ? undefined : await readThreads(taskId), ids = new Set(file ? [...lines.keys()].map((x) => threadIdNow(file, x)) : []);
  // One whose line says it is still owed was not passed over: the answer of its Request is its too, when it comes.
  const owed = new Set(file ? [...lines].flatMap(([x, cs]) => (cs.some((c) => c.owed) ? [threadIdNow(file, x)] : [])) : []);
  const waiting = new Set((file?.threads.filter((t) => ids.has(t.id)) ?? []).flatMap((t) => (owed.has(t.id) ? [] : leftWaiting(t as unknown as RequestThread, his(t).map((m) => m.id)))));
  for (const [thread, said] of by) {
    if (said.same || said.follows) refused.push(...await writeThreadsFor(taskId, (cur) => {
      const id = threadIdNow(cur, thread);
      const t = cur.threads.find((x) => x.id === id && !isPointerThread(x));
      // A line for a thread that is not here is refused as a whole line already (reply-card.ts cardLines).
      if (!t) return { file: cur, out: [] as SaidRefusal[] };
      const got = withRequestWords(t, { same: said.same, follows: said.follows }, saw, () => requestHomes(cur.threads), closing.has(thread));
      const out = [...got.refused.map((r) => refusalOf(t.id, said, r)), ...meantOf(t, said, ['same', 'follows'], got.refused)];
      if (got.t === t) return { file: cur, out };
      return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? got.t : x)) }, out, changed: { kind: 'updated' as const, threadId: t.id } };
    }));
    // On its own, as every title: no state, time or mark moves with it. A thread that is not here is refused as a whole line already.
    if (!titles(said)) continue;
    let no: SaidRefusal[] = [];
    await writeTitles(taskId, thread, (home, read) => {
      // A matter the agent raises itself opens no Request: the title would go on his last one, which has its own.
      if (said.request === 'new' && his !== NO_HIS && !his(home).length && goingOn(home)?.title) { no = [refusalOf(home.id, said, { what: 'request', code: 'nothing', why: 'he wrote nothing there in this turn' })]; return new Map(); }
      const got = withTitleWords(home, said, saw, () => requestHomes(read.threads), closing.has(thread));
      no = isWhy(got) ? [refusalOf(home.id, said, { what: 'request', ...got })] : meantOf(home, said, ['request'], []);
      return new Map(isWhy(got) || got === home ? [] : [[home, got]]);
    }).catch(noThread);
    refused.push(...no);
  }
  for (const [thread, of] of lines) {
    for (const { answersToo } of of) if (answersToo) await writeTitles(taskId, thread, (home) => { const now = withAnswerToo(home, answersToo); return new Map(now ? [[home, now]] : []); }).catch(noThread);
    // The step may run again: what its last run read is told.
    let on = thread, which: ReturnType<typeof namedStillWaits> = [];
    await writeTitles(taskId, thread, (home) => {
      const now = shut(home, closing.has(thread)) ? home : withPassed(!places ? home : withHisPlaces(home, { opens: of.some((c) => c.request === 'new'), joins: of.some((c) => !!c.follows?.length), along: of.find((c) => c.alongTo !== undefined)?.alongTo }, his(home)), waiting, of.some((c) => !c.kept && !!c.continues?.length));
      [on, which] = [home.id, of.flatMap((c) => namedStillWaits(now, c))];
      return new Map(now === home ? [] : [[home, now]]);
    }).catch(noThread);
    if (which.length) refused.push(waitsSaid(on, { which, how: 'again' }));
  }
  return refused;
}
