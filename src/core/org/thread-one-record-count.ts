/**
 * What the reading of old threads (thread-one-record.ts) makes of each, in counts: ids, numbers and
 * field names, NEVER a word of a thread (tests/core/org/thread-one-record.test.ts searches them). The
 * look reads it (one-record-look.ts); the reading itself never does. Pure.
 */
import { isOpenerCopy } from './thread-message-fields.js';
import { hisOwnAct } from './thread-requests.js';
import { cardView, exchangesOf } from './thread-view.js';
import { standsIn } from './thread-text-stands.js';
import { itemStatus, lineOf, paragraphsOf, saysDecision, threadItems, validReplies, type OrgThread, type ThreadReply } from './one-record-look-parts.js';
import { EARLIER_LABEL } from './thread-reply-view.js';
import { actSettlesDecision } from './thread-requests.js';
import { entriesOf, headsOf, holdsWords, notSaid, keptIn, oneThing, placeOf, readByHim, readByPress, readByReply, SAME_WORDS_MIN, sameWords, unchosen, unreadNow, type Card, type Converted, type Entry, type OneRecordOpts, type Unread } from './thread-one-record.js';

/** One thread's numbers, before and after. */
export interface OneRecordRow {
  thread: string;
  node: string;
  messages: [number, number];
  unread: [number, number];
  decisions: [number, number];
  /** Unread before and read after, though he never read those words: must be none. */
  gone: number;
  /** Read before by the mark his choice on a decision left alone, and his to read after: how many, and whether it brings the thread under Needs you. */
  byChoice?: { replies: number; newUnder?: true };
  /** Read before and unread after: must be none. */
  back: number;
  /** Two records of one thing in its list, before and after: after, none. */
  twice: [number, number];
  /** The same words said again later, under another question: two messages. */
  again: number;
  /** First posts made one with the decision the same write stored, and those of them he had not read. */
  joined: number;
  joinedUnread: number;
  /** Answers only an old field held, now a message of the list. */
  added: number;
  /** Messages the old marks left unread on a thread he closed with Acknowledge: read now. */
  readAtClose: number;
  /** Messages read by a rule's mark that had none: each was read before by his old marks, or `gone` counts it. */
  marked: number;
  /** First posts read by an old mark alone, with none on their message. */
  postMarks: number;
  /** Joins that kept a task the other record said it was handed to. */
  handedKept: number;
  /** Joined: one reply an older release stored in two, under two messages of his. */
  inTwo: number;
  /** Of an open thread, the messages to read whose words today's card shows none of as unread: new to him. */
  fresh: number;
  /** Its summary's own words are on no stored reply of it: a thread from before replies were kept, open or closed. */
  summaryOnly?: 'open' | 'closed';
  /** Replies moved under the message of his whose answer they are; and those under a number of several messages that no answer names, which stay. */
  under: number;
  unnamed: number;
  /** Texts said before that no message, question, title or Description holds after: must be none. */
  lost: number;
  /** Messages after whose words nobody said before: must be none. */
  extra: number;
  /** A question today's card still asks though he wrote after it, which his reply has ended now: how many of an open thread. */
  endedByReply?: number;
  /** Replies his Reply on another message marked read, and his to read after. */
  byReply?: string[];
  /** Replies left unread under a close that is not his: the thread is done and asks nothing, and opened again it shows them. */
  closedUnread?: number;
  /** Messages after whose words still hold the head of an older note: must be none. */
  label?: number;
  /** Older notes no whole message was found for, each a message of its own: `cut` ends with the store's cut mark, `bars` holds a table run into one line, `unread` is to read. */
  flat?: { state: 'open' | 'closed'; notes: number; cut: number; bars: number; unread: number };
  /** For each of those, what it is and what stands nearest to it (`reason`), and how many: field names, kinds and sizes alone. */
  why?: Record<string, number>;
}

/** Words as the report tells them, never themselves: which field or message has them, and what the reasons ask. */
interface Told { what: string; text: string; at: string; /** The first post's paragraphs, each said by itself: some may be the decision's, the rest the Description's. */ parts?: string[] }
const told = (r: ThreadReply): Told => ({ what: `${r.kind} from ${r.from}${r.acted && hisOwnAct(r.acted.how) ? ` (his ${r.acted.how})` : ''}`, text: r.text, at: r.at });

/** Every text the thread's own fields say today; one answer under several of his messages is one. */
function saidNow(t: OrgThread): Told[] {
  const out: Told[] = [];
  const say = (what: string, text: string | undefined, at = '') => { const w = text ?? ''; if (w.trim() && !out.some((x) => x.what === what && lineOf(x.text) === lineOf(w))) out.push({ what, text: w, at }); };
  for (const m of t.messages) say('message', m.text, m.at);
  for (const k of keptIn(t, () => null, null, null)) say(k.field, k.text, k.at);
  for (const x of out) if (x.what === 'summary' || x.what === 'earlier' || (x.what === 'opener' && t.opener?.text === x.text)) x.parts = paragraphsOf(x.text);
  for (const h of headsOf(t)) for (const r of validReplies(h?.replies)) say('question', r.ask, r.at);
  say('description', t.description);
  // A question on a thread that waits on nothing is one that ended: its card does not draw it today either.
  if (t.state === 'needs') say('question', t.ask, t.needsAt);
  return out;
}

/** What was said before and is nowhere after, whole or inside longer words, and what is there after that nobody said. Pure. */
export function wordsLostAndExtra<T extends { text: string; parts?: readonly string[] }>(before: readonly T[], after: { messages: readonly T[]; beside: readonly string[] }): { lost: T[]; extra: T[] } {
  const holds = (xs: readonly { text: string }[], w: string) => xs.some((x) => holdsWords(x.text, w)) || xs.some((x) => x.text.length > w.length && standsIn(w, x.text));
  const found = (w: string) => holds(after.messages, w) || after.beside.some((b) => holdsWords(b, w) || standsIn(w, b));
  return {
    lost: before.filter((x) => !found(x.text) && !(x.parts?.length && !notSaid(x.text, found).length)),
    extra: after.messages.filter((x) => x.text && !holds(before, x.text)),
  };
}

/** The head the store wrote above an older note, at a line's start; the same words inside a sentence are the node's own. */
const HEAD = new RegExp(`(?:^|\\n)[^\\S\\n]*(?:${Object.values(EARLIER_LABEL).map((w) => w.replace(/[*]/g, '\\$&')).join('|')})`);
const SIZES = [40, 200, 1000, 2000, 8000, 16_000];
const size = (w: string): string => { const i = SIZES.findIndex((n) => w.length < n); return i < 0 ? 'over' : `<${SIZES[i]}`; };
/** `x` beside the text of `others` nearest to it (one that holds it or that it holds, one that starts the same, else the nearest in time), in fixed words and sizes alone. */
function reason(x: Told, others: readonly Told[], t: OrgThread): string {
  const holds = (o: Told) => o.text.includes(x.text) || x.text.includes(o.text);
  const starts = (o: Told) => o.text.slice(0, 40) === x.text.slice(0, 40);
  const rank = (o: Told) => (holds(o) ? 2 : 0) + (starts(o) ? 1 : 0);
  const off = (o: Told) => Math.abs(Date.parse(o.at) - Date.parse(x.at)) || 0;
  const near = [...others].filter((o) => o !== x && o.text).sort((a, b) => rank(b) - rank(a) || off(a) - off(b))[0];
  const o = near && [near.what, size(near.text), starts(near) ? 'starts the same' : 'starts otherwise', holds(near) ? 'one holds the other' : 'neither holds', near.at.slice(0, 16) === x.at.slice(0, 16) ? 'same minute' : near.at > x.at ? 'later' : 'earlier'].join(', ');
  return `${x.what}, ${size(x.text)}, ${t.closed ? 'closed' : 'open'}; beside ${o ?? 'nothing'}`;
}
/** The letter or the Board choice `t` holds: live or over, with something to pick or not. */
const heldBy = (t: OrgThread): string => (['letter', 'choice'] as const).flatMap((k) => { const h = t[k] as { done?: unknown; off?: unknown; options?: unknown[] } | undefined; return h ? [`, a ${k} ${h.done || h.off ? 'that is over' : 'that is live'}${h.options?.length ? ' with buttons' : ''}`] : []; }).join('');
/** What of a list there is more or less of after: kinds and sources alone. */
function movedIn(before: readonly string[], after: readonly string[]): string {
  const n = (xs: readonly string[], w: string) => xs.filter((x) => x === w).length;
  return [...new Set([...before, ...after])].sort().flatMap((w) => { const d = n(after, w) - n(before, w); return d ? [`${d > 0 ? '+' : ''}${d} ${w}`] : []; }).join(', ');
}

/** One thread's numbers, before and after `c`, what the conversion made of it. Pure. */
export function rowOf(as: OrgThread, c: Converted, o: Pick<OneRecordOpts, 'node' | 'shared'> & { /** Now. */ at: string }): OneRecordRow {
  const now = Date.parse(o.at);
  // What only a choice, or a Reply on another message, marked read was not read: the counts below ask of it as of any unread answer.
  const t = readByHim(as, o.shared);
  const list = threadItems(c.thread);
  const card = cardView(t, o.shared, { reply: true }) as Card;
  const his = list.flatMap((x): Told[] => (x.message ? [{ what: 'message', text: x.message.text, at: x.at }] : []));
  const node = entriesOf(c.thread);
  const said = saidNow(t);
  const after = [...his, ...node.map((x) => told(x.r))];
  const stand = list.filter((x) => x.item.kind === 'ask' && itemStatus(x, now) !== 'acknowledged');
  const asks = stand.flatMap((x) => (x.reply ? [x.reply.text] : []));
  // A decision is one message: its title, its question and its words, as its card draws them.
  const words = wordsLostAndExtra(said, { messages: after, beside: [t.title ?? '', c.thread.description ?? '', ...node.flatMap((x) => (x.r.ask ? [x.r.ask] : [])), t.ask ?? '', ...stand.flatMap((x) => { const own = [x.reply?.ask ?? t.ask ?? '', x.reply?.text ?? '']; return [own, [...own].reverse()].map((parts) => [t.title ?? '', ...parts].join('\n')); })] });
  // The decision's own words are his to decide on, never to read.
  // What stood on a thread he closed with Acknowledge is read.
  // A thread he closed has nothing left to read.
  const hisClose = t.closed?.by === 'human';
  const forDecision = (u: Unread) => (u.asks && !!stand.length) || (u.kind !== 'exchange' && saysDecision(u.text, t, u.kind === 'opener' ? asks : []));
  const drawn = unreadNow(t, card);
  const drawnAsStored = t === as ? drawn : unreadNow(as, cardView(as, o.shared, { reply: true }) as Card);
  const was = hisClose ? [] : drawn.filter((u) => !forDecision(u));
  const counted = t === as ? was : drawnAsStored.filter((u) => !forDecision(u));
  const chosen = was.filter((u) => u.kind === 'exchange' && !counted.some((x) => x.kind === u.kind && x.at === u.at));
  const named = (r: ThreadReply) => `${r.name} ${r.at}`;
  const waits = new Set(list.flatMap((x) => (x.reply && x.item.kind !== 'ask' && itemStatus(x, now) !== 'acknowledged' ? [named(x.reply)] : [])));
  const unread = node.filter((x) => waits.has(named(x.r)));
  const byChoice = unread.filter((x) => chosen.some((u) => holdsWords(x.r.text, u.text) || holdsWords(u.text, x.r.text))).length;
  // The words he read, by today's card (his own first words are none).
  const read = exchangesOf(t).flatMap((x) => (x.known && (x.answer || t.opener?.by !== 'human') ? [x.answer?.text ?? x.opener?.text ?? ''] : []));
  const textsOf = (x: Entry): readonly string[] => [x.r.text, ...(c.texts.get(placeOf(x)) ?? [])];
  // In his sight: a message he has not read, or the decision that waits on him, says them.
  const asked = new Set(stand.flatMap((x) => (x.reply ? [named(x.reply)] : [])));
  // Marked working, a message is drawn whole and asks nothing of him.
  const seen = [...unread, ...node.filter((x) => asked.has(named(x.r)) || x.r.kind === 'working')].flatMap((x) => [...textsOf(x), x.r.ask ?? '']);
  // A message of its own must be unread, unless the decision that waits says its words. With none: a message in his sight says them, or he read them elsewhere.
  const asking = node.filter((x) => asked.has(named(x.r)));
  const ownOf = (u: Unread) => node.filter((x) => x.r.at === u.at && x.r.kind !== 'ask' && (u.kind !== 'description' || x.r.from === 'summary') && lineOf(x.r.text) === lineOf(u.text));
  // A question in words he acknowledged says them: he read them there, and they are only said again.
  const acked = node.filter((x) => x.r.kind === 'ask' && hisOwnAct(x.r.acted?.how));
  const onIt = entriesOf(as).filter((x) => x.r.kind === 'working');
  const unseen = was.filter((u) => {
    // New to him, and one copy of it says the node is on it: no news.
    if (u.missed && onIt.some((x) => sameWords(x.r.text, u.text))) return false;
    if (acked.some((x) => [...textsOf(x), x.r.ask ?? ''].some((w) => holdsWords(w, u.text)))) return false;
    // An older note is drawn in no box of its own: what he read of it elsewhere is only said again there.
    if (u.again && !notSaid(u.text, (p) => read.some((w) => holdsWords(w, p))).length) return false;
    const own = ownOf(u);
    if (own.length) return own.every((x) => !!x.r.acted && x.r.kind !== 'working') && !asking.some((x) => textsOf(x).some((w) => holdsWords(w, u.text)));
    const known = [...seen, ...read, ...acked.flatMap((x) => [...textsOf(x), x.r.ask ?? '']), ...entriesOf(t).flatMap((x) => (x.r.acted || hisClose ? [x.r.text] : []))];
    // In several messages, a paragraph each: one of them at least is his to read, and of words another message says whole, one written with them.
    return !seen.some((w) => holdsWords(w, u.text) || standsIn(u.text, w)) && !((unread.some((x) => x.r.at === u.at) || !node.some((x) => !x.his && textsOf(x).some((w) => holdsWords(w, u.text)))) && paragraphsOf(u.text)[1] && paragraphsOf(u.text).some((p) => saysDecision(p, t) || seen.some((w) => holdsWords(w, p) || standsIn(p, w))) && !notSaid(u.text, (p) => saysDecision(p, t) || known.some((w) => holdsWords(w, p))).length);
  });
  const stored = new Map(entriesOf(t).map((x) => [x.r.id ?? placeOf(x), x.r]));
  const marked = node.filter((x) => x.r.acted?.how === 'legacy' && !x.his && !stored.get(x.r.id ?? placeOf(x))?.acted).length;
  const postMarks = t.opener && t.entriesRead?.opener === t.opener.at && entriesOf(t).some((x) => isOpenerCopy(x.r) && !x.r.acted) ? 1 : 0;
  const press = (u: Unread) => (ownOf(u).length ? ownOf(u) : node).find((x) => readByPress(x, u));
  // The first post one write stored beside the decision that waits on him: the decision says it, or the card's Description above it.
  const posted = (u: Unread) => u.kind === 'opener' && stand.length > 0 && !notSaid(u.text, (p) => [t.title ?? '', c.thread.description ?? '', ...asks, ...stand.map((x) => x.reply?.ask ?? '')].some((w) => holdsWords(w, p) || standsIn(p, w))).length;
  // His press on words that are a question's now: the question is over by it, and his key with it.
  const before = entriesOf(as);
  const gone = unseen.filter((u) => !press(u) && !posted(u) && !before.some((x) => readByPress(x, u)));
  // One that has a message of its own is no reason for another to be to read.
  const mine = (u: Unread, x: Entry) => lineOf(x.r.text) !== lineOf(u.text) && node.some((y) => y !== x && y.r.at === u.at && lineOf(y.r.text) === lineOf(u.text));
  // A closed thread has nothing to read, whatever is unread in it.
  const back = [...(t.closed ? [] : unread).filter((x) => ![...drawn, ...drawnAsStored].some((u) => !mine(u, x) && (holdsWords(u.text, x.r.text) || textsOf(x).some((w) => holdsWords(w, u.text) || paragraphsOf(u.text).some((p) => holdsWords(w, p)))))), ...(hisClose ? node.filter((x) => !x.r.acted && x.r.kind !== 'working' && x.r.kind !== 'ask' && !x.his) : [])];
  const fresh = t.closed ? 0 : unread.filter((x) => !counted.some((u) => !u.missed && textsOf(x).some((w) => holdsWords(w, u.text) || paragraphsOf(u.text).some((p) => holdsWords(w, p))))).length;
  const readAtClose = hisClose ? unreadNow(t, card).length : 0;
  const endedByReply = as.closed || as.state === 'needs' ? 0 : entriesOf(as).filter((x) => x.r.kind === 'ask' && !!x.r.keptOpen && !actSettlesDecision(x.r.acted?.how)).length;
  const byReply = [...readByReply(unchosen(as), o.shared)].map((x) => x.split(' ')[0]!);
  const closedUnread = t.closed && !hisClose ? node.filter((x) => !x.r.acted && x.r.kind !== 'ask' && x.r.kind !== 'working' && !x.his).length : 0;
  const label = [...node.map((x) => x.r.text), c.thread.description ?? ''].filter((w) => HEAD.test(w)).length;
  const older = keptIn(t, () => null, null, null).filter((k) => k.field === 'earlier').map((k) => k.text);
  const flat = node.filter((x) => x.r.from === 'summary' && !stored.has(x.r.id ?? placeOf(x)) && older.some((w) => holdsWords(w, x.r.text)));
  const pairs = (xs: readonly Entry[], f: (a: Entry, b: Entry) => boolean) => xs.flatMap((b, i) => { const a = xs.slice(0, i).find((x) => f(x, b)); return a ? [[a, b] as const] : []; });
  const again = pairs(node, (a, b) => a.r.text.length >= SAME_WORDS_MIN && (sameWords(a.r.text, b.r.text) || holdsWords(a.r.text, b.r.text) || holdsWords(b.r.text, a.r.text)) && !oneThing(a, b));
  const twice = pairs(node, oneThing);
  const why: Record<string, number> = {};
  const add = (k: string) => { why[k] = (why[k] ?? 0) + 1; };
  const because = (what: string, x: Told, others: readonly Told[]) => add(`${what}: ${reason(x, others, t)}`);
  for (const x of words.lost) because('lost', x, after);
  for (const x of words.extra) because('extra', x, said);
  for (const u of gone) because(`gone, ${t.state}${u.asks ? ', the decision it waits on' : ''}${heldBy(t)}`, { what: u.kind, text: u.text, at: u.at }, after);
  for (const x of back) because('back', told(x.r), [...was.map((u): Told => ({ what: `unread ${u.kind}`, text: u.text, at: u.at })), ...read.map((text): Told => ({ what: 'words he read', text, at: '' }))]);
  for (const [a, b] of twice) because('twice', told(b.r), [told(a.r)]);
  for (const [a, b] of again) because('again', told(b.r), [told(a.r)]);
  for (const u of unseen) { const x = press(u); if (x) add(`read by his own ${x.r.acted!.how} after it was written, though the card counts it: ${told(x.r).what}`); }
  if (c.opening.joined) add(`joined, one opening write, ${t.closed ? 'closed' : 'open'}${c.opening.unread ? ', its first post unread' : ''}`);
  const numbered = threadItems(c.numbered);
  const messages: [number, number] = [numbered.length, list.length];
  if (messages[0] + c.added - c.joined !== messages[1]) {
    const kinds = (xs: typeof list) => xs.map((x) => (x.message ? 'message' : x.reply ? `${x.reply.kind} from ${x.reply.from}` : 'decision with no message'));
    add(`moved: added ${c.added}, joined ${c.joined}; ${movedIn(kinds(numbered), kinds(list))}`);
  }
  const summary = keptIn(t, () => null, null, null).find((k) => k.field === 'summary');
  const summaryOnly = !!summary && !saysDecision(summary.text, t) && !entriesOf(t).some((x) => holdsWords(x.r.text, summary.text));
  return {
    thread: t.id, node: o.node, messages,
    unread: t.closed ? [0, 0] : [counted.length, unread.length], ...(byChoice ? { byChoice: { replies: byChoice } } : {}),
    decisions: [numbered.some((x) => x.item.kind === 'ask' && itemStatus(x, now) !== 'acknowledged') ? 1 : 0, !t.closed && stand.length ? 1 : 0],
    gone: gone.length, back: back.length,
    twice: [pairs(entriesOf(c.numbered), oneThing).length, twice.length], again: again.length,
    joined: c.joined, joinedUnread: c.joinedUnread, added: c.added, readAtClose, marked, postMarks, handedKept: c.handedKept, inTwo: c.inTwo, fresh, under: c.moved, unnamed: c.unnamed,
    ...(summaryOnly ? { summaryOnly: t.closed ? 'closed' as const : 'open' as const } : {}),
    ...(endedByReply ? { endedByReply } : {}), ...(byReply.length ? { byReply } : {}), ...(closedUnread ? { closedUnread } : {}), ...(label ? { label } : {}),
    ...(flat.length ? { flat: { state: t.closed ? 'closed' as const : 'open' as const, notes: flat.length, cut: flat.filter((x) => /\u2026$/.test(x.r.text.trim())).length, bars: flat.filter((x) => /\|[^\n]*\|\s*:?-{3,}|\|[^|\n]+\|[^|\n]+\|\s+\|/.test(x.r.text)).length, unread: t.closed ? 0 : flat.filter((x) => waits.has(named(x.r))).length } } : {}),
    lost: words.lost.length, extra: words.extra.length, ...(Object.keys(why).length ? { why } : {}),
  };
}

/** What of a row does not add up, or is worth a look: words gone or new, a thing drawn twice after, a count that moved by more than what was joined and added. Pure. */
export const notable = (r: OneRecordRow): boolean => !!r.lost || !!r.extra || !!r.label || !!r.twice[1] || r.messages[0] + r.added - r.joined !== r.messages[1] || !!r.gone || !!r.back || r.decisions[0] !== r.decisions[1];

/** The sums of `rows`. Pure. */
export function totalsOf(rows: readonly OneRecordRow[]): Record<string, unknown> {
  const pair = (k: 'messages' | 'unread' | 'decisions' | 'twice'): [number, number] => [0, 1].map((i) => rows.reduce((n, x) => n + x[k][i]!, 0)) as [number, number];
  const sum = (k: 'joined' | 'joinedUnread' | 'added' | 'readAtClose' | 'marked' | 'postMarks' | 'handedKept' | 'inTwo' | 'fresh' | 'under' | 'unnamed' | 'gone' | 'back' | 'again' | 'lost' | 'extra'): number => rows.reduce((n, x) => n + x[k], 0);
  const why: Record<string, number> = {};
  for (const x of rows) for (const [k, n] of Object.entries(x.why ?? {})) why[k] = (why[k] ?? 0) + n;
  const chosen = rows.filter((r) => r.byChoice);
  const ended = rows.filter((r) => r.endedByReply);
  const byReply = rows.filter((r) => r.byReply), closedUnread = rows.filter((r) => r.closedUnread);
  const flat = (state: 'open' | 'closed') => { const of = rows.flatMap((r) => (r.flat?.state === state ? [r.flat] : [])); const n = (k: 'notes' | 'cut' | 'bars' | 'unread') => of.reduce((s, f) => s + f[k], 0); return { threads: of.length, ids: state === 'open' ? rows.filter((r) => r.flat?.state === state).map((r) => r.thread) : [], notes: n('notes'), cut: n('cut'), bars: n('bars'), unread: n('unread') }; };
  return { threads: rows.length, endedByReply: { questions: ended.reduce((n, r) => n + r.endedByReply!, 0), threads: ended.length }, byReply: { replies: byReply.reduce((n, r) => n + r.byReply!.length, 0), threads: byReply.length, ids: byReply.map((r) => `${r.thread} ${r.byReply!.join(' ')}`) }, closedUnread: { replies: closedUnread.reduce((n, r) => n + r.closedUnread!, 0), threads: closedUnread.length }, label: rows.reduce((n, r) => n + (r.label ?? 0), 0), flat: { open: flat('open'), closed: flat('closed') }, byChoice: { replies: chosen.reduce((n, r) => n + r.byChoice!.replies, 0), threads: chosen.length, newUnder: chosen.filter((r) => r.byChoice!.newUnder).length }, messages: pair('messages'), unread: pair('unread'), decisions: pair('decisions'), twice: pair('twice'), again: sum('again'), gone: sum('gone'), back: sum('back'), joined: sum('joined'), joinedUnread: sum('joinedUnread'), added: sum('added'), readAtClose: sum('readAtClose'), marked: sum('marked'), postMarks: sum('postMarks'), handedKept: sum('handedKept'), inTwo: sum('inTwo'), fresh: sum('fresh'), summaryOnly: { open: rows.filter((x) => x.summaryOnly === 'open').length, closed: rows.filter((x) => x.summaryOnly === 'closed').length }, under: sum('under'), unnamed: sum('unnamed'), lost: sum('lost'), extra: sum('extra'), notable: rows.filter(notable).length, why: Object.fromEntries(Object.entries(why).sort((a, b) => b[1] - a[1])) };
}
