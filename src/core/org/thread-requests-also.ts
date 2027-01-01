/**
 * What a turn said on one card for more than one of his Requests. A line speaks for one place on a thread, the one it
 * names (thread-requests-said.ts); the turn's other answers there (CardTag `also`, turn-words.ts) are written here, each a
 * reply of its own under the Request its own line named (results for two Requests joined into one reply
 * would stand under neither). One small write before the line's own, so they stand whatever that line then comes to (a decision
 * the card asks already writes nothing). The line's own answer goes with them, for the line's write after it reads the
 * others as what he was answered last, and says the same words, which are stored once. A place that is none is told as any line's is, and its words stand under his
 * newest question. They are of the turn's end (`at`), not of the write: a message he sent since is answered by none of
 * them, and a turn read twice files them once.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow } from '../../lib/card-turn.js';
import { replyPartText, type ReadOfHis } from './reply-part.js';
import { saidOfLine, type StoredAt } from './reply-said.js';
import { asksAnswer, waitsForAnswer } from './thread-answer-facts.js';
import { answerMark, FIRST_ROUND, isPointerThread, isTold, requestKey, splitRequestKey, type RequestThread, type ThreadReply } from './thread-requests.js';
import { Edit, unreadByNode } from './thread-requests-edit.js';
import { answersNone, fileOne, kindSaid, storedOnce, tellWaiting, unnamedPlace, type Filing } from './thread-requests-replies.js';
import { keyOf, requestHomes, validateSaid, type RequestHomes, type SaidRefusal } from './thread-requests-said.js';
import type { ThreadMessage } from './thread-message-types.js';
import { reachedAt } from './thread-reply-standing.js';
import { says, standsIn } from './thread-text-stands.js';
import { threadIdNow, type OrgThread } from './threads-model.js';
import type { TurnWrite } from './turn-write-mark.js';
import { turnWritingNow } from './turn-wrote.js';
import { answerStands } from './request-groups.js';
import { asItWaits, keepAsWaited, leftBefore, namedAlone, unnamedAnswer, waitsOnceBack, waitsSaid } from './unnamed-answer.js';

/** `at`: the turn's end. `filedAt`: the write's time. `newsOnly`: a done line's words are a result he has not read (card-line-below.ts saidThere). `readTo`: what the turn before this one had read (SaidLine.readTo). */
interface AlsoWrite { at: string; filedAt: string; homes: () => RequestHomes; turn: TurnWrite | null; newsOnly?: boolean; readTo?: string; unread?: Unread; unsure?: Unsure; /** What the turn read of his there. */ his?: ReadOfHis }
/** The threads where nothing says which of his lines the session took (reply-queued.ts queueUnsure). */
type Unsure = (t: OrgThread) => boolean;
/** His messages the turn had not read, beside those the store knows of (thread-requests-edit.ts unreadByNode): still in the session's queue. */
type Unread = (t: OrgThread, m: ThreadMessage) => boolean;

/**
 * The card as the turn that ended at `w.at` could read it: without what he wrote after, or what had not reached it. A message
 * with an answer was read. Of a Request a line names, what had reached the turn was; where none of it had, the turn knew it
 * from the card, up to the end (a line added while the agent works must not read as answered by words written before
 * the agent saw it). `late`: his newest is one of those left
 * out, and surely: where nothing says which of his lines the session took, only one he wrote after the end is. Pure.
 */
export function asTurnRead(t: OrgThread, named: ReadonlySet<number>, w: { at: string; unread?: Unread | undefined; unsure?: Unsure | undefined }): { t: OrgThread; late: boolean } {
  type Numbered = ThreadMessage & { req?: number; replies?: unknown[] };
  const waits = (m: ThreadMessage): boolean => unreadByNode(m) || !!w.unread?.(t, m), by = (m: ThreadMessage): boolean => m.at <= w.at;
  const reached = (m: ThreadMessage): boolean => by(m) && (!waits(m) || !!m.delivery?.seen);
  const reqs = (of: (m: ThreadMessage) => boolean): Set<number | undefined> => new Set(t.messages.filter(of).map((m) => (m as Numbered).req));
  const some = reqs(reached), then = reqs(by);
  const out = new Set(t.messages.filter((m) => {
    const { req, replies } = m as Numbered;
    const knew = req !== undefined && named.has(req) && (reached(m) || (!some.has(req) && (by(m) || !then.has(req))));
    return !knew && !m.answer && !replies?.length && (!by(m) || waits(m));
  }));
  if (!out.size) return { t, late: false };
  const newest = t.messages.at(-1)!;
  return { t: { ...t, messages: t.messages.filter((m) => !out.has(m)) }, late: out.has(newest) && (newest.at > w.at || !w.unsure?.(t)) };
}

/** The Requests these lines name: read by the turn, whatever the store knows of them. */
const namedBy = (lines: readonly CardTag[]): Set<number> => new Set(lines.flatMap((c) => { const l = saidOfLine(c); return [...(l?.reqs ?? []), ...(l?.replaces ? [l.replaces.req] : [])]; }));

/**
 * `t` with the turn's other answers there filed, then the line's own words (`own`), itself when they stand already; and what
 * is told: the places refused, and the Requests that wait on when he wrote after the turn, for no write after this one says it,
 * or where words here answer none. `ownNone`: the line's own words do. Pure.
 */
export function withAlso(t: OrgThread, also: readonly CardTag[], own: CardTag | null, w: AlsoWrite): { t: OrgThread; refused: SaidRefusal[]; ownNone?: true } {
  const lines = own ? [...also, own] : also, read = asTurnRead(t, namedBy(lines), w), was = leftBefore(read.t, w.readTo, w.filedAt);
  const e = new Edit(was), refused: SaidRefusal[] = [], filed: Array<{ key: string; name: string; keys: string[]; named: boolean; byLine: boolean }> = [];
  const sid = w.turn?.sid, write = w.turn?.row ?? w.turn?.call;
  let none = false, ownNone: true | undefined;
  // The turn's replies that a line above has: each is one line's, for an answer said again after its correction is a new one.
  const taken = new Set<string>(), slotted = new Set<number>();
  // What the turn said last of each Request: the very same words after them say nothing more.
  const last = new Map<string, string>();
  // Such a line is filed after those that name what they answer: what waits then is what none of them answered.
  const asksNone = w.his === 'none' || w.his === 'press', names = (c: CardTag): boolean => namedBy([c]).size > 0;
  for (const c of asksNone ? [...lines.filter(names), ...lines.filter((c) => !names(c))] : lines) {
    const text = replyPartText(c.part), line = text ? saidOfLine({ ...c, thread: t.id }) : null;
    if (!text || !line) continue;
    const { done, ...news } = line, said = w.newsOnly ? news : line;
    const { place, refused: no } = validateSaid(e, said, was, w.homes);
    // Where the line says more than this, its own place is told where it is named (ownPlaces), or by its own write.
    if (c !== own || !also.length) refused.push(...no);
    // The same end read again: filed already, wherever his newest question is by now. The same words named for two are two answers.
    if (place && last.get(place.key) === text) continue;
    const before = e.keys().flatMap((k) => e.head(k)!.replies().filter((r) => r.at === w.at && r.text === text && !taken.has(`${k} ${r.name}`) && (!place || k === place.key || !!r.for?.includes(splitRequestKey(place.key).req))).map((r) => ({ k, id: `${k} ${r.name}` })))[0];
    if (before) { taken.add(before.id); last.set(before.k, text); continue; }
    const newest = e.askedBy(w.at);
    // Nothing of his there the turn could read: its words answer none, and the card keeps none that do.
    if (!place && !newest) { if (read.late) refused.push({ thread: t.id, what: 'answers', code: 'nothing', text: `${t.id}: these words are not kept on the card: his message there came after them. Say them again if they answer it.` }); continue; }
    // A line that is the turn's only answer there and names none stands for the Request that waited, as anywhere (unnamed-answer.ts). Beside others it is his newest one's,
    // but for a turn that read no question of his: with several left waiting it stands for none. A turn that read one answers that one, as on the writer's own card.
    const bound = c.asked === undefined ? Infinity : e.msgs.findIndex((m) => m.id === c.asked);
    const one = place || c.asked !== undefined || isTold(said) || (also.length && !asksNone) ? null : unnamedAnswer(e.t as unknown as RequestThread, w.his === 'press'), his = w.his === 'asks' && !!one?.which.length, free = his ? null : one, stands = also.length && !free?.which.length ? null : free;
    // Words beside others that name none are for his newest question, and for those that wait with it; standing for none, they list none.
    const beside = !place && !stands && c.asked === undefined && (also.length || his) && said.kind === 'answer' && !isTold(said) ? standsWith(was, newest!, namedBy(lines), w.readTo) : [];
    const { replaces, for: others = beside.length ? beside : undefined } = place ?? {};
    // A correction, and what is said after it, goes into no words before it.
    const alone = !!c.replaces || lines.slice(0, lines.indexOf(c)).some((x) => !!x.replaces);
    const given: Filing = {
      at: w.at, text, ...(alone ? { alone } : {}), ...kindSaid(said, { kind: 'answer' }, w.at), from: 'answer', now: true, ...(sid ? { sid, ...(write ? { write } : {}) } : {}),
      ...(place && !replaces ? { named: true as const } : {}), ...(others ? { for: others } : {}), ...(replaces ? { replaces, corrects: true as const } : {}),
    };
    const words = c.owed ? answersNone(given) : given;
    if (stands?.which.length && !c.owed) { none = true; if (c === own) ownNone = true; }
    // One that names its Request takes there the same words, said before with no name.
    const [key, ev] = stands || (c.asked !== undefined && !place) ? unnamedPlace(e, words, stands?.to ?? [], undefined, newest!) : place && !also.length ? storedOnce(e, words, [place.key]) : [place?.key ?? newest!, words];
    const head = e.head(key), { node } = splitRequestKey(key);
    if (!head) continue;
    const its = new Set([key, ...(ev.for ?? []).map((n) => requestKey(n, node))]);
    const byEnd = (keys: ReadonlySet<string>) => e.msgs.flatMap((m, i) => (i <= bound && m.req !== undefined && keys.has(requestKey(m.req, m.reqNode)) && m.at <= w.at && !unreadByNode(m) ? [i] : []));
    // The reply hangs on his newest message there the turn could have read.
    const to = byEnd(new Set([key])).at(-1);
    // The same short words he was told before he wrote that message ("Done.") are no answer to it.
    const older = to !== undefined && head.replies().some((r) => r.placed && r.at < e.msgs[to]!.at && says(r.text, text));
    fileOne(head, e.round(key, FIRST_ROUND), { ...ev, ...(to !== undefined && (older || to !== head.last()) ? { to } : {}) }, w.filedAt, true, () => []);
    const now = e.head(key)!.replies().filter((r) => r.at === w.at && r.text === text).at(-1);
    if (now) { filed.push({ key, name: now.name, keys: [...its], named: !!place, byLine: !!place && !replaces && !said.kept }); taken.add(`${key} ${now.name}`); last.set(key, text); }
    if (said.kind !== 'answer' || ev.noAnswer) continue;
    // His messages these words answer take them, unless an earlier turn answered them: of several said for one, the last.
    const answer = { text, at: w.at, part: true as const, ...(sid ? { sid } : {}) };
    for (const i of byEnd(its)) if ((waitsForAnswer(was, e.msgs[i]!) || slotted.has(i)) && !e.msgs[i]!.answer?.handedTo) { slotted.add(i); e.setMessage(i, { answer, answerFiled: answerMark(answer) }); }
  }
  if (!e.changed) return { t, refused };
  // His other questions there wait on, as after any words filed (unnamed-answer.ts).
  namedAlone(e, was as unknown as RequestThread, filed, w.filedAt);
  const byLine = filed.some((f) => f.byLine);
  keepAsWaited(e, was as unknown as RequestThread, w.filedAt, w.readTo, byLine);
  const waits = read.late || (none && also.length) ? tellWaiting(e, was as unknown as RequestThread, filed, { none, again: false, apart: byLine, cardIs: own?.state }, w.filedAt, undefined) : null;
  if (waits) refused.push(waitsSaid(t.id, waits));
  // What he wrote after goes back where it was.
  const now = new Map(e.t.messages.map((m) => [m.id, m]));
  return { t: was === t ? e.t : { ...e.t, messages: t.messages.map((m) => now.get(m.id) ?? m) }, refused, ...(ownNone ? { ownNone } : {}) };
}

/**
 * The lines with the place of their own words named, where the turn answered other Requests of the card too and these words
 * name none: his newest question up to the turn's end, as `withAlso` files such words. Left to the card's own rule they
 * would be stored nowhere once a newer message arrives before the end is read: the other answer, stored first, reads as
 * the last one given. A place the line named and the card does not take goes to `told`. Where the turn read no question of his
 * (`readHis`) and several wait, they answer none, and no place is named (withAlso). Pure.
 */
export function ownPlaces(threads: readonly OrgThread[], cards: readonly CardTag[], at: string, told: SaidRefusal[], unread?: Unread, readHis?: ReadHis): CardTag[] {
  return cards.map((c) => {
    const t = c.also?.length && !c.merge && !closesNow(c) && replyPartText(c.part) ? threads.find((x) => x.id === c.thread && !isPointerThread(x)) : undefined, line = t && saidOfLine(c);
    if (!t || !line || line.kind === 'ask' || isTold(line)) return c;
    const his = readHis?.(t);
    const was = asTurnRead(t, namedBy([...c.also!, c]), { at, unread }).t, e = new Edit(was), { place, refused } = validateSaid(e, line, was, () => requestHomes(threads));
    const key = place ? null : e.askedBy(at), req = key ? splitRequestKey(key).req : 0;
    if (!key || keyOf(e, req) !== key) return c;
    told.push(...refused);
    if ((his === 'none' || his === 'press') && unnamedAnswer(was as unknown as RequestThread, his === 'press')?.which.length) return c;
    const { replaces: _none, ...rest } = c, text = replyPartText(c.part)!, stood = e.head(key)!.replies().filter((r) => r.at === at && r.text === text).at(-1)?.for ?? [];
    return { ...rest, continues: [...stood, req], kept: true as const };
  });
}

/**
 * The other questions words under the Request `key` stand for when their line names none: those that wait with his newest one there, asked together
 * (request-groups.ts answerStands), but one a line of the turn names (`named`) and one an earlier turn read and left (`readTo`: what the last one had read, when known). Unlisted on the reply (ThreadReply.for), only the card's state said they were
 * answered: his next question put the card at work, and they read "No reply yet" again. Pure.
 */
export function standsWith(was: OrgThread, key: string, named: ReadonlySet<number>, readTo: string | undefined): number[] {
  const t = was as unknown as RequestThread, its = t.messages.filter((m) => m.req !== undefined && !m.reactsTo), newest = its.filter((m) => requestKey(m.req!, m.reqNode) === key).at(-1);
  if (!newest) return [];
  const stands = answerStands(asItWaits(t)), waits = new Set(waitsOnceBack(t, its.map((m) => m.id)));
  return [...new Set(its.filter((m) => waits.has(m.id) && !(readTo && reachedAt(m) <= readTo) && m.req !== newest.req && m.reqNode === newest.reqNode && !named.has(m.req!) && stands(newest.id, m.id)).map((m) => m.req!))];
}

/**
 * The line `c` for a card another task holds, the turn's only answer there, with the questions its words stand for where it names none. On the writer's
 * own card the part's filing lists them (reply-part-answers.ts). Pure.
 */
export function withAllAnswered(t: OrgThread, c: CardTag, at: string, unread?: Unread, readTo?: string): CardTag {
  const line = replyPartText(c.part) ? saidOfLine({ ...c, thread: t.id }) : null;
  if (!line || line.kind !== 'answer' || isTold(line) || line.reqs?.length || line.replaces || c.also || c.byId || closesNow(c)) return c;
  const was = asTurnRead(t, new Set(), { at, unread }).t, key = new Edit(was).askedBy(at), others = key ? standsWith(was, key, new Set(), readTo) : [];
  return others.length ? { ...c, continues: [...others, splitRequestKey(key!).req], kept: true } : c;
}

/**
 * The words of `c`, a line's only answer, stand on `t`: said since `since` (nothing older counts, for "Done." is said of many
 * things). `named`: under a Request the line names, said after all he had asked there by the turn's end (that time). Answers the newest message that says them. Pure.
 */
function standsThere(t: OrgThread, c: CardTag, how: { since?: (r: ThreadReply) => boolean; named?: string }): StoredAt | boolean {
  const text = replyPartText(c.part)!, e = new Edit(t), line = saidOfLine({ ...c, thread: t.id });
  const place = line && validateSaid(e, line, t, () => new Map()).place, of = place && [place.key, ...(place.for ?? []).map((n) => requestKey(n, splitRequestKey(place.key).node))];
  if (how.named && !of) return true;
  const asked = how.named ? e.msgs.filter((m) => m.req !== undefined && of!.includes(requestKey(m.req, m.reqNode)) && m.at <= how.named! && !unreadByNode(m) && asksAnswer(m)).reduce((at, m) => (m.at > at ? m.at : at), '') : '';
  const its = e.keys().flatMap((k) => e.head(k)!.replies().map((r) => ({ r, k, on: [k, ...(r.for ?? []).map((n) => requestKey(n, splitRequestKey(k).node))] }))).reverse();
  const one = its.find(({ r, on }) => !r.noAnswer && (standsIn(text, r.text) || says(text, r.text)) && (!of || of.some((k) => on.includes(k))) && r.at >= asked && (!how.since || how.since(r)))
    ?? (of ? undefined : its.find(({ r }) => !!r.noAnswer && (standsIn(text, r.text) || says(text, r.text)) && !!how.since?.(r)));
  return !!one && { key: one.k, name: one.r.name };
}

/** A line whose words are an answer for him and no decision, merge or close, which file their own. */
const answersAlone = (c: CardTag): boolean => { const l = !c.merge && c.state !== 'needs' && !closesNow(c) && replyPartText(c.part) ? saidOfLine(c) : null; return !!l && !isTold(l); };

type ReadHis = (t: OrgThread) => ReadOfHis | undefined;
/** `newsOnly`, `readTo`, `unread`, `unsure`: AlsoWrite's. `readHis`: what the turn read of his there, before any of its lines is written; words on a message of his its own write files under it (reply-part-answers.ts). Not given: not known. */
interface AlsoOpts { newsOnly?: boolean; readTo?: string; unread?: Unread; unsure?: Unsure; readHis?: ReadHis }
/** `stored`: the threads whose line's only answer, or its own words where they answer none, stand now, so the line's own write files it no more (SaidLine.stored). `opened`: run once the lines are written, for the cards that were closed. `kept`: run last, for the words no write of the line's stored; `asked`: the threads whose decision, asked by the turn's thread_update, left the line its latest alone (reply-card-op.ts StaysUp). */
export interface AlsoAfter { stored: ReadonlyMap<string, StoredAt>; opened: () => Promise<void>; kept: (asked?: ReadonlySet<string>) => Promise<void> }

/**
 * Write what the turn's lines hold for other Requests than their own (`cards`' `also`), and their own answer, on `node`'s
 * threads: what was refused goes to `out.said`, each thread written to `out.changed`. A closed thread takes nothing yet, for
 * its line may open it.
 *
 * And a line's only answer, where a newer message came after the turn could read it: a card with a newer message takes no
 * state of the turn's, so with an earlier Request answered the words would be stored nowhere and nobody told; on another
 * task's card they would stand under the later question. A message may arrive while the lines are written too: `kept` looks
 * once more, and files the words a line names a Request for that has none of them: said before for another, they change
 * nothing on the card.
 */
export async function writeAlso(node: string, cards: readonly CardTag[], at: string, out: { said: SaidRefusal[]; changed?: string[] }, opts: AlsoOpts = {}): Promise<AlsoAfter> {
  const { readHis, ...how } = opts, closed: CardTag[] = [], stored = new Map<string, StoredAt>(), alone = cards.filter((c) => !c.also?.length && answersAlone(c));
  const store = await import('./threads-store.js'), began = new Date().toISOString();
  // Said by this turn: after what the one before it had read, or by a write since this began.
  const since = (r: ThreadReply): boolean => r.filedAt >= began || (!!how.readTo && r.at > how.readTo);
  const of = (threads: readonly OrgThread[], id: string): OrgThread | undefined => threads.find((x) => x.id === id && !isPointerThread(x));
  const write = async (given: readonly CardTag[], last: boolean): Promise<void> => {
    if (!given.length) return;
    const turn = await turnWritingNow();
    for (const c of given) await store.writeThreadsFor(node, (cur) => {
      const t = of(cur.threads, threadIdNow(cur, c.thread));
      // A line for a thread that is not here is refused as a whole line already (reply-card.ts cardLines).
      if (!t) return { file: cur, out: undefined };
      if (t.closed && !last) { closed.push(c); return { file: cur, out: undefined }; }
      const { also, ...own } = c;
      const got = withAlso(t, also ?? [], own.state === 'needs' || own.merge || closesNow(own) ? null : own, { at, filedAt: new Date().toISOString(), homes: () => requestHomes(cur.threads), turn, ...how, his: readHis?.(t) });
      out.said.push(...got.refused);
      const stands = (!also || got.ownNone) && standsThere(got.t, c, { since });
      if (stands && stands !== true) stored.set(c.thread, stands);
      if (got.t === t) return { file: cur, out: undefined };
      out.changed?.push(t.id);
      return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? got.t : x)) }, out: undefined, changed: { kind: 'updated' as const, threadId: t.id } };
    });
  };
  /** A line's only answer, on the cards where `when` says so. */
  const only = async (when: (t: OrgThread, c: CardTag, late: boolean) => boolean): Promise<void> => {
    if (!alone.length) return;
    const file = await store.readThreads(node);
    await write(alone.filter((c) => { const t = of(file.threads, threadIdNow(file, c.thread)); return !!t && !t.closed && when(t, c, asTurnRead(t, namedBy([c]), { at, ...how }).late); }), true);
  };
  await write(cards.filter((c) => c.also?.length), false);
  await only((t, _c, late) => late && (!!how.newsOnly || (readHis?.(t) ?? 'none') === 'none')); // on a card another task holds no other write files them
  return { stored, opened: () => write(closed.splice(0), true), kept: (asked) => only((t, c, late) => (late || asked?.has(t.id) ? !standsThere(t, c, { since }) : !standsThere(t, c, { named: at }))) };
}
