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
import { isOfMessage, summaryAsIn, summaryKept } from '../../../../src/core/org/which-message';
import { gaveTo, withGaveOver } from './kept-question';
import { withRepicks } from './pick-change';
import { cardHeads } from './request-runs';
import { messageStatus, needsHim5, status5Of, statusItemsOf, type Status5, type Status5Thread } from '../../../../src/core/org/thread-status5';

type Answer = OrgThread['messages'][number]['answer'];
type Holder = { id?: string; replies?: readonly ThreadReply[]; answer?: Answer; readAt?: string };
type Served = OrgThread & { status5?: Status5 };
export const POST = 'opener';
const keyOf = (r: Pick<ThreadReply, 'id' | 'name' | 'at'>): string => r.id ?? `${r.name} ${r.at}`;
/** Each thing `t` says with its status. A question he answered while he looks is kept as it asked him, his answer beside it (kept-question.ts withGave): that one is answered. */
const itemsOf = (t: OrgThread) => statusItemsOf(withGaveOver(t) as unknown as Status5Thread);

/** What the agent says of the whole thread as it answers: with an answer that waits, as it was before it. How far the card goes (`drawn_to`) too, or his press read what still waits behind the key. */
export const SAID = ['reply', 'replyAt', 'doneAt', 'reply_by', 'reply_sid', 'reply_host', 'last', 'whichMessage', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'reportSaid', 'latest', 'latest_at', 'latestSaid', 'by', 'drawn_to'] as const;
/** What it asks him: as it was too, but for a change that came with no answer (his pick, his words). */
const ASKS = ['state', 'ask', 'needsAt', 'options', 'askId', 'letter', 'choice'] as const;
/** Of those, what goes with his answer. */
const OPEN = ['options', 'letter', 'choice'] as const satisfies ReadonlyArray<(typeof ASKS)[number]>;
type Fields = Partial<Record<(typeof SAID)[number] | (typeof ASKS)[number], unknown>>;

/** One answer that waits. `on`: the message of his it is under (POST: none). `beside`: the others of that Request, so the place that draws one of them is its place (besideOf). */
export interface Waits { on: string; beside: readonly string[]; reply: ThreadReply; /** It asks him to decide. */ decides: boolean; /** It is his to read or decide; what another place read for him, or what only tells, waits without a dot. */ his: boolean }
/** In `over`: every decision drawn is. */
export const ANY = '*';
/** What he has of one thread. */
export interface Known {
  /** The thread as last read. */
  row: OrgThread;
  /** The replies he has, by key. */
  seen: Set<string>;
  /** What waits, by key; the new words of a question he has before him, written over its old ones, by REWORDED and its key. */
  waits: Map<string, Waits>;
  /** SAID and ASKS as he knows them, and each message's own answer. */
  as: Fields; answers: Map<string, Answer>;
  /** The thread whose summary `as` is. */
  said: OrgThread;
  /** The messages of his that came to the card with a reply that waits: drawn at once, without it. */
  withIt: Set<string>;
  /** The questions that stood before him as something else came, as they stood: a new asking makes history of the one it replaces. */
  asked: Map<string, ThreadReply>;
  made?: { of: OrgThread; n: number; drawn: OrgThread };
  /** The decisions drawn that ask him no more, by their time: another one, which waits, took their place. */
  over: ReadonlySet<string>;
}
const NONE: ReadonlySet<string> = new Set();
const REWORDED = 'reworded ';

const holdersOf = (t: OrgThread): Array<[string, Holder]> => [...(t.opener ? [[POST, t.opener as Holder] as [string, Holder]] : []), ...(t.messages as readonly Holder[]).map((m): [string, Holder] => [m.id ?? '', m])];
const pick = (t: OrgThread, keys: readonly string[]): Fields => Object.fromEntries(keys.map((k) => [k, (t as unknown as Record<string, unknown>)[k]]));
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** `t` as he has it now: all of it. */
export function knownOf(t: OrgThread): Known {
  const all = holdersOf(t);
  return { row: t, seen: new Set(all.flatMap(([, h]) => (h.replies ?? []).map(keyOf))), waits: new Map(), as: pick(t, [...SAID, ...ASKS]), answers: new Map(all.map(([on, h]) => [on, markedAnswer(h)])), said: t, withIt: new Set(), asked: new Map(), over: NONE };
}

/** The one id a question has here, whichever message asks it: its ask with its words and its choices. Said again as it stood it is that question; with other choices it is another, which he has not seen. */
const questionOf = (r: ThreadReply): string => (r.kind === 'ask' && r.askId ? JSON.stringify([r.askId, r.ask, r.options]) : keyOf(r));
/** The newest message of `t` that puts the thread's own question to him, for one it lists with no message, as it does once an answer comes after it; `beside`: the card with what waits, where `t` has none. */
const saysAsk = (t: OrgThread, beside?: OrgThread): ThreadReply | undefined =>
  holdersOf(t).flatMap(([, h]) => h.replies ?? []).filter((r) => r.kind === 'ask' && !hisOwnAct(r.acted?.how) && (r.askId && t.askId ? r.askId === t.askId : !!t.ask && r.ask === t.ask)).at(-1) ?? (beside && saysAsk({ ...beside, askId: t.askId, ask: t.ask } as OrgThread));
/** The questions of `t` that wait on him, by that id, each with when it was put; one no message asks, by the ask of the thread. */
const askingOf = (t: OrgThread, now: number, beside?: OrgThread): Map<string, string> => new Map(itemsOf(t).flatMap((x) => {
  if (messageStatus(x.item, now) !== 'decide') return [];
  const r = x.reply?.r ?? saysAsk(t, beside);
  return [r ? [questionOf(r), r.at] as const : [`ask ${t.askId ?? t.ask ?? ''}`, t.needsAt ?? ''] as const];
}));

/** The replies of `t`, by key. */
export const repliesOf = (t: OrgThread): Map<string, ThreadReply> => new Map(holdersOf(t).flatMap(([, h]) => (h.replies ?? []).map((r) => [keyOf(r), r] as const)));
/** The replies of `t` that wait on him, by key. */
export const waitingOf = (t: OrgThread, now: number): Set<string> => new Set(itemsOf(t).flatMap((x) => (x.reply && needsHim5(messageStatus(x.item, now)) ? [keyOf(x.reply.r)] : [])));

/** Those questions themselves. */
const standingIn = (t: OrgThread, now: number): Map<string, ThreadReply> => { const asks = askingOf(t, now); return new Map(asks.size ? holdersOf(t).flatMap(([, h]) => (h.replies ?? []).filter((r) => asks.has(questionOf(r))).map((r) => [keyOf(r), r] as const)) : []); };
/** The message under which the question stands that words `h` of his answered; none: they answered none. */
const askedIn = (t: OrgThread, h: Holder): string | undefined => { const id = (h as { took?: { askId?: string } }).took?.askId; return id ? holdersOf(t).find(([, x]) => x !== h && x.replies?.some((r) => r.askId === id))?.[0] : undefined; };
/**
 * The other messages of the Request `on` is in, by the grouping the card is drawn by. Where the page draws one Request (By conversation) its place has the
 * messages drawn there, and words he has just sent stand in the field they were written in and are none of them (thread-time-model.ts
 * withoutStanding): asked for by those words alone, the answer to them was taken for one he does not see, and pushed down what he read.
 */
const besideOf = (t: OrgThread, on: string): readonly string[] => {
  const heads = cardHeads(t), h = heads.get(on);
  return h ? [...heads].flatMap(([id, x]) => (id !== on && x.id === h.id ? [id] : [])) : [];
};
/** Nothing waits: he knows `t` as it is. */
const letAll = (had: Known, t: OrgThread): void => { const { as, answers, said, withIt, asked, over } = knownOf(t); Object.assign(had, { as, answers, said, withIt, asked, over }); };

/**
 * The question of its task that `t` holds and has no message of (`heldAsk`, src/core/org/held-ask-view.ts heldOn), as the message it is for him:
 * with none to hold back, it stood in the place of what he read the moment the task asked it. Pure.
 */
const heldIn = (t: OrgThread): ThreadReply | undefined => {
  const h = t.heldAsk, at = h?.at ?? t.needsAt ?? t.updatedAt;
  return h && { name: `held ${h.id}`, at, filedAt: at, kind: 'ask', from: 'ask', text: h.more ?? '', ask: t.ask ?? h.ask, askId: t.askId ?? h.id, ...(t.options ? { options: t.options.map((o) => o.label) } : {}) } as ThreadReply;
};

/** The next reading of a thread: what came is his at once where he does not see it (`sees`: the place under message `on`, or one `beside` it, as an answer stored at `filedAt` came), else it waits. `held`: a question of its task it holds with no message is one that came too. Changes `had`. */
export function readOn(had: Known, t: OrgThread, sees: (on: string, filedAt: string, beside: readonly string[]) => boolean, now: number = Date.now(), held = false): void {
  if (t === had.row) return;
  // His own answer to a question the card has not drawn yet is in the field it was written in: a reply to it is under that question.
  const under = (on: string, h: Holder): string => (had.answers.has(on) && !had.withIt.has(on) ? on : askedIn(t, h) ?? on);
  const here = new Map(holdersOf(t).flatMap(([on, h]) => (h.replies ?? []).map((r) => [keyOf(r), { on: under(on, h), r }] as const)));
  const put = held ? heldIn(t) : undefined;
  if (put && ![...here.values()].some(({ r }) => r.kind === 'ask' && (r.askId === put.askId || r.askId === t.heldAsk!.id))) {
    here.set(keyOf(put), { on: POST, r: put });
    if (had.row.heldAsk?.id === t.heldAsk!.id && !had.waits.has(keyOf(put))) had.seen.add(keyOf(put));
  }
  for (const [k, w] of [...had.waits]) if (!here.has(keyOf(w.reply))) had.waits.delete(k);
  let came = false, answered = false;
  const before = had.waits.size ? had.asked : standingIn(had.row, now);
  // A question put with no words of its own is given its new ones where it stands.
  const reworded = (k: string, r: ThreadReply): boolean => { const old = before.get(k); return !!old && old.text !== r.text; };
  const asking = [...here].some(([k, { r }]) => !had.seen.has(k) || reworded(k, r)) ? askingOf(t, now) : null;
  // What he has before him already, asked again as it stood, is nothing new to decide.
  const drew = asking && askingOf(drawnOf(had, now), now, had.row);
  for (const [k, { on, r }] of here) {
    const beside = had.seen.has(k) && !had.waits.has(k) && !had.waits.has(`${REWORDED}${k}`) && !reworded(k, r) ? [] : besideOf(t, on);
    const more = `${REWORDED}${k}`, decides = !!asking && (asking.has(questionOf(r)) || (r === put && asking.has(`ask ${r.askId ?? r.ask ?? ''}`))) && !drew!.has(questionOf(r));
    if (had.waits.has(more)) had.waits.set(more, { ...had.waits.get(more)!, on, beside, reply: r });
    else if (reworded(k, r)) { if (!t.closed && sees(on, t.updatedAt, beside)) { had.waits.set(more, { on, beside, reply: r, his: true, decides }); came = true; } else before.delete(k); }
    const was = had.waits.get(k);
    if (was) { had.waits.set(k, { ...was, on, beside, reply: r }); continue; }
    if (had.seen.has(k)) continue;
    // A question the thread first keeps with his own answer to it (a task's own, its status report's) is none that comes: he had it, and the thread's words as it asked were that question's.
    if (r.kind === 'ask' && hisOwnAct(r.acted?.how)) { had.seen.add(k); if (r.askId && r.askId === had.as.askId) answered = true; continue; }
    // A closed card is over: it goes from where it stood, and has all of its words there.
    if (!t.closed && sees(on, r.filedAt ?? r.at, beside)) { had.waits.set(k, { on, beside, reply: r, his: true, decides }); came = true; } else had.seen.add(k);
  }
  if (!had.waits.size) letAll(had, t); else {
    const his = waitingOf(t, now);
    for (const [k, w] of had.waits) had.waits.set(k, { ...w, his: w.decides || his.has(keyOf(w.reply)) });
    had.asked = before;
    if (!came) for (const k of ASKS) if (!same(t[k], had.row[k])) had.as[k] = t[k];
    // He answered the one it draws, whatever the thread asks now: it asks him nothing more, and goes on naming that question as the
    // server's own row does, for his pick is drawn on the one it names (thread-decided.ts).
    const own = had.as.state === 'needs' && [...here.values()].some(({ r }) => hisOwnAct((gaveTo(t, r) ?? r).acted?.how) && (had.as.askId ? r.askId === had.as.askId : had.asked.has(keyOf(r))));
    if (own) had.as = { ...had.as, ...Object.fromEntries(OPEN.map((k) => [k, undefined])), state: 'working' };
    if (answered) had.as = withSays(had.as, undefined);
    const later = [...had.waits.values()].map((x) => x.reply);
    for (const [on, a] of holdersOf(t).map(([k, h]) => [k, markedAnswer(h)] as const)) {
      if (!a || !later.some((r) => r.at === a.at || isOfMessage(a, r))) had.answers.set(on, a);
      // An answer that waits is not drawn from its message either: that keeps the one he knows. Words of his the card first gets with their
      // reply already (a merge brings such) are drawn, for his part is never held, and the reply alone waits.
      else if (!had.answers.has(on)) { had.answers.set(on, undefined); had.withIt.add(on); }
    }
  }
  had.row = t;
  delete had.made;
}

/** He has them now (`those`: of what waits; all of it, left out). */
export function showWaits(had: Known, those: (w: Waits) => boolean = () => true): boolean {
  let any = false;
  for (const [k, w] of [...had.waits]) if (those(w)) { had.waits.delete(k); if (k.startsWith(REWORDED)) had.asked.delete(keyOf(w.reply)); else had.seen.add(k); any = true; }
  if (!any) return false;
  if (!had.waits.size) letAll(had, had.row);
  // What the thread says by now he has too, where none of what still waits says it: kept as of before, his own pick was older than words he had read, and they ended its grey. Not how far the card goes: that stops before what waits.
  else if (![...had.waits.values()].some(({ reply: r }) => r.at === had.row.replyAt || isOfMessage(summaryKept(had.row), r))) { had.as = { ...had.as, ...pick(had.row, SAID.filter((k) => k !== 'drawn_to')) }; had.said = had.row; }
  delete had.made;
  return true;
}

/** The thread as its card draws it; the row itself with nothing waiting, and the same object till something of it changes. */
export function drawnOf(had: Known, now: number = Date.now()): OrgThread {
  const { row, waits } = had;
  if (!waits.size) return row;
  if (had.made?.of === row && had.made.n === waits.size) return had.made.drawn;
  // A question that stood before him stands on as it stood, but for his own answer to it, on whichever message it was put again.
  const his = new Map(holdersOf(row).flatMap(([, h]) => (h.replies ?? []).filter((r) => hisOwnAct(r.acted?.how)).map((r) => [questionOf(r), r.acted] as const)));
  const stood = (r: ThreadReply): ThreadReply => {
    const old = had.asked.get(keyOf(r)), own = hisOwnAct(r.acted?.how);
    if (own && (!old || r.kind === 'ask')) return old && waits.has(`${REWORDED}${keyOf(r)}`) ? { ...old, acted: r.acted } : r;
    // Put again under later words, its first asking is stored as an answer, and his choice with the later one: here it is still the question, with what he chose.
    const acted = old && (his.get(questionOf(old)) ?? (own ? r.acted : undefined));
    return acted ? { ...old!, acted } : old ?? r;
  };
  const less = <H extends Holder>(on: string, h: H): H => {
    const answer = had.answers.get(on), mine = h.replies?.some((r) => waits.has(keyOf(r)) || stood(r) !== r);
    if (!mine && same(answer, markedAnswer(h))) return h;
    return { ...withAnswer(h, answer), ...(h.replies ? { replies: h.replies.filter((r) => !waits.has(keyOf(r))).map(stood) } : {}) } as H;
  };
  // The task's question is drawn from the row as it is, with the words that stand under it (heldAsk).
  const said = summaryAsIn({ ...row, ...had.as, ...(row.opener ? { opener: less(POST, row.opener as Holder) } : {}), messages: (row.messages as readonly Holder[]).map((m) => less(m.id ?? '', m)) } as Served, had.said, row.heldAsk ? row : had.said);
  // Whether another option can be pressed, or his pick taken back, is as the server has it: that an answer came ends it, drawn or not.
  const drawn = withRepicks(said, row) as Served;
  for (const k of [...SAID, ...ASKS]) if (drawn[k] === undefined) delete drawn[k];
  // Each message's own status, by the one rule, of what is drawn; the thread's own stays the server's: what waits is his to read.
  const served = (row as Served).status5;
  if (served) drawn.status5 = { ...status5Of(withGaveOver(drawn) as unknown as Status5Thread, now), thread: served.thread };
  const still = askingOf(row, now);
  const asks = [...askingOf(drawn, now, row)], over = asks.filter(([k]) => !still.has(k));
  had.over = !over.length ? NONE : new Set([...over.flatMap(([, at]) => at), ...(over.length === asks.length ? [ANY] : [])]);
  had.made = { of: row, n: waits.size, drawn };
  return drawn;
}

/** What the key says: "1 new"; "1 new, to decide"; "3 new, 1 to decide". */
export const newsWords = (n: number, decide: number): string => `${n} new${!decide ? '' : decide === n ? ', to decide' : `, ${decide} to decide`}`;
/** Said on "Acknowledge 2" of the answers behind the key, which it leaves alone. */
export const waitsUnread = (n: number): string => (n > 1 ? `${n} new answers you have not seen stay unread` : '1 new answer you have not seen stays unread');
