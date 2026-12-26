/**
 * The sign-ins the user owes now, as one card on the main agent's Threads (experiment
 * `letters_as_threads`; 2026-12-24: a warning letter lay unread for two nights in a row while he
 * worked in Walnut all evening, in his chats and his Threads, and both certificates ran out).
 *
 * The card and the letters are one thing. The open sign-in letters say what is owed, whoever sent
 * them, and one function (syncSignInCard) makes the card match: opened with the first letter, one
 * line per machine for all of them, written again as machines join or leave and as the time passes,
 * and gone once no letter asks any more (every machine signed in again, or he closed the letter in
 * the inbox). A card he closes or acknowledges closes the letters it showed, once: a letter that
 * says something new after that, or that he brings back, asks again on the same card.
 *
 * Everything is judged per letter (signInCardPlan): a letter's card has one id, so it is never
 * opened twice, and a card left from an earlier expiry never stands in the way of the next one. A
 * card he wrote on, or the main agent closed, is their talk: Walnut leaves it and its letter alone.
 * Until then its title, words, line and description are Walnut's, written over at each change (a description he wrote stays).
 * It buzzes nothing (org/threads-store.ts): the letter's own push did. Leader only.
 */
import crypto from 'node:crypto';
import { movedAway, setReply, type OrgThread } from '../org/threads-model.js';
import { descriptionOf } from '../org/thread-reply-view.js';
import { applyDescription, applyLatest } from '../org/thread-latest-write.js';
import { validReplies } from '../org/thread-requests.js';
import { log } from '../../logging/index.js';
import { experimentCache } from '../experimental-cache.js';
import { credentialAfterFold, credentialScopes, signInAskOpen, type CredentialAsk } from './credential-ask.js';
import { inSignInRound, signInMachines } from './sign-in-round.js';
import { SIGN_IN_CARD_DONE, SIGN_IN_CARD_OFF, signInCardLabel, signInCardWords, signInTitle, type CardWords, type LetterClock } from './walnut-letters/sign-in-words.js';
import { walnutLetterLanguage } from './walnut-letters/languages.js';
import type { LetterRecord } from './types.js';

const flag = experimentCache('letters_as_threads');

/** The one thread id of the card a letter opens. */
export function signInCardId(letterId: string): string {
  return `th-${crypto.createHash('sha256').update(`sign-in:${letterId}`).digest('hex').slice(0, 24)}`;
}

/** A sign-in card, open or closed: its opener names the letter its id comes from. */
export function isSignInCard(t: Pick<OrgThread, 'id' | 'opener'>): boolean {
  return t.opener?.from === 'letter' && !!t.opener.ref && t.id === signInCardId(t.opener.ref);
}

/**
 * The letter still asks him to sign in. `cardAt`: since when a card stands for it: what was owed then
 * is owed until it is renewed or the letter closes, however long ago it was asked (a login that ran
 * out last night is still out in the morning). Without a card, only a round that is on opens one, so
 * a letter left open for weeks opens none. Pure.
 */
export function owesSignIn(l: LetterRecord, now: number, cardAt?: number): boolean {
  if (!signInAskOpen(l) || l.signInDoneAt || l.settled) return false;
  return credentialScopes(l.credentialAsk!).some((s) => inSignInRound(l, s, now) || (cardAt !== undefined && inSignInRound(l, s, cardAt)));
}

/** The letters a card shows. */
export const shows = (t: OrgThread): readonly string[] => t.signInLetters ?? (t.opener?.ref ? [t.opener.ref] : []);
/** Walnut's to write: it waits on him, and he and the main agent said nothing on it. */
const isLive = (t: OrgThread): boolean => !t.closed && t.state === 'needs' && !t.messages.length;

type Asking = Pick<LetterRecord, 'id' | 'createdAt' | 'archivedAt' | 'thread'>;

/** When the letter last asked: sent, a later turn of a sender, or brought back to the inbox. */
function askedAt(l: Asking): number {
  return Math.max(l.createdAt, l.archivedAt ?? 0, ...(l.thread ?? []).filter((t) => t.from === 'agent').map((t) => t.at));
}

/** Walnut's own last words on a card: it closed it itself, so it may open it again. */
const OWN_LAST_WORDS = new Set([...Object.values(SIGN_IN_CARD_DONE), ...Object.values(SIGN_IN_CARD_OFF)].map((w) => w.reply));
const ownClose = (t: OrgThread): boolean => !!t.reply && OWN_LAST_WORDS.has(t.reply);
/**
 * When he put the card away: closed it, or acknowledged it and wrote nothing after (an Acknowledge
 * parks an open card, experiment ack_means_known). 0: he did not.
 */
function hisClose(t: OrgThread): number {
  if (t.closed) return t.closed.by === 'human' ? Date.parse(t.closed.at) || 0 : 0;
  const acked = t.state !== 'needs' && t.ackedAt ? Date.parse(t.ackedAt) || 0 : 0;
  return acked && !t.messages.some((m) => Date.parse(m.at) > acked) ? acked : 0;
}

/** What to do about the cards: letters to close with them, what is asked now, and on which card. */
export interface SignInCardPlan<L> {
  /** Letters he closed with their card. */
  archive: L[];
  /** The letters the card shows, the oldest first. */
  show: L[];
  /** The card that shows them: one there already, or the id of the one to open. */
  card?: string;
  /** Cards that show nothing any more. */
  end: OrgThread[];
}

/** Whether a card already stands for the letter, so none is opened beside it: his talk with the main agent, or one that agent closed. */
function standsFor(t: OrgThread, l: Asking): boolean {
  if (isLive(t) || ownClose(t) || hisClose(t)) return false;
  // Closed by the main agent: over until the letter asks again.
  return !t.closed || askedAt(l) <= (Date.parse(t.closed.at) || 0);
}

/** `cards`: every sign-in card, where it lives now; `taken`: thread ids that are no card any more (merged away). Pure. */
export function signInCardPlan<L extends Asking>(cards: readonly OrgThread[], letters: readonly L[], taken: ReadonlySet<string> = new Set()): SignInCardPlan<L> {
  const of = (l: L) => cards.filter((t) => shows(t).includes(l.id));
  // Only the letters on the card he closed go with it.
  const archive = letters.filter((l) => of(l).some((t) => askedAt(l) <= hisClose(t)));
  const show = letters.filter((l) => !archive.includes(l) && !taken.has(signInCardId(l.id)) && !of(l).some((t) => standsFor(t, l)));
  // A closed card with his words on it stays their record: it never opens again under other words.
  const free = show.map((l) => signInCardId(l.id)).find((id) => !cards.some((t) => t.id === id && t.messages.length));
  const card = show.length ? cards.find(isLive)?.id ?? free : undefined;
  // One he acknowledged ends too, once its letter is closed: parked, it would come back as news.
  const end = cards.filter((t) => t.id !== card && !t.closed && (isLive(t) || !!hisClose(t)));
  return { archive, show: card ? show : [], ...(card ? { card } : {}), end };
}

/** The line under the title and the description, Walnut's to write as the card is; a description he wrote stays. Mutates `next`. */
function labelled(next: OrgThread, cur: OrgThread, words: CardWords, at: string): void {
  applyLatest(next, cur, words.tldr, at);
  if (cur.descriptionBy !== 'human') applyDescription(next, words.description);
}

/** The card saying `words` now; null: it does already. A closed one opens again, as asked at `at`. Pure. */
export function shownCard(t: OrgThread, words: CardWords, letters: readonly string[], at: string): OrgThread | null {
  const live = isLive(t);
  // The whole words: past the store's length `reply` holds them cut (setReply), and each sync would write them again.
  if (live && t.title === words.title && descriptionOf(t) === words.reply && shows(t).join() === letters.join() && t.latest === words.tldr && (t.descriptionBy === 'human' || t.description === words.description)) return null;
  const { closed: _c, snoozed, ackedAt: _a, ackedResult: _r, ackDone: _d, ackPlaced: _p, ...rest } = t;
  const next: OrgThread = {
    ...rest, ...(live && snoozed ? { snoozed } : {}), title: words.title, ask: words.title, state: 'needs', signInLetters: [...letters],
    // Rewritten, it is no news: its time stays the one it was asked at.
    opener: { ...(live ? askedNow(t.opener!, words) : t.opener!), text: words.title }, ...(live ? {} : { replyAt: at, by: 'agent' as const }), updatedAt: at,
  };
  setReply(next, words.reply, 'agent', undefined);
  labelled(next, t, words, at);
  return next;
}

/**
 * The first post of a card that waits on him, asking in `words` now: Walnut's own standing question is written over, so
 * it says what is owed now and never beside what it said before. Every other reply stays, the main agent's too
 * (2026-12-25: each write here took them all off, and what a card had said was gone once it ended). Pure.
 */
function askedNow(opener: NonNullable<OrgThread['opener']>, words: CardWords): NonNullable<OrgThread['opener']> {
  const { replies } = opener as { replies?: unknown };
  const own = [...validReplies(replies)].reverse().find((r) => r.kind === 'ask' && !r.acted && !r.sid && !r.write && !r.msgId);
  return own ? { ...opener, replies: validReplies(replies).map((r) => (r.name === own.name ? { ...r, text: words.reply, ask: words.title } : r)) } as typeof opener : opener;
}

/** The card closed: by his own press, or saying `last` beside what it said before. Pure. */
export function endedCard(t: OrgThread, last: CardWords, at: string): OrgThread {
  const his = hisClose(t);
  const { snoozed: _s, ...rest } = t;
  if (his) {
    const acked: OrgThread = { ...rest, updatedAt: at, closed: { how: 'acked', at: new Date(his).toISOString(), by: 'human', told: true } };
    // The line under its title said it waits on him.
    applyLatest(acked, t, '', at);
    return acked;
  }
  const { ask: _ask, ...said } = rest;
  const next: OrgThread = {
    ...said, title: last.title, state: 'answered', replyAt: at, opener: { ...t.opener!, text: last.title },
    updatedAt: at, by: 'agent', closed: { how: 'dropped', at, by: 'agent', told: true },
  };
  setReply(next, last.reply, 'agent', undefined);
  // The main agent's line under the title still said it waits on him (2026-12-25).
  applyLatest(next, t, last.tldr, at);
  return next;
}

function newCard(id: string, letters: readonly string[], words: CardWords, at: string): OrgThread {
  const card: OrgThread = {
    id, title: words.title, titled: true, ask: words.title, state: 'needs', reply: words.reply, replyAt: at, reply_by: 'agent', messages: [], signInLetters: [...letters],
    opener: { text: words.title, at, from: 'letter', ref: letters.find((l) => signInCardId(l) === id)!, by: 'agent' }, createdAt: at, updatedAt: at, by: 'agent',
  };
  labelled(card, { ...card }, words, at);
  return card;
}

/** What the card says for `letters`: their machines together, each with the step its sender gave. */
async function cardWords(letters: readonly LetterRecord[], clock: LetterClock): Promise<CardWords> {
  const [{ getConfig }, { getLetter }, { stepReader }, lang] = await Promise.all([
    import('../config-manager.js'), import('./store.js'), import('./sign-in-refresh.js'), walnutLetterLanguage().catch(() => 'en' as const),
  ]);
  const config = await getConfig();
  const ask = letters.slice(1).reduce<CredentialAsk>((all, l) => credentialAfterFold(l.credentialAsk!, all), letters[0]!.credentialAsk!);
  // Every word a sender wrote, the newest first: a letter's turns, then its own document.
  const said: string[] = [];
  for (const l of [...letters].reverse()) {
    const full = await getLetter(l.id).catch(() => null);
    if (!full) continue;
    for (const t of [...full.thread].reverse()) if (t.from === 'agent') said.push((t as { body?: string }).body || t.text);
    if (full.body && full.bodyFormat !== 'html') said.push(full.body);
  }
  const nameOf = (host: string) => config.hosts?.[host]?.label || host;
  const machines = signInMachines(lang, ask, nameOf, stepReader(config, said, credentialScopes(ask).map((s) => s.host)));
  return { title: signInTitle(lang, machines, clock), reply: signInCardWords(lang, machines, clock), ...signInCardLabel(lang, machines, clock) };
}

let chain: Promise<unknown> = Promise.resolve();

/** Make the card match the open sign-in letters (see the header). One at a time; never throws. */
export function syncSignInCard(clock?: LetterClock): Promise<void> {
  const next = chain.then(() => syncNow(clock ?? { now: Date.now() })).catch((err: unknown) => {
    log.notif.warn('sign-in card: not synced', { error: err instanceof Error ? err.message : String(err) });
  });
  chain = next;
  return next;
}

/** The cards the last sync saw: a change to one of them is a reason to look again (letter-threads.ts). */
let seen: ReadonlySet<string> = new Set();
export const isSeenSignInCard = (threadId: string | undefined): boolean => !!threadId && seen.has(threadId);

/** A card moved to a VP leaves a pointer on the main agent's list, followed this long. */
const MOVED_FOLLOW_MS = 48 * 3_600_000;

/** The sign-in cards of the main agent's list, each where it lives now (`node`), and the ids on that list that are no card any more. */
async function readCards(main: string, now: number): Promise<{ cards: OrgThread[]; node: Map<string, string>; taken: Set<string> }> {
  const store = await import('../org/threads-store.js');
  const node = new Map<string, string>();
  const cards: OrgThread[] = [];
  const taken = new Set<string>();
  for (const t of (await store.readThreads(main)).threads) {
    let at = { node: main, thread: t };
    if (movedAway(t) && now - Date.parse(t.updatedAt) < MOVED_FOLLOW_MS) at = (await store.threadHolder(main, t.id)) ?? at;
    if (isSignInCard(at.thread) && !movedAway(at.thread) && !at.thread.mergedInto) { cards.push(at.thread); node.set(t.id, at.node); } else taken.add(t.id);
  }
  return { cards, node, taken };
}

/** The sign-in cards that stand before him now: the letters each `shows` ask him while it does (sessions/letter-pointer.ts). */
export async function standingSignInCards(): Promise<OrgThread[]> {
  const main = await (await import('../org/org-store.js')).findMainTask();
  return main ? (await readCards(main.id, Date.now())).cards.filter(isLive) : [];
}

async function syncNow(clock: LetterClock): Promise<void> {
  if ((await import('../server-role.js')).isFollower()) return;
  const [{ findMainTask }, store, inbox] = await Promise.all([import('../org/org-store.js'), import('../org/threads-store.js'), import('./store.js')]);
  const main = await findMainTask();
  if (!main || !(await import('../org/keeps-threads.js')).keepsThreads(main)) return;
  const on = await flag.on();
  // An inbox that cannot be read owes nobody an answer: it throws, and the card stays as it is.
  const inboxNow = on ? await inbox.openLettersShared({ readErrors: 'throw' }) : [];

  const { cards, node, taken } = await readCards(main.id, clock.now);
  const since = (l: LetterRecord) => cards.filter((t) => isLive(t) && shows(t).includes(l.id)).map((t) => Date.parse(t.replyAt ?? t.createdAt))[0];
  const letters = inboxNow.filter((l) => owesSignIn(l, clock.now, since(l))).sort((a, b) => a.createdAt - b.createdAt);
  const plan = signInCardPlan(cards, letters, taken);
  for (const l of plan.archive) {
    await inbox.setLetterState(l.id, 'archived', true);
    log.notif.info('sign-in card: he closed it, so its letter is closed', { letterId: l.id });
  }
  seen = new Set([...node.keys(), ...(plan.card ? [plan.card] : [])]);

  const at = new Date().toISOString();
  /** One card written, unless it changed since it was read: that change looks again itself. */
  const write = (id: string, was: OrgThread | undefined, next: OrgThread) => store.writeThreadsFor(node.get(id) ?? main.id, (cur) => {
    const now = cur.threads.find((t) => t.id === id);
    if (now?.updatedAt !== was?.updatedAt || now?.state !== was?.state) return { file: cur, out: false };
    return { file: { ...cur, threads: now ? cur.threads.map((t) => (t === now ? next : t)) : [...cur.threads, next] }, out: true, changed: { kind: was ? 'updated' : 'opened', threadId: id } };
  });
  const note = (threadId: string, how: string) => log.notif.info('sign-in card: written', { threadId, how, letters: plan.show.map((l) => l.id) });
  if (plan.end.length) {
    const last = (on ? SIGN_IN_CARD_DONE : SIGN_IN_CARD_OFF)[await walnutLetterLanguage().catch(() => 'en' as const)];
    for (const t of plan.end) if (await write(t.id, t, endedCard(t, last, at))) note(t.id, 'closed');
  }
  if (!plan.card) return;
  const words = await cardWords(plan.show, clock);
  const ids = plan.show.map((l) => l.id);
  const was = cards.find((t) => t.id === plan.card);
  const next = was ? shownCard(was, words, ids, at) : newCard(plan.card, ids, words, at);
  if (next && await write(plan.card, was, next)) note(plan.card, !was ? 'opened' : was.closed || was.state !== 'needs' ? 'opened again' : 'updated');
}
