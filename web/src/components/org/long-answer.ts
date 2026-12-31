/**
 * A long answer the user has not read shows only its opening on the lighter card (threads_light_card; long answers only, short ones
 * stand whole): where it is cut, and which answers of a card are not opened. What is not opened is read by no press that does
 * not name it: "Acknowledge N" and the marks of a card ask `useUnopened`, Enter reads the page (UNOPENED), and the server is told
 * what stood whole (`shownWhole`). thread-light-opening.tsx draws it. An answer of any length that has not been on his screen yet is
 * in the same set (had-on-screen.ts).
 *
 * An answer is cut once, as it is first drawn, and stays so for the visit: no resize, late picture, read or end of a stream
 * changes how much of it stands while he looks. One drawn again in the same moment (its card goes to another group) keeps its cut.
 */
import { createContext, useContext, useLayoutEffect, useReducer, useRef } from 'react';
import { keepViewIds, shownText, storedViews, viewKey } from '@/utils/view-memory';
import type { OrgThread } from '@/api/org-threads';
import { LEFT_MIN, type ShownWhole } from '../../../../src/core/org/long-answer';
import type { Each } from './request-each';

/** How much of its start shows, in lines, before whole blocks are left out. */
const OPENING_LINES = 3.3;

type Kind = 'a table' | 'a list' | 'a picture' | 'code';
/** One block of an answer as it stands on the page. `leads`: it only opens what comes after it (a heading, "The three choices:"). `words`: a paragraph. */
export interface Block { bottom: number; leads?: boolean; words?: boolean; /** What of it is no plain words. */ kinds?: readonly Kind[] }
/** The first `shown` blocks stand; `left` lines after them do not, and `has` names what of those is no plain words. */
export interface Cut { shown: number; left: number; has: readonly Kind[] }

/** Each kind in the order the key names it, and what draws it: a list where it is the block, the others wherever they stand in one. */
const KINDS: ReadonlyArray<readonly [Kind, string, deep: boolean]> = [['a table', 'table', true], ['a list', 'ul, ol', false], ['a picture', 'img, figure', true], ['code', 'pre', true]];
export const kindsIn = (el: Element): Kind[] => KINDS.filter(([, is, deep]) => el.matches(is) || (deep && !!el.querySelector(is))).map(([k]) => k);

/**
 * Where an answer is cut: after its first block, and those that end within the first lines, whole blocks always. Never right after
 * one that leads to the next, and one line alone has the paragraph after it with it: his answer may be in that. Null: it stands whole, for it has no
 * place to cut, or too little would go. Pure.
 */
export function cutOf(blocks: readonly Block[], top: number, line: number): Cut | null {
  let n = 1;
  while (n < blocks.length && blocks[n]!.bottom - top <= line * OPENING_LINES) n++;
  while (n > 1 && blocks[n - 1]!.leads) n--;
  while (n < blocks.length && blocks[n - 1]!.leads) n++;
  if (n < blocks.length && blocks[n]!.words && !blocks[n]!.leads && blocks[n - 1]!.bottom - top < line * 1.5) n++;
  if (n >= blocks.length) return null;
  const left = Math.round((blocks[blocks.length - 1]!.bottom - blocks[n - 1]!.bottom) / line);
  if (left < LEFT_MIN) return null;
  const rest = blocks.slice(n);
  return { shown: n, left, has: KINDS.map(([k]) => k).filter((k) => rest.some((b) => b.kinds?.includes(k))) };
}

/** The key under an opening: "14 more lines · a table, a list"; "17 more lines, with code". */
export const moreWords = (c: Cut): string => { const has = c.has.filter((k) => k !== 'code'); return `${c.left} more lines${c.has.length > has.length ? ', with code' : ''}${has.length ? ` \u00b7 ${has.join(', ')}` : ''}`; };
/** Said on "Acknowledge N" of the answers it leaves alone. */
export const staysUnread = (n: number): string => (n > 1 ? `${n} long answers you have not opened stay unread` : '1 long answer you have not opened stays unread');
/** And of those further down than he has been. */
export const notSeenWords = (n: number): string => (n > 1 ? `${n} answers further down stay unread` : '1 answer further down stays unread');

/** The blocks of the words in `root`, as the page draws them. */
export const blocksIn = (root: Element): HTMLElement[] => [...(root.querySelector('[data-agent-text]')?.children ?? [])].filter((x): x is HTMLElement => x instanceof HTMLElement);

const asBlock = (el: HTMLElement): Block => {
  const says = el.textContent?.trim() ?? '', para = el.matches('p'), kinds = kindsIn(el), picture = kinds.includes('a picture');
  const titles = el.matches('h1, h2, h3, h4, h5, h6, hr') || (!says && !picture) || (para && el.childElementCount === 1 && el.firstElementChild!.matches('strong') && el.firstElementChild!.textContent?.trim() === says && says.length < 80);
  return {
    bottom: el.getBoundingClientRect().bottom, words: para,
    ...(titles || (para && /[:\uff1a]$/.test(says)) ? { leads: true } : {}),
    ...(kinds.length ? { kinds } : {}),
  };
};

/** Where the words in `root` are cut at the width they have now, or null: whole. */
export function measureCut(root: Element): Cut | null {
  const all = blocksIn(root);
  if (all.length < 2) return null;
  const line = parseFloat(getComputedStyle(all.find((x) => x.matches('p')) ?? all[0]!).lineHeight) || 20;
  return cutOf(all.map(asBlock), all[0]!.getBoundingClientRect().top, line);
}

/** How each answer drawn now was cut, by `thread\nmessage`, while one drawing of it is on the page. */
const cuts = new Map<string, { cut: Cut | null; drawn: number }>();
export const cutKnown = (key: string): Cut | null | undefined => cuts.get(key)?.cut;
export const keepCut = (key: string, cut: Cut | null): void => { const was = cuts.get(key); if (was) was.cut = cut; else cuts.set(key, { cut, drawn: 0 }); };
/** Holds the cut of `key` while it is drawn; one drawn again in the same moment finds it. */
export function holdCut(key: string): () => void {
  const c = cuts.get(key);
  if (!c) return () => {};
  c.drawn++;
  return () => { c.drawn--; setTimeout(() => { if (!c.drawn && cuts.get(key) === c) cuts.delete(key); }, 0); };
}

/** The message an answer is, by its id; else by the name a press reads it by. */
export const messageOf = (each: Pick<Each, 'reply' | 'own'>): string | undefined => each.reply?.id ?? each.own?.id;

/** Those he opened, kept while he has not read them: `+thread` it stands open, `-thread` he shut it again. */
export const OPENED = { page: 'org', name: 'threads.opened-answers' } as const;
const OPENED_KEY = viewKey(OPENED.page, OPENED.name);
keepViewIds(OPENED_KEY, 200);

/** An answer he has not had on his screen, where it stands; `at`: when it was said. */
export interface NotSeen { el: HTMLElement; at: string | undefined; decides: boolean }

/** What one drawn card shows of its answers. */
export class LongAnswers {
  /** What no press on several reads, by message: those of which only the opening stands and that he has not opened, and those he has not had on his screen. */
  readonly unopened = new Set<string>();
  /** Of these, the ones he has not had on his screen (had-on-screen.ts). */
  readonly unseen = new Map<string, NotSeen>();
  /** When each answer the card had as it first stood open was said. */
  private first: Set<string> | null = null;
  private readonly why = new Map<string, number>();
  readonly whole = new Set<string>();
  /** The boxes an answer was written in on this card: what comes to stand there is whole, as he saw it come. */
  readonly written = new Set<string>();
  version = 0;
  private readonly hear = new Set<() => void>();
  constructor(readonly thread: string) {}
  private readonly tell = (): void => { this.version++; for (const fn of [...this.hear]) fn(); };
  say(id: string, is: 'unopened' | 'whole'): () => void {
    if (is === 'unopened') return this.leave(id);
    this.whole.add(id);
    return () => { this.whole.delete(id); };
  }
  /** `id` is left out for one reason more, till that is over. */
  private leave(id: string): () => void {
    this.why.set(id, (this.why.get(id) ?? 0) + 1);
    this.unopened.add(id);
    this.tell();
    let over = false;
    return () => {
      if (over) return;
      over = true;
      const n = this.why.get(id)! - 1;
      if (n) this.why.set(id, n); else { this.why.delete(id); this.unopened.delete(id); }
      this.tell();
    };
  }
  notSeen(id: string, x: NotSeen): () => void {
    this.unseen.set(id, x);
    const back = this.leave(id);
    return () => { if (this.unseen.get(id) === x) this.unseen.delete(id); back(); };
  }
  /** The card stands open with `t`: what it holds the first time is none that came. */
  knows(t: OrgThread): void { this.first ??= new Set(saidIn(t)); }
  /** Those that came since and that he has not had on his screen, as they stand on the card. */
  came(): NotSeen[] { return [...this.unseen.values()].filter((x) => !!x.at && !!this.first && !this.first.has(x.at)).sort((a, b) => (a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1)); }
  on = (fn: () => void): (() => void) => { this.hear.add(fn); return () => { this.hear.delete(fn); }; };
}
/** When each answer of `t` was said. */
const saidIn = (t: OrgThread): string[] => [t.opener, ...t.messages].flatMap((m) => { const h = m as { at?: string; answer?: { at?: string }; replies?: Array<{ at: string }> } | undefined; return h ? [h.at, h.answer?.at, ...(h.replies ?? []).map((r) => r.at)] : []; }).concat((t as { replyAt?: string }).replyAt, t.needsAt).filter((x): x is string => !!x);
export const LongAnswersOf = createContext<LongAnswers | null>(null);

const drawnCards = new Set<LongAnswers>();
/** The card's own, for LongAnswersOf: the one around it where its card holds one already. `open`: this draws its answers, not only its frame, which may be folded. */
export function useLongAnswers(t: OrgThread, open = true): LongAnswers {
  const ref = useRef<LongAnswers | null>(null), around = useContext(LongAnswersOf);
  if (ref.current?.thread !== t.id) ref.current = new LongAnswers(t.id);
  const of = around?.thread === t.id ? around : ref.current;
  if (open) of.knows(t);
  useLayoutEffect(() => { drawnCards.add(of); return () => { drawnCards.delete(of); }; }, [of]);
  return of;
}

const NONE: ReadonlySet<string> = new Set();
/** The answers of this card that a press on several leaves alone, by message: not opened, or not on his screen yet. Known before the card is first painted. */
export function useUnopened(): ReadonlySet<string> {
  const of = useContext(LongAnswersOf), [, draw] = useReducer((n: number) => n + 1, 0), drew = of?.version;
  useLayoutEffect(() => {
    if (!of) return undefined;
    if (of.version !== drew) draw();
    return of.on(draw);
  }, [of]); // eslint-disable-line react-hooks/exhaustive-deps -- `drew` is what the first draw read
  return of?.unopened ?? NONE;
}

/** What `now` says of the card `of`, drawn again only as that changes, and before the page is painted. */
function useSaid(of: LongAnswers | null, now: () => string): string {
  const [, draw] = useReducer((n: number) => n + 1, 0), drew = now(), last = useRef({ now, drew });
  last.current = { now, drew };
  useLayoutEffect(() => {
    if (!of) return undefined;
    const hear = () => { if (last.current.now() !== last.current.drew) draw(); };
    hear();
    return of.on(hear);
  }, [of]);
  return drew;
}
/** Of the answers `ids` of this card, those a press on several leaves alone. A list draws many Requests, so one hears of its own alone. */
export function useLeftOut(ids: readonly (string | undefined)[]): ReadonlySet<string> {
  const of = useContext(LongAnswersOf), out = useSaid(of, () => (of ? ids.filter((id) => !!id && of.unopened.has(id)).join('\n') : ''));
  return out ? new Set(out.split('\n')) : NONE;
}
/** How many answers came to this card since it was drawn that he has not had on his screen, and how many of them ask him to decide. */
export function useCame(): { of: LongAnswers | null; n: number; decide: number } {
  const of = useContext(LongAnswersOf), [n = 0, decide = 0] = useSaid(of, () => { const all = of?.came() ?? []; return `${all.length} ${all.filter((x) => x.decides).length}`; }).split(' ').map(Number);
  return { of, n, decide };
}

/** The unread answers he has whole in front of him or opened, by thread, for a press that reads cards he does not press on ("Acknowledge all before <day>"). */
export function shownWhole(): ShownWhole {
  const out: Record<string, string[]> = {};
  const add = (thread: string, id: string) => { (out[thread] ??= []).push(id); };
  for (const card of drawnCards) for (const id of card.whole) add(card.thread, id);
  for (const [id, at] of storedViews(shownText(OPENED_KEY))) if (typeof at === 'string') add(at.slice(1), id);
  return out;
}

/** On an opening he has not opened (its value is the message). */
export const UNOPENED = 'data-unopened';
/** The answer a key is in is one he has not opened. */
export const isUnopened = (key: Element): boolean => !!key.closest('.org-request-response')?.querySelector(`[${UNOPENED}]`);

const openers = new WeakMap<Element, { name: string; open: () => void }>();
/** The answer `name` in `root` can be opened by a search (openFor). */
export const opensBy = (root: Element, name: string, open: () => void): void => { openers.set(root, { name, open }); };
/**
 * Opens every long answer in `card` whose hidden part has something for `is`: what he looks for is never behind a key. Once each for the
 * words he searches (`done`: those a pass over them met open or opened), so his "Show less" stands. Answers whether any did.
 */
export function openFor(card: Element, is: (hidden: Element) => boolean, done: Set<string>): boolean {
  let any = false;
  for (const key of card.querySelectorAll('.light-opening > .light-opening-key')) {
    const root = key.parentElement!, by = openers.get(root);
    if (!by || done.has(by.name)) continue;
    const shut = root.hasAttribute('data-opening');
    if (shut && !blocksIn(root).some((b) => b.hidden && is(b))) continue;
    done.add(by.name);
    if (shut) { any = true; by.open(); }
  }
  return any;
}

/** Whether the answer is one to cut: an answer he is to read, not one that asks him, was asked, or is a decision. Pure. */
export const isToRead = (t: Pick<OrgThread, 'closed'>, each: Pick<Each, 'status' | 'acks' | 'ask' | 'ended'>, p: { asks?: unknown; decided?: unknown; chose?: unknown; over?: unknown }): boolean =>
  !t.closed && each.status === 'read' && each.acks.length > 0 && !each.ask && !each.ended && !p.asks && !p.decided && !p.chose && !p.over;
