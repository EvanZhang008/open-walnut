/**
 * An answer that comes to a lighter card while the reader has it in sight waits behind a key in the card's head, "1 new"
 * (threads_light_card), so that nothing moves under the reader's eyes; a press on the key shows it. Here is the thread as such a
 * card draws it: without the replies that came since, and with what the thread said of itself before them (its summary, its latest
 * line, what it asked). Everything else is as the server has it now: his own words, his presses, the status of what is drawn.
 *
 * Only the drawing waits. The lists, the bar and the tab count the thread itself, so what waits is unread there as ever; no press on
 * the card names it, for the card holds no box of it. useNewsLater.ts says when he sees a card and what lets go of it. Beside
 * replaced-words-later.ts, which holds the words a report replaced. The card above a chat is drawn by it too, whatever its look (top-stays.ts). Pure but for the clock of a status.
 */
import type { OrgThread } from '@/api/org-threads';
import { hisOwnAct, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { markedAnswer, withAnswer, withSays } from '../../../../src/core/org/thread-said';
import { summaryAsIn } from '../../../../src/core/org/which-message';
import { messageStatus, needsHim5, status5Of, statusItemsOf, type Status5, type Status5Thread } from '../../../../src/core/org/thread-status5';

type Answer = OrgThread['messages'][number]['answer'];
type Holder = { id?: string; replies?: readonly ThreadReply[]; answer?: Answer; readAt?: string };
type Served = OrgThread & { status5?: Status5 };
export const POST = 'opener';
const keyOf = (r: Pick<ThreadReply, 'id' | 'name' | 'at'>): string => r.id ?? `${r.name} ${r.at}`;

/** What the agent says of the whole thread as it answers: with an answer that waits, as it was before it. How far the card goes (`drawn_to`) too, or his press read what still waits behind the key. */
export const SAID = ['reply', 'replyAt', 'doneAt', 'reply_by', 'reply_sid', 'reply_host', 'last', 'whichMessage', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'reportSaid', 'latest', 'latest_at', 'latestSaid', 'by', 'drawn_to'] as const;
/** What it asks him: as it was too, but for a change that came with no answer (his pick, his words). */
const ASKS = ['state', 'ask', 'needsAt', 'options', 'askId', 'letter', 'choice'] as const;
type Fields = Partial<Record<(typeof SAID)[number] | (typeof ASKS)[number], unknown>>;

/** One answer that waits. `on`: the message of his it is under (POST: none). */
export interface Waits { on: string; reply: ThreadReply; /** It asks him to decide. */ decides: boolean; /** It is his to read or decide; what another place read for him, or what only tells, waits without a dot. */ his: boolean }
/** In `over`: every decision drawn is. */
export const ANY = '*';
/** What he has of one thread. */
export interface Known {
  /** The thread as last read. */
  row: OrgThread;
  /** The replies he has, by key. */
  seen: Set<string>;
  waits: Map<string, Waits>;
  /** SAID and ASKS as he knows them, and each message's own answer. */
  as: Fields; answers: Map<string, Answer>;
  /** The thread whose summary `as` is. */
  said: OrgThread;
  /** The questions that stood before him as something else came, as they stood: a new asking makes history of the one it replaces. */
  asked: Map<string, ThreadReply>;
  made?: { of: OrgThread; n: number; drawn: OrgThread };
  /** The decisions drawn that ask him no more, by their time: another one, which waits, took their place. */
  over: ReadonlySet<string>;
}
const NONE: ReadonlySet<string> = new Set();

const holdersOf = (t: OrgThread): Array<[string, Holder]> => [...(t.opener ? [[POST, t.opener as Holder] as [string, Holder]] : []), ...(t.messages as readonly Holder[]).map((m): [string, Holder] => [m.id ?? '', m])];
const pick = (t: OrgThread, keys: readonly string[]): Fields => Object.fromEntries(keys.map((k) => [k, (t as unknown as Record<string, unknown>)[k]]));
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** `t` as he has it now: all of it. */
export function knownOf(t: OrgThread): Known {
  const all = holdersOf(t);
  return { row: t, seen: new Set(all.flatMap(([, h]) => (h.replies ?? []).map(keyOf))), waits: new Map(), as: pick(t, [...SAID, ...ASKS]), answers: new Map(all.map(([on, h]) => [on, markedAnswer(h)])), said: t, asked: new Map(), over: NONE };
}

/** The questions of `t` that wait on him: by the reply's key, or by the ask of a thread that keeps no reply for it. */
const askingOf = (t: OrgThread, now: number): Map<string, string> => new Map(statusItemsOf(t as unknown as Status5Thread).flatMap((x) => (messageStatus(x.item, now) !== 'decide' ? [] : [x.reply ? [keyOf(x.reply.r), x.reply.r.at] as const : [`ask ${t.askId ?? t.ask ?? ''}`, t.needsAt ?? ''] as const])));

/** The replies of `t`, by key. */
export const repliesOf = (t: OrgThread): Map<string, ThreadReply> => new Map(holdersOf(t).flatMap(([, h]) => (h.replies ?? []).map((r) => [keyOf(r), r] as const)));
/** The replies of `t` that wait on him, by key. */
export const waitingOf = (t: OrgThread, now: number): Set<string> => new Set(statusItemsOf(t as unknown as Status5Thread).flatMap((x) => (x.reply && needsHim5(messageStatus(x.item, now)) ? [keyOf(x.reply.r)] : [])));

/** Those questions themselves. */
const standingIn = (t: OrgThread, now: number): Map<string, ThreadReply> => { const asks = askingOf(t, now); return new Map(asks.size ? holdersOf(t).flatMap(([, h]) => (h.replies ?? []).filter((r) => asks.has(keyOf(r))).map((r) => [keyOf(r), r] as const)) : []); };
/** Nothing waits: he knows `t` as it is. */
const letAll = (had: Known, t: OrgThread): void => { const { as, answers, said, asked, over } = knownOf(t); Object.assign(had, { as, answers, said, asked, over }); };

/**
 * The question of its task that `t` holds and has no message of (`heldAsk`, src/core/org/held-ask-view.ts heldOn), as the message it is for him:
 * with none to hold back, it stood in the place of what he read the moment the task asked it. Pure.
 */
const heldIn = (t: OrgThread): ThreadReply | undefined => {
  const h = t.heldAsk, at = h?.at ?? t.needsAt ?? t.updatedAt;
  return h && { name: `held ${h.id}`, at, filedAt: at, kind: 'ask', from: 'ask', text: h.more ?? '', ask: t.ask ?? h.ask, askId: t.askId ?? h.id, ...(t.options ? { options: t.options.map((o) => o.label) } : {}) } as ThreadReply;
};

/** The next reading of a thread: what came is his at once where he does not see it (`sees`: the place under message `on`, as an answer stored at `filedAt` came), else it waits. `held`: a question of its task it holds with no message is one that came too. Changes `had`. */
export function readOn(had: Known, t: OrgThread, sees: (on: string, filedAt: string) => boolean, now: number = Date.now(), held = false): void {
  if (t === had.row) return;
  const here = new Map(holdersOf(t).flatMap(([on, h]) => (h.replies ?? []).map((r) => [keyOf(r), { on, r }] as const)));
  const put = held ? heldIn(t) : undefined;
  if (put && ![...here.values()].some(({ r }) => r.kind === 'ask' && (r.askId === put.askId || r.askId === t.heldAsk!.id))) {
    here.set(keyOf(put), { on: POST, r: put });
    if (had.row.heldAsk?.id === t.heldAsk!.id && !had.waits.has(keyOf(put))) had.seen.add(keyOf(put));
  }
  for (const k of [...had.waits.keys()]) if (!here.has(k)) had.waits.delete(k);
  let came = false, answered = false;
  const before = had.waits.size ? had.asked : standingIn(had.row, now);
  const asking = [...here.keys()].some((k) => !had.seen.has(k)) ? askingOf(t, now) : null;
  for (const [k, { on, r }] of here) {
    const was = had.waits.get(k);
    if (was) { had.waits.set(k, { ...was, on, reply: r }); continue; }
    if (had.seen.has(k)) continue;
    // A question the thread first keeps with his own answer to it (a task's own, its status report's) is none that comes: he had it, and the thread's words as it asked were that question's.
    if (r.kind === 'ask' && hisOwnAct(r.acted?.how)) { had.seen.add(k); if (r.askId && r.askId === had.as.askId) answered = true; continue; }
    // A closed card is over: it goes from where it stood, and has all of its words there.
    if (!t.closed && sees(on, r.filedAt ?? r.at)) { had.waits.set(k, { on, reply: r, his: true, decides: !!asking && (asking.has(k) || (r.kind === 'ask' && asking.has(`ask ${r.askId ?? r.ask ?? ''}`))) }); came = true; } else had.seen.add(k);
  }
  if (!had.waits.size) letAll(had, t); else {
    const his = waitingOf(t, now);
    for (const [k, w] of had.waits) had.waits.set(k, { ...w, his: w.decides || his.has(k) });
    had.asked = before;
    if (!came) for (const k of ASKS) if (!same(t[k], had.row[k])) had.as[k] = t[k];
    // He answered the one it draws, whatever the thread asks now: it asks him nothing more.
    const own = had.as.state === 'needs' && [...here.values()].find(({ r }) => (had.as.askId ? r.askId === had.as.askId : had.asked.has(keyOf(r))));
    if (own && hisOwnAct(own.r.acted?.how)) had.as = { ...had.as, ...Object.fromEntries(ASKS.map((k) => [k, undefined])), state: 'working' };
    if (answered) had.as = withSays(had.as, undefined);
    const later = [...had.waits.values()].map((x) => x.reply);
    for (const [on, a] of holdersOf(t).map(([k, h]) => [k, markedAnswer(h)] as const)) {
      // An answer that waits is not drawn from its message either: that keeps the one he knows, or none (a message that came with it, as a merge brings).
      const waits = !!a && later.some((r) => r.at === a.at || r.text === a.text);
      if (!waits || !had.answers.has(on)) had.answers.set(on, waits ? undefined : a);
    }
  }
  had.row = t;
  delete had.made;
}

/** He has them now (`those`: of what waits; all of it, left out). */
export function showWaits(had: Known, those: (w: Waits) => boolean = () => true): boolean {
  let any = false;
  for (const [k, w] of [...had.waits]) if (those(w)) { had.waits.delete(k); had.seen.add(k); any = true; }
  if (!any) return false;
  if (!had.waits.size) letAll(had, had.row);
  delete had.made;
  return true;
}

/** The thread as its card draws it; the row itself with nothing waiting, and the same object till something of it changes. */
export function drawnOf(had: Known, now: number = Date.now()): OrgThread {
  const { row, waits } = had;
  if (!waits.size) return row;
  if (had.made?.of === row && had.made.n === waits.size) return had.made.drawn;
  // A question that stood before him stands on as it stood, but for his own answer to it.
  const stood = (r: ThreadReply): ThreadReply => (hisOwnAct(r.acted?.how) ? r : had.asked.get(keyOf(r)) ?? r);
  const less = <H extends Holder>(on: string, h: H): H => {
    const answer = had.answers.get(on), mine = h.replies?.some((r) => waits.has(keyOf(r)) || stood(r) !== r);
    if (!mine && same(answer, markedAnswer(h))) return h;
    return { ...withAnswer(h, answer), ...(h.replies ? { replies: h.replies.filter((r) => !waits.has(keyOf(r))).map(stood) } : {}) } as H;
  };
  // The task's question is drawn from the row as it is, with the words that stand under it (heldAsk).
  const drawn = summaryAsIn({ ...row, ...had.as, ...(row.opener ? { opener: less(POST, row.opener as Holder) } : {}), messages: (row.messages as readonly Holder[]).map((m) => less(m.id ?? '', m)) } as Served, had.said, row.heldAsk ? row : had.said);
  for (const k of [...SAID, ...ASKS]) if (drawn[k] === undefined) delete drawn[k];
  // Each message's own status, by the one rule, of what is drawn; the thread's own stays the server's: what waits is his to read.
  const served = (row as Served).status5;
  if (served) drawn.status5 = { ...status5Of(drawn as unknown as Status5Thread, now), thread: served.thread };
  const still = askingOf(row, now);
  const asks = [...askingOf(drawn, now)], over = asks.filter(([k]) => !still.has(k));
  had.over = !over.length ? NONE : new Set([...over.flatMap(([, at]) => at), ...(over.length === asks.length ? [ANY] : [])]);
  had.made = { of: row, n: waits.size, drawn };
  return drawn;
}

/** What the key says: "1 new"; "1 new, to decide"; "3 new, 1 to decide". */
export const newsWords = (n: number, decide: number): string => `${n} new${!decide ? '' : decide === n ? ', to decide' : `, ${decide} to decide`}`;
/** Said on "Acknowledge 2" of the answers behind the key, which it leaves alone. */
export const waitsUnread = (n: number): string => (n > 1 ? `${n} new answers you have not seen stay unread` : '1 new answer you have not seen stays unread');
