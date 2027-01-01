/**
 * A turn's words, joined in ONE place (2026-12-24). The card's words and his question's words
 * were joined by two rules (the lines a merge left behind, and the messages between two merges); wherever the two
 * came out different, both texts were stored and one answer stood in two replies. Now each line's words are one piece
 * with its place in the turn (turnLines), each piece lands on one thread (turnPieces), and every reader joins the
 * pieces it reads, sorted by place, by the turn's one rule (joined: lib/card-turn-join.ts joinTurnWords):
 *  - the card: every piece on its thread (cardsWithWords, for reply-card-merged.ts before and after the merges);
 *  - his question: the same pieces, all of them when the turn answers one question there; when it answers several,
 *    each piece goes with one of them (reply-part-answers.ts partByMessage), and none is left out.
 * A decision he answered while the turn still ran keeps its words on its own message: the turn's end files the others alone (answered-in-turn.ts).
 * A piece already said is known by its sentences (joinTurnWords), never by the letters of another text ("No" is not
 * said by "Note the frost"). Pure.
 */
import { namesToo } from './answers-too.js';
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow, joinTurnWords, namesRequest, onlyTells, takesTurnWords } from '../../lib/card-turn.js';
import { plainStateLine } from '../../lib/card-merge-line.js';
import { cardsNow, lineSlot, mergeDoneAlready, saysTheDecision } from './reply-card-decision.js';
import { REPLY_PART_MAX, replyPartText } from './reply-part.js';
import { withNumbers } from './request-by-id.js';
import { mergeLineRefused } from './thread-agent-files-switch.js';
import { Edit } from './thread-requests-edit.js';
import { validateSaid } from './thread-requests-said.js';
import { threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';
import { newsAtWork } from './reply-said.js';
import { says } from './thread-text-stands.js';

/** One line of the turn, as the threads were before its merges: its message (`msg`) and its place in the turn (`at`). */
export interface TurnLine { c: CardTag; msg: number; at: number }
/** One line's words, and the thread they land on. */
export interface TurnPiece extends TurnLine { to: string; text: string }

/** Lines a message may hold: a place is its message, then its line. */
const LINE_SCALE = 10_000;
const placeOf = (msg: number, line: number): number => msg * LINE_SCALE + line;

/** Lines given with no messages, each at its place in the list. Pure. */
export const linesInOrder = (cards: readonly CardTag[]): TurnLine[] => cards.map((c, i) => ({ c, msg: 0, at: i }));
/** Lines given message by message, oldest first. Pure. */
export const linesByMessage = (blocks: readonly (readonly CardTag[])[]): TurnLine[] => blocks.flatMap((b, msg) => b.map((c, j) => ({ c, msg, at: placeOf(msg, j) })));

/** A decision a merge line carried, as `thread`'s own decision line. Pure. */
export const unridden = ({ rides: _r, ...c }: CardTag, thread: string): CardTag => ({ ...c, thread });

/** Which merge lines merge nothing here (mergeLineRefused, and not done already), and such a line as its own thread's words. */
const refusedHere = (file: ThreadsFile) => {
  const refused = (m: CardTag): boolean => mergeLineRefused(m) && !mergeDoneAlready(file, m);
  return { refused, asRead: (c: CardTag): CardTag => (refused(c) ? { thread: c.thread, part: c.part } : c) };
};

/**
 * The turn's lines (`reads`, its messages oldest first), named as the threads are in `file` (before the turn's merges are
 * written), one per thread a message as the reader keeps them (cardsNow, which tells the others). A merge line done
 * already stays, for its words. One that merges nothing (mergeLineRefused) is its own thread's words, and the decision it
 * carried its own thread's. Pure.
 */
export function turnLines(file: ThreadsFile, reads: ReadonlyArray<{ cards: readonly CardTag[] }>): TurnLine[] {
  const { refused, asRead } = refusedHere(file);
  return reads.flatMap((r, msg) => {
    const slots = r.cards.map((c) => { const [now] = cardsNow(file, [c]); return lineSlot(now ?? { thread: threadIdNow(file, c.thread), merge: c.merge }); });
    const off = new Set(r.cards.filter(refused).map((m) => m.thread));
    return [...cardsNow(file, r.cards), ...r.cards.filter((c) => mergeDoneAlready(file, c))]
      .map((c) => ({ c: c.rides && off.has(c.rides) ? unridden(c, c.rides) : asRead(c), msg, at: placeOf(msg, Math.max(0, slots.lastIndexOf(lineSlot(c)))) }))
      .sort((a, b) => a.at - b.at);
  });
}

/**
 * `lines` with the words a card of the turn was given that stand above no line of its own (reply-card-earlier.ts: the whole
 * text of a message with no line, or the text below the last one): a line of the turn's last message. Pure.
 */
export function withGivenWords(file: ThreadsFile, lines: readonly TurnLine[], cards: readonly CardTag[], messages: number): TurnLine[] {
  const on = new Set(turnPieces(file, lines, cards).map((p) => p.to));
  const worded = new Set(lines.filter((l) => replyPartText(l.c.part)).map((l) => lineSlot(l.c)));
  const given = cards.filter((c) => replyPartText(c.part) && !worded.has(lineSlot(c)) && (c.merge || !on.has(c.thread)));
  const msg = Math.max(0, messages - 1);
  const { asRead } = refusedHere(file);
  return [...lines, ...given.map((c, i) => ({ c: asRead(c), msg, at: placeOf(msg, LINE_SCALE / 2 + i) }))];
}

/**
 * Where a merge line's words land at the turn's end: the one rule every reader of them asks (landsOn here, and
 * reply-card-merged.ts writeMerges, which tells a refusal). `after`: the threads once the turn's merges are written (or,
 * for a merge done before, as they are).
 *  - its thread is on another thread now (merged by this line, or before the turn's end by the session's own
 *    thread_update or an earlier turn): there, the thread his message is on (`to`);
 *  - its thread went to another task's Threads (thread-tree-merge.ts mergeAcrossNodes, or a move before): where it
 *    lives there, the thread it was merged into (`to`; reply-part-answers.ts filePartAnswers files them on that node);
 *  - the merge was refused: on the target's own line of the turn's `lines` that takes them (takesTurnWords), if it has
 *    one (`to`); else filed nowhere, and the merge's refusal says so (`nowhere`: writeMerges), never silent.
 * Null for a line with no words, or no merge line. 2026-12-11, review answer-once r1 (A M2, B M1). Pure.
 */
export function mergeWordsLand(after: ThreadsFile, c: Pick<CardTag, 'thread' | 'merge' | 'part'>, lines: readonly CardTag[]): { to: string } | { told: 'nowhere' } | null {
  if (!c.merge || !replyPartText(c.part)) return null;
  const moved = after.threads.find((t) => t.id === c.thread)?.movedTo;
  if (moved) return { to: moved.merged ?? c.thread };
  const now = threadIdNow(after, c.thread);
  if (now !== c.thread) return { to: now };
  const target = threadIdNow(after, c.merge);
  return lines.some((y) => y.thread === target && !y.merge && !!y.state && takesTurnWords(y)) ? { to: target } : { told: 'nowhere' };
}

/** The thread line `c`'s words land on in `after`, or undefined for none. `merged`: the threads merged now, when the caller knows them (a line of any other keeps its own id). Pure. */
function landsOn(after: ThreadsFile, c: CardTag, cards: readonly CardTag[], merged?: ReadonlySet<string>): string | undefined {
  const land = (m: Pick<CardTag, 'thread' | 'merge' | 'part'>) => { const to = mergeWordsLand(after, m, cards); return to && 'to' in to ? to.to : undefined; };
  if (c.merge) return land(c);
  if (c.rides && threadIdNow(after, c.rides) !== threadIdNow(after, c.thread)) {
    // The merge its decision rode did not go through here: on another node the decision is written there with its words (writeMerges).
    return after.threads.find((t) => t.id === c.rides)?.movedTo ? undefined : land({ thread: c.rides, merge: c.thread, part: c.part });
  }
  return !merged || merged.has(c.thread) ? threadIdNow(after, c.thread) : c.thread;
}

/** The words of `lines`, each piece once with the thread it lands on in `after`, in the order of the turn. `cards`: the lines written. Pure. */
export function turnPieces(after: ThreadsFile, lines: readonly TurnLine[], cards: readonly CardTag[], merged?: ReadonlySet<string>): TurnPiece[] {
  return lines.flatMap((l) => {
    const text = replyPartText(l.c.part);
    const to = text ? landsOn(after, l.c, cards, merged) : undefined;
    return to ? [{ ...l, to, text }] : [];
  }).sort((a, b) => a.at - b.at);
}

/** The pieces as one text, by the turn's rule: THE join of a turn's words. One piece stays whole (its card's own cut tells it); several cut to the cap say how long they were (`turnTotal`). Pure. */
export function joined(pieces: readonly TurnPiece[]): Pick<CardTag, 'part' | 'turnTotal'> {
  if (pieces.length === 1) return { part: pieces[0]!.text };
  const { words, total } = joinTurnWords(pieces.map((p) => p.text), { max: REPLY_PART_MAX });
  return { part: words, ...(total !== undefined ? { turnTotal: total } : {}) };
}

/** The reply words of `c` alone, as a line of `to` with no state (card-line-below.ts: a merge written on another node). Pure. */
export const carrierOf = (c: CardTag, to: string): CardTag => ({ thread: to, part: c.part!, ...(c.turnTotal !== undefined ? { turnTotal: c.turnTotal } : {}) });

/** A piece a thread's own state line in the turn stands under: that line's own words. */
const ownPiece = (p: TurnPiece): boolean => !p.c.merge && !!p.c.state && p.c.thread === p.to;
/** The state of a close or decision line left behind by a merge: its words keep that reading (reply-part-answers.ts). */
const leftState = (p: TurnPiece): string | undefined => (!p.c.merge && p.c.state && p.c.thread !== p.to && !plainStateLine(p.c) ? p.c.state : undefined);

/**
 * Words that are news for him: an answer's, an update's, or those of a line at work that does not say they are nothing for him (reply-said.ts). A done line they join says nothing new only of its own
 * words, so the card is his to read.
 */
const isNews = (p: TurnPiece): boolean => !p.c.merge && (p.c.state === 'answered' || !!p.c.update || (newsAtWork(p.c) && !!p.text.trim()));
/**
 * What a line says once it holds words an earlier line of the turn gave as news. A working or waiting line that ends the
 * turn after a result (a done line's too) or a decision's words is an update: news while the work goes on (2026-12-24:
 * "answered", then "working" in one turn, lost the answer as holding words).
 */
function saysOfAll(into: CardTag, on: readonly TurnPiece[]): Partial<CardTag> {
  if (into.state === 'done') return on.some(isNews) ? { state: 'answered' } : {};
  if (into.state !== 'working' && into.state !== 'waiting') return {};
  return on.some((p) => isNews(p) || (!p.c.merge && (p.c.state === 'done' || p.c.state === 'needs'))) ? { update: true } : {};
}

/**
 * The place a line's words take on `t`, as one key; '' for a line that names none, or none `t` takes (validateSaid): a
 * refused place is no place, so those words belong with the ones that name none. As written on a thread not known here.
 * `endedAt`: the turn's end. A correction names a reply said before it, so the same end read again reads as it did.
 */
function placeKey(c: CardTag, t: OrgThread | undefined, endedAt = ''): string {
  if (!namesRequest(c)) return '';
  if (!t || t.movedTo) return JSON.stringify([[...(c.continues ?? [])].sort((a, b) => a - b), c.replaces ?? null, c.byId?.continues ?? null, c.byId?.replaces ?? null]);
  const had = <T extends object>(x: T): T => ({ ...x, replies: (x as { replies?: Array<{ at: string }> }).replies?.filter((r) => r.at < endedAt) });
  const then = c.replaces && endedAt ? { ...t, messages: t.messages.map(had), ...(t.opener ? { opener: had(t.opener) } : {}) } : t;
  const { place } = validateSaid(new Edit(then), { thread: t.id, kind: 'answer', ...(c.continues ? { reqs: c.continues } : {}), ...(c.replaces ? { replaces: c.replaces } : {}) }, undefined, () => new Map());
  return place ? JSON.stringify(place) : '';
}
/** `place` (placeKey) of a correction, as the key of the Request it is of: what the other answers there have. */
function withoutReplaces(c: CardTag, place: string, t: OrgThread | undefined): string {
  const { replaces, byId } = c, was = byId?.replaces;
  if (!t || t.movedTo) return placeKey({ ...c, replaces: undefined, continues: [...new Set([...(c.continues ?? []), ...(replaces ? [replaces.req] : [])])], ...(byId ? { byId: { continues: byId.continues ?? (was ? [was.id] : undefined) } } : {}) }, t);
  if (!place) return '';
  const { replaces: _r, ...rest } = JSON.parse(place) as { replaces?: string };
  return JSON.stringify(rest);
}
/** What the lines say of the Requests, their words' and his newest message's, the last one's of each; every number a line continues, so one that is none is told. */
function saidOfRequests(on: readonly TurnPiece[]): Partial<CardTag> {
  const continues = [...new Set(on.flatMap((p) => p.c.continues ?? []))];
  const ids = [...new Set(on.flatMap((p) => p.c.byId?.continues ?? []))], byId = Object.assign({}, ...on.map((p) => p.c.byId), ids.length ? { continues: ids } : {}) as NonNullable<CardTag['byId']>;
  const all = on.map(({ c: { replaces, same, follows, asks, request, requestTitle, requestAbout } }) => Object.fromEntries(Object.entries({ replaces, same, follows, asks, request, requestTitle, requestAbout }).filter(([, v]) => v !== undefined)));
  return Object.assign({}, ...all, continues.length ? { continues } : {}, Object.keys(byId).length ? { byId } : {});
}

/**
 * The turn's words on one thread (`t`; `on`: its pieces, in order) by the Request each line names, or null when no line
 * names one, as nearly always. A turn is one line per thread, its last one's, so an earlier line's continues was lost and its
 * words went where the last line's did (2026-12-26: a late result for #28, then the answer to #80, were one reply under
 * neither; and a result named for #36, then a plain line, went to his newest question). The last group is the line's own.
 *  - A line that names none is for his newest question, with a line that names that one, also one that only tells (joined
 *    to the answer to an older question, such words would leave his newest with none).
 *  - One that says again what a named line said goes with that line.
 *  - A decision holds the words that name none, as one message that says it all and asks; never an answer that names its Request.
 *  - Words another of his messages came after (CardTag `asked`) are apart from what was said once that one was read, and words with the
 *    answer still owed (`owed`) from those that answer.
 * A close and a merge's words are never taken apart: they are the line's own, which is the turn's last. Pure.
 */
function byRequest(on: readonly TurnPiece[], t: OrgThread | undefined, endedAt?: string): TurnPiece[][] | null {
  const decides = (p: TurnPiece) => p.c.state === 'needs';
  if (!on.some((p) => namesRequest(p.c) || p.c.asked !== undefined || (p.c.owed && on.length > 1)) || !on.every((p, i) => ownPiece(p) && (i === on.length - 1 || !closesNow(p.c)))) return null;
  const asked = t && !t.movedTo && endedAt ? new Edit(t).askedBy(endedAt) : undefined, newest = asked ? JSON.stringify({ key: asked }) : '';
  const same = (a: string, b: string) => a === b || (!!newest && ((!a && b === newest) || (!b && a === newest)));
  type Group = { key: string; on: TurnPiece[]; corrects?: true };
  let groups: Group[] = [];
  for (const p of on) {
    // Each correction is a message of its own, and so is what is said of its Request after it, in the order they were said
    // (2026-12-27: two corrections were joined into one that said both). The same words twice are one.
    const given = !!p.c.replaces || (!t && !!p.c.byId?.replaces), place = placeKey(p.c, t, endedAt), by = (p.c.asked === undefined ? '' : `@${p.c.asked}`) + (p.c.owed ? '~' : ''), key = (given ? withoutReplaces(p.c, place, t) : place) + by;
    const newestOf = groups.filter((g) => same(g.key, key)).at(-1);
    // On a card not known here a Request may go by its number and by its message: no words join any said before a correction.
    const open = t ? groups : groups.slice(groups.map((g) => !!g.corrects).lastIndexOf(true) + 1);
    const corrects = given && !decides(p) && (!t || place + by !== key || !!newestOf?.on.some((x) => namesRequest(x.c) && !onlyTells(x.c)));
    if (corrects || (newestOf?.corrects && !decides(p) && (key || !onlyTells(p.c)))) {
      const again = newestOf && !newestOf.corrects === !corrects && newestOf.on.some((x) => says(x.text, p.text) || says(p.text, x.text));
      if (again) newestOf.on.push(p);
      else groups.push({ key, on: [p], ...(corrects ? { corrects } : {}) });
      continue;
    }
    const again = groups.find((g) => (!key || !g.key) && g.on.some((x) => says(x.text, p.text) || says(p.text, x.text)));
    const its = again ?? open.filter((g) => decides(p) ? !key && !g.key : same(g.key, key)).at(-1);
    if (its) groups = [...groups.filter((g) => g !== its), { key: its.key || key, on: [...its.on, p] }];
    else groups.push({ key, on: [p] });
  }
  if (!groups.length || groups.slice(0, -1).some((g) => g.on.some((p) => decides(p) && p.c.asked === undefined))) return null;
  return groups.map((g) => g.on);
}

/** The pieces of one thread its own line holds (`every`: all of the turn's there, in order): the last group's, the others standing beside it (CardTag `also`). Pure. */
export const ownPieces = (every: readonly TurnPiece[], t: OrgThread | undefined, endedAt?: string): readonly TurnPiece[] => byRequest(every, t, endedAt)?.at(-1) ?? every;

/** `groups` with the turn's answer last, where words with the answer still owed came after it and the card's `line` owes none: the answer is that line's own, and the owed words stand beside it. Pure. */
function answerLast(groups: TurnPiece[][] | null, line: CardTag | undefined): TurnPiece[][] | null {
  const its = line?.owed || groups?.at(-1)?.some((p) => isItsAnswer(p.c)) ? undefined : groups?.filter((g) => g.some((p) => isItsAnswer(p.c))).at(-1);
  return its ? [...groups!.filter((g) => g !== its), its] : groups;
}

/** `c`, which says nothing of a Request, with the title an earlier line there gave his newest message's: a decision under it is in that Request too. */
function withRequest(c: CardTag, on: readonly TurnPiece[]): CardTag {
  const said = c.request === undefined ? on.filter((p) => ownPiece(p) && p.c.request !== undefined).at(-1)?.c : undefined;
  return said ? { ...c, request: said.request, ...(said.requestTitle ? { requestTitle: said.requestTitle } : {}), ...(said.requestAbout ? { requestAbout: said.requestAbout } : {}) } : c;
}

/** Whether words of a line may be the answer a later line of its card with no words speaks for: not where another message of his came after them, nor where their own line says the answer is owed. Pure. */
export const isItsAnswer = (c: Pick<CardTag, 'asked' | 'owed'>): boolean => c.asked === undefined && !c.owed;

/** The turn's answer for one Request, beside the line written: its words with what their lines say of them. */
function besideLine(on: readonly TurnPiece[]): CardTag {
  const { c } = on.at(-1)!;
  return { thread: c.thread, state: c.state, ...(c.update ? { update: true as const } : {}), ...(c.nothing ? { nothing: true as const } : {}), ...(c.elsewhere ? { elsewhere: true as const } : {}), ...(c.asked !== undefined ? { asked: c.asked } : {}), ...(c.owed ? { owed: true as const } : {}), ...saysOfAll(c, on), ...saidOfRequests(on), ...joined(on) };
}

/** The line written on the thread, with the place its words (`on`) name and the turn's other answers there. What it says of his newest message itself comes first. */
function withPlace(c: CardTag, on: readonly TurnPiece[], others: ReadonlyArray<readonly TurnPiece[]>): CardTag {
  const its = saidOfRequests(on), { continues, replaces } = namesRequest(its) ? its : c;
  const { continues: _c, replaces: _r, byId: own, ...rest } = c;
  const { continues: _i, replaces: _p, ...left } = own ?? {}, byId = { ...(namesRequest(its) ? left : own), ...its.byId };
  return { ...its, ...rest, ...(Object.keys(byId).length ? { byId } : {}), ...(continues ? { continues } : {}), ...(replaces ? { replaces } : {}), ...(others.length ? { also: others.map(besideLine) } : {}) };
}

/** A close on his words with what the turn said there: an answer that names its Request stands under it, as beside any line, and the close files the words that name none. */
function closing(c: CardTag, groups: TurnPiece[][]): CardTag {
  const { also: _a, part: _p, turnTotal: _t, ...line } = c;
  const files = groups.filter((g) => !g.some((p) => namesRequest(p.c))).at(-1), also = groups.filter((g) => g !== files);
  return { ...line, ...(files ? { ...joined(files), close: 'files' as const } : {}), ...(also.length ? { also: also.map(besideLine) } : {}) };
}

/** `c`, a line for `t` that was read before `t` was known (another task holds it), with the turn's answers there by the Requests `t` has. Pure. */
export function placedOn(t: OrgThread, c: CardTag, endedAt?: string): CardTag {
  c = withNumbers(t, c);
  if (!c.also) return c;
  const { also, ...line } = c, own = replyPartText(c.part);
  const pieces = [...also, line].flatMap((x, at): TurnPiece[] => { const text = replyPartText(x.part); return text ? [{ c: { ...x, thread: t.id }, msg: 0, at, to: t.id, text }] : []; });
  const groups = byRequest(pieces, t, endedAt);
  if (!groups) return c;
  if (closesNow(line)) return closing(line, groups);
  if (!own) return { ...line, also: groups.map(besideLine) };
  const on = groups.at(-1)!;
  return { ...withPlace(line, on, groups.slice(0, -1)), ...saysOfAll(line, on), ...joined(on) };
}

/**
 * `cards` (the lines to write, one per thread besides its merge lines) with the turn's words: each line has every piece
 * that lands on its thread, whatever its state. Pieces that land where no line takes them (takesTurnWords: a decision with
 * no words of its own keeps the description it has; no line at all) are one line of that thread with no state, his
 * question's answer and nothing else. A close on his words ends what the turn's earlier lines of its thread said: it is
 * made, and files those words with its own (CardTag `close` files). Words of another thread that meet a close file no
 * part: `dropped` names them. Words the turn gave for other Requests than the line's stand apart (byRequest, CardTag `also`),
 * all of them beside a line that takes no words. Pure.
 */
export function cardsWithWords(after: ThreadsFile, cards: readonly CardTag[], lines: readonly TurnLine[], merged?: ReadonlySet<string>, endedAt?: string): { cards: CardTag[]; dropped: Array<{ thread: string; under: string }> } {
  const out: CardTag[] = cards.map((c) => { if (!c.also) return c; const { also: _also, ...line } = c; return line; });
  const dropped: Array<{ thread: string; under: string }> = [];
  // A line of no words that names whom an answer is for too (answers-too.ts) names no place of the turn's words beside it.
  for (const { c } of lines) {
    const t = c.merge || replyPartText(c.part) ? undefined : after.threads.find((x) => x.id === c.thread), nos = namesToo(t, c), k = nos ? out.findIndex((x) => !x.merge && x.thread === c.thread) : -1;
    if (k < 0) continue;
    const { continues: _c, byId: _b, viaRequest: _v, ...line } = out[k]!;
    out[k] = { ...(String(withNumbers(t, out[k]!).continues) === String(nos) ? line : out[k]!), answersToo: nos };
  }
  const pieces = turnPieces(after, lines, cards, merged);
  for (const to of new Set(pieces.map((p) => p.to))) {
    const line = (stated: boolean) => cards.findIndex((c) => !c.merge && c.thread === to && !!c.state === stated);
    const [k, bare] = line(true) >= 0 ? [line(true), line(false)] : [line(false), -1];
    const every = pieces.filter((p) => p.to === to), groups = answerLast(byRequest(every, after.threads.find((t) => t.id === to), endedAt), out[k]);
    const on = groups?.at(-1) ?? every;
    const own = on.filter(ownPiece);
    const others = on.filter((p) => !ownPiece(p));
    if (out[k] && !groups) out[k] = withRequest(out[k]!, on);
    const into = out[k] && groups ? withPlace(out[k]!, on, groups.slice(0, -1)) : out[k];
    if (into && closesNow(into)) {
      for (const thread of new Set(others.map((p) => p.c.thread))) dropped.push({ thread, under: to });
      out[k] = closing(out[k]!, groups ?? (own.length ? [own] : []));
      continue;
    }
    // Said before his newest message came, or with the answer still owed, and this later line has no words: they stand beside it, and are none of its answer.
    if (into && (on.every((p) => p.c.asked !== undefined) ? groups : !into.owed && on.every((p) => !isItsAnswer(p.c)))) { out[k] = { ...out[k]!, also: (groups ?? on.map((p) => [p])).map(besideLine) }; continue; }
    const left = on.map(leftState).find(Boolean);
    const carried = left ? { carriedState: left } : {};
    const asks = into?.part?.trim() || own.find((p) => saysTheDecision(after.threads.find((t) => t.id === to), p.c))?.text;
    if (into && takesTurnWords({ ...into, part: asks })) {
      // Whether words answer is said by the line they stand above, not by the card's last one.
      const { turnTotal: _t, owed: _o, ...rest } = into;
      out[k] = { ...rest, ...(on.at(-1)!.c.owed ? { owed: true as const } : {}), ...saysOfAll(into, on), ...joined(on), ...(into.state ? {} : carried) };
    } else if (into || others.length) {
      if (into && groups) { out[k] = { ...out[k]!, also: groups.map(besideLine) }; continue; }
      const words: CardTag = { thread: to, ...joined(on), ...carried };
      if (bare >= 0) out[bare] = words;
      else out.push(words);
    }
  }
  return { cards: out, dropped };
}
