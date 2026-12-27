/**
 * The candidate stage of one node's reflection (pipeline.ts judges what it finds): every moment of
 * its team worth a look, read-only, so a replay (scripts/reflection-replay.mjs) runs the same code
 * over a copy of real data and sends nothing. Its inputs:
 *
 *  - his messages to the ordinary tasks of the team (user-asks/<task>.json);
 *  - his messages in the Threads of the node itself and of every Main or lead task in its team
 *    (threads-store.ts readThreads): Main and the leads file his words there, never in user-asks
 *    (2026-11-20: 308 of his 442 messages that day were thread messages, and none was read);
 *  - every ask of the team in Needs you (user_status.state 'needs'), judged once per decision, with
 *    his messages of the last 48 hours in that task and the threads that went to it as the evidence
 *    of what he already said yes to or answered;
 *  - every answer to him in another language than his reply-language setting asks for (language.ts):
 *    one finding a session (or thread) a day, no model call.
 *
 * A task whose own lead reflects is left to that lead, so one moment is judged by one node.
 *
 * A card answer (`Answer to "<ask>": <words>`) is read as his words only: the quoted ask is the
 * agent's, and it is what his words answer.
 */
import crypto from 'node:crypto';
import { dutyOn } from '../duties/node-duties.js';
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { lastAssistantBefore, threadLater, threadTurns, turnsAround, type ReadTranscript, type TurnText } from './context.js';
import { ownCardsOf, ownCardText } from './own-cards.js';
import { type PlainMessage, type ReadAs } from './words-read.js';
import { manyRoundWindows, messageSignals, parseCardAnswer, type ReflectionSignal, type RoundsWindow, type SpokenMessage } from './signals.js';
import { asksForEnglish, readsNotChinese, wantsChinese } from './language.js';
import { managedTasks, managerOf } from './team.js';
import { localDate } from './state.js';

/**
 * A moment older than this is not judged: its correction would come too late. Three days, so a day
 * whose judge budget ran out early has its leftovers judged on the next days (2026-11-23 audit: a
 * node spent its 40 calls by 11:09 UTC and the rest of that day was never judged).
 */
export const MOMENT_MAX_AGE_MS = 72 * 3600_000;
/** A message is judged once the session had this long to answer it. */
export const ANSWER_GRACE_MS = 3 * 60_000;
/** A needs ask's evidence: his messages this far back, at most EVIDENCE_MAX (the newest), each cut to EVIDENCE_TEXT_MAX. */
export const EVIDENCE_MS = 48 * 3600_000;
export const EVIDENCE_MAX = 30;
export const EVIDENCE_TEXT_MAX = 600;

/** A thread message as the reflection reads it (threads-model.ts ThreadMessage, the fields it needs). */
/** `key`: the send's own id, the same on the task's record of his messages. */
export interface ReflectionThreadMessage { key?: string; id: string; at: string; text: string; sid?: string; images?: string[]; answer?: { text: string; at: string; sid?: string } }
/** One choice on a card (user-status.ts AskOption, the fields the reflection reads). */
export interface CardOption { label: string; recommended?: boolean }
/**
 * `tasks`: the tasks the thread went to (OrgThread.tasks). In needs (`state`), the card he reads:
 * its summary (`reply`, written by `replySid`) and its buttons (`options`).
 */
export interface ReflectionThread {
  id: string; title: string; messages: ReflectionThreadMessage[]; tasks?: string[];
  state?: string; closed?: boolean; reply?: string; replyAt?: string; replySid?: string; updatedAt?: string; options?: CardOption[];
  /** The decision the card asks (minted once per ask), and whether its card shows another's words (a task's ask, a letter, a choice). */
  askId?: string; cardOfOther?: boolean;
  /** The decision that waits on him there while `reply` says something newer (org/kept-served.ts), and the session that asked it, never the one that wrote `reply`: the card he reads (asRead). */
  kept?: Pick<ReflectionThread, 'reply' | 'replyAt' | 'options' | 'askId' | 'replySid'>;
}

/** The thread as the card he reads: asking the decision it keeps. Pure. */
export const asRead = (th: ReflectionThread): ReflectionThread => (th.kept ? { ...th, askId: undefined, replySid: undefined, ...th.kept, state: 'needs' } : th);

export interface Candidate {
  key: string;
  signal: ReflectionSignal;
  /** Other signals the same message carries. */
  also?: ReflectionSignal[];
  /** The task the moment belongs to: the thread's owner for a thread message. Its correction goes here. */
  task: Task;
  /** The session judged and corrected; '' when none is known. */
  sessionId: string;
  /** Why its correction is recorded but never sent (an ask whose asking session is unknown). */
  hold?: 'no_asking_session' | 'no_session';
  /** needs_ask: which card or decision it is (a thread card's ask id, an ask's decision id or words): one correction a while per card. */
  cardId?: string;
  /** His messages it is about (oldest first); none for an ask he has not answered. */
  messages: SpokenMessage[];
  from: string;
  to: string;
  /** Why it was picked, in a few words (logs, the replay). */
  why: string;
  thread?: { id: string; title: string };
  /** His words were on this task's thread: its messages and answers before them, shown with the session's turns. */
  beside?: TurnText[];
  /** The conversation already known (a thread's messages and answers): no transcript is read. */
  context?: TurnText[];
  /** A thread's answers after the moment (context.ts threadLater): what the node did since, for the judge's LATER. */
  later?: TurnText[];
  /** needs_ask: the ask Needs you showed him, and its decision. */
  ask?: { text: string; decisionId?: string };
  /** needs_ask on the status line: the task's own thread cards that wait on him beside it (own-cards.ts). */
  ownCards?: string[];
  /** needs_ask: his messages of the last EVIDENCE_MS in the task and the threads that went to it. */
  evidence?: SpokenMessage[];
  /** wrong_language: the answer measured. */
  answer?: { text: string; at: string };
  /** Keys of the other messages judged with this one, in one call (foldBursts). */
  folded?: string[];
}

/** Messages of his in one place at most this far apart are one burst; at most BURST_MAX of them share a judge call. */
export const BURST_GAP_MS = 5 * 60_000;
export const BURST_MAX = 6;

/** A moment of his own words (anything but an ask that waits on him unanswered): the day's calls go to these first. */
export const hisWords = (c: Pick<Candidate, 'signal'>): boolean => c.signal !== 'needs_ask';

/**
 * His messages that wait together and came minutes apart in one task or thread, to one session, as one candidate: one
 * mistake he said in several messages costs one judge call, not one each (2026-12-22: five angry messages in nine
 * minutes waited for five). Only messages that share a signal: another complaint keeps a call of its own (one call gives
 * one finding): anger alone goes with any of them, but two messages that each name a fault share one only when the fault
 * is the same (review of the 2026-12-23 change). A message on its own, a card answer, a long talk and an ask stay as they are. Pure.
 */
export function foldBursts(candidates: readonly Candidate[]): Candidate[] {
  const alone = (c: Candidate) => !/^t?msg:/.test(c.key) || c.messages.length !== 1 || !!parseCardAnswer(c.messages[0]!.text);
  const place = (c: Candidate) => `${c.task.id}|${c.thread?.id ?? ''}|${c.sessionId}`;
  const signalsOf = (c: Candidate) => [c.signal, ...(c.also ?? [])];
  const out: Candidate[] = [];
  const open = new Map<string, Candidate[]>();
  const close = (key: string) => {
    const run = open.get(key) ?? [];
    open.delete(key);
    if (run.length < 2) { out.push(...run); return; }
    const last = run[run.length - 1]!;
    const all = [...new Set(run.flatMap(signalsOf))];
    // A specific fault leads anger, as in one message (signals.ts messageSignals).
    const signals = [...all.filter((s) => s !== 'frustration'), ...all.filter((s) => s === 'frustration')];
    const joined = (turns: TurnText[]) => { const seen = new Set<string>(); return turns.sort((a, b) => a.at.localeCompare(b.at)).filter((t) => { const k = `${t.role}|${t.at}|${t.text}`; return !seen.has(k) && !!seen.add(k); }); };
    const context = joined(run.flatMap((c) => c.context ?? []));
    const beside = joined(run.flatMap((c) => c.beside ?? []));
    out.push({
      ...last, ...withAlso(signals), messages: run.flatMap((c) => c.messages), from: run[0]!.from, folded: run.slice(0, -1).map((c) => c.key),
      ...(last.context ? { context } : {}), ...(beside.length ? { beside } : {}), why: `${run.length} messages together: ${signals.join(', ')}${last.thread ? ' in a thread' : ''}`,
    });
  };
  for (const c of [...candidates].sort((a, b) => a.to.localeCompare(b.to))) {
    if (alone(c)) { out.push(c); continue; }
    const key = place(c);
    const run = open.get(key);
    const faults = [...new Set((run ?? []).flatMap(signalsOf))].filter((s) => s !== 'frustration');
    const its = signalsOf(c).filter((s) => s !== 'frustration');
    const shares = !run || (run.some((r) => signalsOf(r).some((s) => signalsOf(c).includes(s))) && (!faults.length || !its.length || its.some((s) => faults.includes(s))));
    if (run && (!shares || run.length >= BURST_MAX || Date.parse(c.to) - Date.parse(run[run.length - 1]!.to) > BURST_GAP_MS)) close(key);
    open.set(key, [...(open.get(key) ?? []), c]);
  }
  for (const key of [...open.keys()]) close(key);
  return out;
}

export interface CandidateDeps {
  readTranscript: ReadTranscript;
  /** His messages per task (user-asks.ts). */
  readMessages: (taskId: string) => Promise<Array<SpokenMessage & { sid?: string; key?: string }>>;
  /** The Threads of a Main or lead task (threads-store.ts). */
  readThreads: (taskId: string) => Promise<ReflectionThread[]>;
  replyLanguage: () => Promise<string | null>;
  nowMs: () => number;
  /** The session a send to this task reaches now (session-send-core.ts currentSessionOfTask): an org node's slot fields are empty. */
  currentSession?: (task: Task) => Promise<string>;
  /** The task's session running when a message was written (session-send-core.ts sessionOfTaskAt), for one that names none. */
  sessionAt?: (task: Task, at: string) => Promise<string>;
}

/**
 * A task's session now: the send's own pick ('' when no session of it is live: never an archived slot),
 * or, without that lookup, its slot fields. A failed lookup throws: it is no answer, not "no session".
 */
export async function sessionNowOf(task: Task, deps: { currentSession?: (task: Task) => Promise<string> }): Promise<string> {
  if (deps.currentSession) return deps.currentSession(task);
  return task.session_id || task.exec_session_id || '';
}

/** The session a message of his went to: its own, else the task's session running then, else (no such lookup) the session now. */
async function sessionOfMessage(task: Task, m: { sid?: string; at: string }, deps: CandidateDeps, now: () => Promise<string>): Promise<string> {
  if (m.sid) return m.sid;
  if (deps.sessionAt) return deps.sessionAt(task, m.at).catch(() => '');
  return now().catch(() => '');
}

interface Pass { now: number; floor: string; /** When the switch went on: nothing before it is judged, waiting or not. */ since: string; /** Moments left waiting for a judge call: read past the window, never lost to age. */ waiting: ReadonlySet<string>; seen: ReadonlySet<string>; lang: boolean; deps: CandidateDeps; out: Candidate[]; quiet: string[]; /** His messages no word list picked, and what those read before read as (words-read.ts). */ plain: PlainMessage[]; readAs: Readonly<Record<string, { as: ReadAs }>>; /** His messages from here on are read for what they mean. */ wordsFrom: string; threadsOf: (taskId: string) => Promise<ReflectionThread[]> }
/** What every candidate of one place shares: its task, session, thread. */
type Place = Pick<Candidate, 'task' | 'sessionId' | 'thread' | 'hold'>;

const withAlso = (signals: ReflectionSignal[]) => ({ signal: signals[0], ...(signals.length > 1 ? { also: signals.slice(1) } : {}) });
/** A moment this pass may judge: inside the window, or one left waiting since the switch went on. */
const inReach = (p: Pass, at: string, key: string) => at > p.floor || (at > p.since && p.waiting.has(key));
const has = (p: Pass, key: string) => p.seen.has(key) || p.out.some((c) => c.key === key);
const sha12 = (t: string) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 12);

/**
 * One of his messages with a signal. `before` is what the agent said just before (read only when the
 * words carry a signal; a card answer's own ask stands for it). True when it became a candidate.
 */
async function signalStep(
  p: Pass, key: string, m: SpokenMessage, place: Place, before: () => Promise<string | undefined>, extra: Partial<Candidate> = {},
): Promise<boolean> {
  if (p.seen.has(key) || p.now - Date.parse(m.at) < ANSWER_GRACE_MS) return false;
  const card = parseCardAnswer(m.text);
  const words = card?.words ?? m.text;
  const make = (signals: ReflectionSignal[], how = ''): Candidate => ({
    key, ...withAlso(signals), ...place, messages: [m], from: m.at, to: m.at, ...extra,
    why: `${signals.join(', ')}${how}${card ? ' (in a card answer)' : ''}${place.thread ? ' in a thread' : ''}`,
  });
  // No word list picked it: read for what it means, once (words-read.ts).
  const plain = (): boolean => {
    const as = p.readAs[key]?.as;
    if (as && as !== 'none') { p.out.push(make([as], ' (read)')); return true; }
    if (!as && m.at > p.wordsFrom) p.plain.push({ key, at: m.at, words, before: card ? async () => card.ask : before, make: (signal) => make([signal], ' (read)') });
    return false;
  };
  const every = messageSignals(words);
  if (!every.length) return plain();
  // Only an overrule depends on the turn before, and only then is it read. Unknown (no transcript): no overrule can be told.
  const signals = card || every.includes('overruled') ? messageSignals(words, (card ? card.ask : await before()) ?? '') : every;
  if (!signals.length) return plain();
  p.out.push(make(signals));
  return true;
}

/** The closed many-round windows of one place's messages. */
function roundsStep(p: Pass, msgs: readonly SpokenMessage[], keyOf: (w: RoundsWindow) => string, place: (w: RoundsWindow) => Place & Partial<Candidate>): void {
  // The windows of every message, never only those after the floor: cut at the floor, an old talk's
  // tail made a new window that was judged days late as if new (2026-11-26: his 11-23 words, judged
  // on 11-26 by two nodes). A window that began at or before the floor was judged then, or is too old.
  for (const w of manyRoundWindows(msgs, p.now)) {
    const key = keyOf(w);
    if (!inReach(p, w.from, key)) continue;
    if (has(p, key)) continue;
    const mine = msgs.filter((m) => w.ids.includes(m.id));
    p.out.push({ key, signal: 'many_rounds', ...place(w), messages: mine, from: w.from, to: w.to, why: `many_rounds (${mine.length} messages, ${w.followUps} follow-ups)` });
  }
}

/** An answer to one of his messages, as the language check reads it. */
interface Answered { his?: SpokenMessage; answer: { text: string; at: string }; sid: string; place: Place & Partial<Candidate> }

/**
 * Every answer to him in another language than his setting: one candidate a session a day (or a
 * task's thread when no session is known). An answer to a message that asks for English text is exempt.
 */
function languageStep(p: Pass, answers: readonly Answered[], fallback: (a: Answered) => string): void {
  if (!p.lang) return;
  for (const a of answers) {
    if (a.answer.at <= p.floor || !readsNotChinese(a.answer.text)) continue;
    if (a.his && asksForEnglish(parseCardAnswer(a.his.text)?.words ?? a.his.text)) continue;
    const key = `lang:${a.sid || fallback(a)}:${localDate(Date.parse(a.answer.at))}`;
    if (has(p, key)) continue;
    p.out.push({
      key, signal: 'wrong_language', ...a.place, sessionId: a.sid, messages: a.his ? [a.his] : [], from: a.answer.at, to: a.answer.at,
      answer: a.answer, why: `wrong_language (${a.place.thread ? 'a thread answer' : 'a session answer'})`,
    });
  }
}

/** The session's text turns that answer one of his messages: after his turn, before any other sender's. */
function answersToHim(turns: readonly TurnText[], since: string): Array<{ his: TurnText; answer: TurnText }> {
  const out: Array<{ his: TurnText; answer: TurnText }> = [];
  let his: TurnText | undefined;
  for (const t of turns) {
    if (t.role === 'user') his = t;
    else if (t.role === 'agent') his = undefined;
    else if (his && his.at >= since) out.push({ his, answer: t });
  }
  return out;
}

/** His messages to one ordinary task: a signal, a closed many-round window, an answer in the wrong language. */
async function taskCandidates(task: Task, p: Pass): Promise<void> {
  const every = [...await p.deps.readMessages(task.id)].sort((a, b) => a.at.localeCompare(b.at));
  const all = every.filter((m) => m.at > p.floor);
  const old = every.filter((m) => m.at <= p.floor && inReach(p, m.at, `msg:${task.id}:${m.id}`));
  // A waiting long talk is older than what is read for its words: its messages' sessions are looked up too.
  const oldTalk = [...p.waiting].some((k) => k.startsWith(`rounds:${task.id}:`));
  const cache = new Map<string, Promise<TurnText[]>>();
  const turns = (sid: string, from: string, to: string, whole = false) => {
    if (!sid) return Promise.resolve([]);
    const k = `${sid}|${from}|${to}|${whole}`;
    if (!cache.has(k)) cache.set(k, turnsAround(sid, from, to, p.deps.readTranscript, { turnsBefore: whole ? 4 : 1, whole }).catch(() => []));
    return cache.get(k)!;
  };
  let nowSid: Promise<string> | undefined;
  const now = () => (nowSid ??= sessionNowOf(task, p.deps));
  const sidOf = new Map<string, string>();
  for (const m of oldTalk ? every.filter((x) => x.at > p.since) : [...old, ...all]) sidOf.set(m.id, await sessionOfMessage(task, m, p.deps, now));
  // What he wrote on one of the task's Threads is about that thread: its messages and answers before his words are what
  // he reacts to as often as the session's last turn, which may be about another (2026-12-25 audit: 196 of his 216 messages
  // in two days were on a task's thread, and each was judged with the session's turns alone).
  const placed = new Map((every.length ? await p.threadsOf(task.id) : []).flatMap((th) => {
    const msgs = [...th.messages].sort((a, b) => a.at.localeCompare(b.at));
    return msgs.flatMap((m, i) => (m.key ? [[m.key, { th, msgs, i }] as const] : []));
  }));
  const threadOf = (m: { key?: string; at: string }) => {
    const on = m.key ? placed.get(m.key) : undefined;
    if (!on) return undefined;
    // Beside the session's turns, never in their place: what a turn no message of his began told him stands on no answer.
    return { th: on.th, beside: threadTurns(on.msgs, on.i).filter((t) => t.at < m.at) };
  };
  for (const m of [...old, ...all]) {
    const sid = sidOf.get(m.id) ?? '';
    const on = threadOf(m);
    await signalStep(p, `msg:${task.id}:${m.id}`, m, { task, sessionId: sid, ...(on ? { thread: { id: on.th.id, title: on.th.title } } : {}) },
      // An overrule turns down the thread's last answer or the session's last turn: either may hold what he was told.
      async () => [on && lastAssistantBefore(on.beside, m.at), lastAssistantBefore(await turns(sid, m.at, m.at), m.at)].filter(Boolean).join('\n\n'),
      on?.beside.length ? { beside: on.beside } : {});
  }
  roundsStep(p, every, (w) => `rounds:${task.id}:${w.ids[0]}`, (w) => ({ task, sessionId: sidOf.get(w.ids[w.ids.length - 1]) ?? '' }));
  if (!p.lang || !all.length) return;
  // The session's answers to him since his first new message, read once until he writes again.
  const last = all[all.length - 1];
  const checked = `langchk:${task.id}:${last.id}`;
  if (p.seen.has(checked)) return;
  const sid = sidOf.get(last.id) ?? '';
  const t = await turns(sid, all[0].at, last.at, true);
  if (t.some((x) => x.role === 'assistant' && x.at > last.at)) p.quiet.push(checked);
  languageStep(p, answersToHim(t, all[0].at).map(({ his, answer }) => ({
    his: { id: '', at: his.at, text: his.text }, answer: { text: answer.text, at: answer.at }, sid, place: { task, sessionId: sid },
  })), () => task.id);
}

/** His messages in one Main or lead task's Threads: a signal, a closed many-round window, an answer in the wrong language. */
async function threadCandidates(owner: Task, p: Pass): Promise<void> {
  for (const th of await p.threadsOf(owner.id)) {
    const msgs = [...th.messages].sort((a, b) => a.at.localeCompare(b.at));
    const thread = { id: th.id, title: th.title };
    // A thread message's own session, never the owner's current one: with none known, recorded only.
    const place = (sid: string | undefined): Place => ({ task: owner, sessionId: sid ?? '', thread, ...(sid ? {} : { hold: 'no_session' as const }) });
    // One message, one candidate: a message judged for its words is not checked for its answer's language too.
    const judged = new Set<string>();
    for (const [i, m] of msgs.entries()) {
      if (!inReach(p, m.at, `tmsg:${m.id}`)) continue;
      // Keyed by the message alone (tm- ids are unique): a thread moved to another node (thread-follow.ts)
      // is not judged again. What the agent said just before: the thread's answer to his message before.
      const hit = await signalStep(p, `tmsg:${m.id}`, m, place(m.sid),
        async () => msgs[i - 1]?.answer?.text, { context: threadTurns(msgs, i), later: threadLater(msgs, i) });
      if (hit) judged.add(m.id);
    }
    roundsStep(p, msgs, (w) => `trounds:${th.id}:${w.ids[0]}`, (w) => {
      const lastIdx = msgs.findIndex((m) => m.id === w.ids[w.ids.length - 1]);
      return { ...place(msgs[lastIdx]?.sid), context: threadTurns(msgs, lastIdx, w.ids.length), later: threadLater(msgs, lastIdx) };
    });
    // One chat reply is filed under every thread it answers: keyed by its session, it is found once a day.
    languageStep(p, msgs.flatMap((m, i) => (m.answer && !judged.has(m.id) ? [{
      his: m, answer: { text: m.answer.text, at: m.answer.at }, sid: m.answer.sid ?? m.sid ?? '',
      place: { ...place(m.answer.sid ?? m.sid), context: threadTurns(msgs, i, 0) },
    }] : [])), () => th.id);
  }
}

/** A card as he reads it: its words, then its buttons or that it has none. Pure. */
export function cardText(head: string, words: string, options: readonly CardOption[] | undefined, kind?: string): string {
  const buttons = options?.length
    ? `Buttons: ${options.map((o) => `[${o.label}${o.recommended ? ' (recommended)' : ''}]`).join(' ')}`
    : kind === 'yes_no' ? 'Buttons: [Yes] [No]' : 'Buttons: none (he answers in his own words)';
  return [head, words.trim() || '(no summary written: the card shows only a line Walnut took from the latest answer)', buttons].filter(Boolean).join('\n');
}

/** A task's own ask in Needs you as he reads it (its one-click form when it has one), or null when none waits. Pure. */
export function statusAskText(r: Task['user_status']): string | null {
  if (r?.state !== 'needs' || r.source !== 'session') return null;
  const form = r.askForm;
  if (form) return cardText('', [form.summary, form.more ?? ''].filter(Boolean).join('\n\n'), form.options, form.kind);
  return r.ask?.trim() ? cardText('', r.ask, undefined) : null;
}

/** A thread card waiting on him as he reads it, or null when it waits on him no more. Pure. */
export function threadCardText(of: ReflectionThread): string | null {
  const th = asRead(of);
  return th.state === 'needs' && !th.closed ? cardText(`Thread card: ${th.title}`, th.reply ?? '', th.options) : null;
}

/**
 * A thread card of the node or a lead in its team waiting on his decision (state needs): judged once
 * per decision (its ask id; with none, its summary and buttons), for whether a reader who never saw the work
 * knows from it what he decides, what is recommended, where the plan is, and can answer with one
 * click (2026-11-21, the user: "what the fucking is the plan"; the card showed one line and no buttons).
 */
/** A thread card as it is judged now, or null when it is not (closed, not waiting, too old, too new). */
function cardJudgedNow(th: ReflectionThread, p: Pass): { key: string; at: string; evidence: Array<{ id: string; at: string; text: string; said: string }> } | null {
  if (th.state !== 'needs' || th.closed) return null;
  const at = th.replyAt ?? th.updatedAt ?? th.messages[th.messages.length - 1]?.at;
  if (!at || p.now - Date.parse(at) < ANSWER_GRACE_MS) return null;
  // From before the card: a card judged days later still shows what he had said by then.
  const since = new Date(Math.min(p.now, Date.parse(at)) - EVIDENCE_MS).toISOString();
  const evidence = th.messages.filter((m) => m.at > since).slice(-EVIDENCE_MAX)
    .map((m) => ({ id: m.id, at: m.at, text: m.text.length > EVIDENCE_TEXT_MAX ? `${m.text.slice(0, EVIDENCE_TEXT_MAX)} [...]` : m.text, said: m.text.slice(0, EVIDENCE_TEXT_MAX) }));
  // Once per decision: a summary rewritten for the same ask is not judged again (each rewrite would spend a call).
  // With no ask id, once per message of his it follows: a card rewritten five times after one complaint of his
  // was judged five times on the same words (2026-11-24 audit); with none of his, once per wording.
  const newest = evidence[evidence.length - 1]?.id;
  const key = `card:${th.id}:${th.askId ?? (newest ? `after:${newest}` : sha12(cardText('', th.reply ?? '', th.options)))}`;
  return inReach(p, at, key) ? { key, at, evidence } : null;
}

async function threadCardCandidates(owner: Task, p: Pass): Promise<void> {
  for (const th of (await p.threadsOf(owner.id)).map(asRead)) {
    // A task's own ask is judged as that ask (needsAskCandidate); a letter or a choice is not the thread's words.
    if (th.cardOfOther) continue;
    const j = cardJudgedNow(th, p);
    if (!j || has(p, j.key)) continue;
    const sessionId = th.replySid ?? '';
    p.out.push({
      key: j.key, signal: 'needs_ask', task: owner, sessionId, ...(sessionId ? {} : { hold: 'no_asking_session' as const }), messages: [], from: j.at, to: j.at, cardId: th.askId ?? 'card',
      thread: { id: th.id, title: th.title }, context: threadTurns([...th.messages].sort((a, b) => a.at.localeCompare(b.at)), th.messages.length - 1, 4),
      ask: { text: threadCardText(th)! }, evidence: j.evidence, why: 'needs_ask (a thread card waiting on him)',
    });
  }
}

/**
 * An ask of the team in Needs you, once per decision (its id, or, with none, the ask's source and
 * words: never its time, which every report moves). Its evidence is his recent messages in the
 * task and in the threads that went to it; its correction goes only to the session that asked.
 */
async function needsAskCandidate(task: Task, node: Task, all: readonly Task[], p: Pass): Promise<Candidate | null> {
  const r = task.user_status;
  // Only the session's own ask: an error, a prompt, an approval, a letter or a choice is Walnut's
  // record of something else, never a question the session chose to put to him.
  if (r?.state !== 'needs' || r.source !== 'session') return null;
  const words = (r.ask ?? '').trim();
  const decisionId = r.decision?.id;
  if (!words && !decisionId) return null;
  // The card as he reads it, buttons included; keyed by its words alone, so a key never moves.
  const form = r.askForm;
  const askAt = r.at ?? r.checkedAt;
  const key = decisionId ? `ask:${task.id}:${decisionId}` : `ask:${task.id}:${r.source}:${sha12(words)}`;
  if (p.seen.has(key) || (askAt && !inReach(p, askAt, key))) return null;
  const since = new Date(Math.min(p.now, askAt ? Date.parse(askAt) : p.now) - EVIDENCE_MS).toISOString();
  const own = (await p.deps.readMessages(task.id)).filter((m) => m.at > since);
  const holders = [...new Set([(managerOf(task, all) ?? node).id, node.id])];
  // A thread card waiting on him about this task alone is where he reads the ask, buttons and links
  // included (2026-11-24 audit: six findings said "no buttons, no draft" of an ask whose card had both):
  // the ask is judged as that card shows it. A card about several tasks is not this ask's.
  const card = (await Promise.all(holders.map((id) => p.threadsOf(id)))).flat().map(asRead)
    .find((th) => th.state === 'needs' && !th.closed && th.tasks?.length === 1 && th.tasks[0] === task.id);
  // A card of its own is the one judgment of this ask, judged on its own (threadCardCandidates) whenever it
  // changes: the task's status line is not what he reads then (2026-11-25 audit: 6 of 15 wrong "not done"
  // findings judged a stale status line as his card, one card 7 times in 7 hours).
  if (card && !card.cardOfOther) return null;
  const inThreads = (await Promise.all(holders.map(async (id) => (await p.threadsOf(id))
    .filter((th) => th.tasks?.includes(task.id))
    .flatMap((th) => th.messages.filter((m) => m.at > since).map((m) => ({ id: m.id, at: m.at, text: `[in the thread "${th.title}"] ${m.text}`, said: m.text })))))).flat();
  const evidence = [...own.map((m) => ({ id: m.id, at: m.at, text: m.text, said: m.text })), ...inThreads]
    .sort((a, b) => a.at.localeCompare(b.at)).slice(-EVIDENCE_MAX)
    .map((m) => ({ ...m, text: m.text.length > EVIDENCE_TEXT_MAX ? `${m.text.slice(0, EVIDENCE_TEXT_MAX)} [...]` : m.text, said: m.said.slice(0, EVIDENCE_TEXT_MAX) }));
  const text = form ? statusAskText(r)!
    : card ? cardText(`Thread card: ${card.title}`, card.reply || words, card.options) : cardText('', words, undefined);
  // What he reads beside the status line: a card of its own Threads may hold what the line leaves out (2026-12-27 audit).
  const ownCards = (await ownCardsOf(task.id, p.threadsOf)).map(ownCardText);
  const sessionId = r.askSessionId ?? '';
  const at = askAt ?? new Date(p.now).toISOString();
  return {
    key, signal: 'needs_ask', task, sessionId, ...(sessionId ? {} : { hold: 'no_asking_session' }), messages: [], from: at, to: at, cardId: decisionId ?? sha12(words),
    ask: { text, ...(decisionId ? { decisionId } : {}) }, ...(ownCards.length ? { ownCards } : {}), evidence, why: `needs_ask${decisionId ? ` (decision ${decisionId})` : ''}`,
  };
}

/**
 * Every candidate of one node's team since `since` (and at most MOMENT_MAX_AGE_MS older than the last pass that read
 * them, `readTo`: a server that stood still for days misses none written just before), less the keys `seen`. `quiet` are keys a second look dropped, for the caller to mark seen. Reads only.
 */
export async function collectCandidates(
  node: Task, all: readonly Task[], since: string, seen: ReadonlySet<string>, deps: CandidateDeps, waiting: ReadonlySet<string> = new Set(), readTo?: string, readAs: Readonly<Record<string, { as: ReadAs }>> = {}, wordsFrom = '',
): Promise<{ candidates: Candidate[]; quiet: string[]; plain: PlainMessage[] }> {
  const now = deps.nowMs();
  const threadsCache = new Map<string, Promise<ReflectionThread[]>>();
  const p: Pass = {
    now, seen, since, waiting, deps, out: [], quiet: [], plain: [], readAs, wordsFrom,
    floor: new Date(Math.max(Date.parse(since), Math.min(now, readTo ? Date.parse(readTo) : now) - MOMENT_MAX_AGE_MS)).toISOString(),
    lang: wantsChinese(await deps.replyLanguage().catch(() => null)),
    threadsOf: (id) => {
      if (!threadsCache.has(id)) threadsCache.set(id, deps.readThreads(id).catch(() => []));
      return threadsCache.get(id)!;
    },
  };
  const guarded = async (taskId: string, step: () => Promise<unknown>) => {
    await step().catch((err) => log.task.warn('reflection: candidates not read', { nodeId: node.id, taskId, error: err instanceof Error ? err.message : String(err) }));
  };
  // A task another reflecting node below this one manages (by project or by parent, user-status.ts
  // briefTeam) is that node's to judge: one moment is judged once (11-20 replay: Main and the VP each
  // found the VP's team's messages). A completed lead runs no pass (nodesWithDuty), so its team stays here.
  const reflects = (t: Task) => (t.org_role === 'main' || t.org_role === 'lead') && t.id !== node.id && t.phase !== 'COMPLETE' && dutyOn(t, 'reflection');
  const managed = managedTasks(node, all, now);
  const covered = new Set(managed.filter(reflects).flatMap((r) => managedTasks(r, all, now).map((t) => t.id)));
  const mine = managed.filter((t) => !covered.has(t.id));
  for (const t of mine) await guarded(t.id, () => taskCandidates(t, p));
  // The same for Threads: a lead whose own reflection is on reads its Threads itself.
  const owners = [node, ...mine.filter((t) => (t.org_role === 'main' || t.org_role === 'lead') && !reflects(t))];
  for (const o of owners.filter((t, i) => owners.findIndex((x) => x.id === t.id) === i)) {
    await guarded(o.id, () => threadCandidates(o, p));
    await guarded(o.id, () => threadCardCandidates(o, p));
  }
  for (const t of mine) await guarded(t.id, async () => { const c = await needsAskCandidate(t, node, all, p); if (c) p.out.push(c); });
  return { candidates: p.out, quiet: p.quiet, plain: p.plain };
}
