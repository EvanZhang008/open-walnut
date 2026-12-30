/**
 * A voice message that reaches a session in the middle of a step waits until the step ends: the CLI
 * reads what it was sent only between two calls, so the person hears nothing for as long as a build or
 * a test runs. With the `voice_answer_beside` experiment on, the page the person is talking to asks for
 * an answer beside the running step (POST /api/v1/sessions/:id/voice/aside) right after its send, and
 * reads it aloud. It is the session's own: the CLI's `side_question` asks the same model over the same
 * context, with no tools and in one turn, and the step goes on.
 *
 * Only a page that will read the words asks for them, so they are never made for a client that cannot
 * play them, and a page that is gone by the time they come leaves nothing behind.
 *
 * The session itself must know what it said, or its next words repeat or contradict it. A side
 * question leaves nothing in the transcript, so the words go in right behind the person's message as a
 * Walnut notice (outcome `said-aloud`, its body the words alone): the session reads both at the same
 * boundary, and the chat draws that notice as words of the session, there after a reload too. When the
 * page did not get to say them after all, it reports a cut with nothing heard (voice-cut.ts).
 *
 * When the CLI reads the message before the side answer is there, the session is answering it itself,
 * and after a Stop nobody waits for it: the side answer is then dropped, never said and never noted.
 *
 * While the leader sleeps, the page is on the companion, which has neither the session nor its queue: it
 * hands the call to the host that runs the session, and that host answers it here (`asideForCompanion`).
 *
 * A side question does not see what still waits to be read. What the person said since the step began,
 * and what was answered, goes into the next question, or the second answer would not know the first.
 */
import { randomUUID } from 'node:crypto';
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { eventData } from '../event-types.js';
import { experimentCache } from '../experimental-cache.js';
import { log } from '../../logging/index.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { goneIdsOf } from '../session-channel/held-gone.js';
import { noteVoiceCut, pendingVoiceCut, settleVoiceCut } from './voice-cut.js';
import { stripTurnMarker } from '../../lib/turn-end-marker.js';
import { SAID_ALOUD_OUTCOME } from '../../lib/history-session-envelope.js';

const besideFlag = experimentCache('voice_answer_beside');

/** How long the CLI has to read the message by itself (it is between two calls) before the side question goes. */
export const READ_BY_ITSELF_MS = 700;
/**
 * An answer later than this, counted from the call, helps nobody: the step it filled in for is most likely
 * over. Under the 25 s a companion gives a call it carries to the Mac (v1-forward/proxy.ts), which takes one
 * unanswered by then for a Mac that is not there.
 */
const ANSWER_MS = 20_000;
/** Kept of that for storing the notice, which comes before the words are said. */
const STORE_MS = 2_000;
/** With less than this left no side question is asked: the quickest took about 2.5 s. */
const SHORTEST_ASK_MS = 3_000 + STORE_MS;
/** What is read aloud is one or two sentences; anything past this is not an answer to say. */
const WORDS_MAX = 600;
/** How much of the message the notice quotes: enough to know which one it was. */
const QUOTED = 120;
/** The sends remembered, all sessions together: only the ones of a running step are ever asked about. */
const SENT_MAX = 500;
/** The sessions whose running step's messages are remembered. */
const TALKS_MAX = 50;

/** One voice message of the running step (`id`: its row's), and what was said to it beside the step. `unsaid`: words were made for it, and never read aloud. */
export interface Exchange { id: string; asked: string; said?: string; unsaid?: true }

export function sideQuestionFor(asked: string, before: readonly Exchange[] = []): string {
  // An answer covers what was said before it as well (it was asked for all of that), so only what came after the last one is open.
  const answered = before.map((x) => !!x.said).lastIndexOf(true);
  const earlier = before.map((x, i) => `They said: ${JSON.stringify(x.asked)}${x.said ? ` You answered aloud: ${JSON.stringify(x.said)}` : i > answered ? ' You have not answered that yet: answer it too.' : ''}`);
  return (earlier.length
    ? `The user is talking to you by voice while your current step runs. Your conversation does not show this yet:\n${earlier.join('\n')}\nNow they said: ${JSON.stringify(asked)}\n`
    : `The user is talking to you by voice and just said, while your current step is still running: ${JSON.stringify(asked)}\n`)
    + 'Answer them now, aloud: one or two short plain sentences in their language, from what you already know, your running work included. '
    + 'You have no tools in this answer: if it needs work, say what you will do once this step ends, never that it is done. '
    + 'No markdown, file paths or ids.';
}

/**
 * The notice that tells the session what it said, and to which message (`id`: its row's). `instead`: the message
 * whose words, noted before these, were never said: these answer it too, and a chat shows these alone.
 */
export function saidAloudNote(words: string, asked: string, id?: string, instead?: string): string {
  const quoted = asked.length > QUOTED ? `${asked.slice(0, QUOTED)}...` : asked;
  const note = `your own words, read aloud to the user while your step ran, as your answer to their voice message ${JSON.stringify(quoted)}${instead ? ' and to the one before it, for the words noted right before these were never read aloud' : ''}: `
    + 'do not say this again, not even as your first words; go on from it, and say so if it turns out wrong';
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: SAID_ALOUD_OUTCOME, note, answers: id, instead }, body: words });
}

/** One line of plain words, or null when the answer is nothing to say. Lines meant for Walnut go first: on one line with the words no client can tell them. */
function speakable(answer: string): string | null {
  const words = stripTurnMarker(answer).replace(/\s+/g, ' ').trim();
  return words && words.length <= WORDS_MAX ? words : null;
}

/**
 * One message of a person's: its row, the uuid its client sent it under (the phone sends none), when it
 * was stored, whether it still waits to be read, and who hears that it no longer does.
 */
interface Sent { sessionId: string; rowId: string; uuid?: string; at: number; waits: boolean; over: Set<() => void> }
/** By row id. */
const sent = new Map<string, Sent>();
/** The message a client names by either id it knows: the row's (`messageId` of its send) or its line's uuid. */
const sentUnder = (id: string): Sent | undefined => sent.get(id) ?? [...sent.values()].find((s) => s.uuid === id);

/**
 * What still waits is kept here from the facts, never read from this server's queue: a session its host
 * runs has its rows in that host's queue, and this one is empty the moment they are handed over.
 */
function onFact(event: BusEvent): void {
  if (event.name === EventNames.SESSION_MESSAGE_QUEUED) {
    const d = eventData<'session:message-queued'>(event);
    // One held until the turn ends reaches the session long after its answer would: that one waits for nothing here.
    if ((!d.userUuid && d.sentBy !== 'person') || d.afterTurn || sent.has(d.messageId)) return;
    sent.set(d.messageId, { sessionId: d.sessionId, rowId: d.messageId, ...(d.userUuid ? { uuid: d.userUuid } : {}), at: d.enqueuedAt ? Date.parse(d.enqueuedAt) : Date.now(), waits: true, over: new Set() });
    if (sent.size > SENT_MAX) sent.delete(sent.keys().next().value!);
    return;
  }
  const d = event.data as { sessionId?: string; uuid?: string };
  // A parked row is one a Stop or a hold took back: nobody waits for its answer now.
  const parked = event.name === EventNames.SESSION_QUEUE_LEFT
    ? Object.entries(eventData<'session:queue-left'>(event).exits ?? {}).flatMap(([id, x]) => (x?.step === 'parked' ? [id] : []))
    : [];
  const rows = new Set([...goneIdsOf(event.name, event.data), ...parked]);
  for (const s of sent.values()) {
    if (!s.waits || s.sessionId !== d.sessionId) continue;
    if (!rows.has(s.rowId) && !(event.name === EventNames.SESSION_USER_LINE && d.uuid !== undefined && d.uuid === s.uuid)) continue;
    s.waits = false;
    for (const tell of s.over) tell();
    s.over.clear();
  }
}

/** Always on: a page asks beside a message that was stored before its question comes. */
export function startVoiceAsideWatch(): () => void {
  const name = 'voice-aside';
  bus.subscribe(name, onFact, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED, EventNames.SESSION_USER_LINE, EventNames.SESSION_QUEUE_LEFT, EventNames.SESSION_QUEUED_CANCELLED] });
  return () => { bus.unsubscribe(name); sent.clear(); };
}

/** Until `work` is done, the message no longer waits, the page is gone, or `ms` passed: its value, or null. */
async function whileWaited<T>(message: Sent, gone: AbortSignal, work: Promise<T> | null, ms?: number): Promise<T | null> {
  if (!message.waits || gone.aborted) { work?.catch(() => {}); return null; }
  let done = () => {};
  const over = new Promise<null>((resolve) => { done = () => resolve(null); });
  const timer = ms === undefined ? undefined : setTimeout(done, ms);
  message.over.add(done);
  gone.addEventListener('abort', done, { once: true });
  try {
    return await (work ? Promise.race([work, over]) : over);
  } finally {
    clearTimeout(timer);
    message.over.delete(done);
    gone.removeEventListener('abort', done);
    // An answer nobody waits for any more may still fail: nobody is there to hear that either.
    work?.catch(() => {});
  }
}

export interface AsideDeps {
  /** When the running turn began; null when no turn runs. */
  turnSince(sessionId: string): Promise<number | null>;
  /** `over`: nobody waits for the answer any more. */
  ask(sessionId: string, question: string, timeoutMs: number, over: AbortSignal): Promise<string>;
  /** The notice goes in; `wanted` is asked right before it is stored. False: it was not wanted any more. */
  tell(sessionId: string, note: string, wanted: () => boolean): Promise<boolean>;
}

async function askBeside(sessionId: string, question: string, timeoutMs: number, over: AbortSignal): Promise<string> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const session = sessionRunner.findByClaudeId(sessionId);
  if (!session) throw new Error('the session has no live process');
  if (over.aborted) throw new Error('nobody waits for this answer');
  const id = `aside-${randomUUID()}`;
  over.addEventListener('abort', () => session.cancelSideQuestion(id), { once: true });
  return session.askSideQuestion(question, timeoutMs, true, id);
}

/** What of the runner a running turn is read from. */
interface TurnRunner {
  findByClaudeId(sessionId: string): { turnStartedAt?: number } | undefined;
  isTurnRunning(sessionId: string): boolean;
  isInTurn(sessionId: string): boolean | null;
}

/**
 * When the turn that runs now began; null when none runs. `isTurnRunning` knows only the turns begun by a
 * message its server delivered. One the CLI began itself (background work came back), or one that already ran
 * when the server was replaced, only the CLI's own state shows (`isInTurn`): until 2026-12-29 no message was
 * answered beside those, 26 in a row in one long turn.
 */
export function turnBegan(runner: TurnRunner, sessionId: string): number | null {
  const live = runner.findByClaudeId(sessionId);
  if (!live || !(runner.isTurnRunning(sessionId) || runner.isInTurn(sessionId))) return null;
  // No start seen: it ran before this server looked, so before any message of now.
  return live.turnStartedAt ?? 0;
}

const liveDeps: AsideDeps = {
  async turnSince(sessionId) {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    // Only a process already there: this never starts or attaches one.
    return turnBegan(sessionRunner, sessionId);
  },
  ask: askBeside,
  async tell(sessionId, note, wanted) {
    const { sendMessageToSession, SendNoLongerWantedError } = await import('../session-message-queue.js');
    try {
      await sendMessageToSession(sessionId, note, { source: 'voice-aside', bare: true, stillWanted: wanted });
      return true;
    } catch (err) {
      if (err instanceof SendNoLongerWantedError) return false;
      throw err;
    }
  },
};

/**
 * The words made for this message were never said: the person spoke again before the page could begin them. The
 * next question must not take them for said, or what they answered is never answered. Answers with those words.
 */
export function neverSaid(sessionId: string, messageId: string): string | undefined {
  const row = sentUnder(messageId)?.rowId;
  const exchange = talks.get(sessionId)?.exchanges.find((x) => x.id === row);
  const words = exchange?.said;
  if (!exchange || !words) return undefined;
  delete exchange.said;
  exchange.unsaid = true;
  return words;
}

/** What was said in each session and is not read yet, the message asked last, and the question under way. */
const talks = new Map<string, { exchanges: Exchange[]; newest: string; asking: Promise<void> }>();

/** `words` to read aloud, or why there are none: the session answers the message itself, a newer one is asked for both, or nobody waits. */
export type AsideEnd = { words: string } | { why: 'off' | 'read' | 'newer' | 'gone' | 'nothing' };

/**
 * Answer a voice message the session has not read, beside its running step. `gone`: the page that asked
 * is not there any more, and then nothing waits for this answer, a later message of his neither. Throws
 * when the CLI gives no answer.
 */
export async function answerBeside(sessionId: string, message: { id: string; words: string }, gone: AbortSignal, deps: AsideDeps = liveDeps, readMs = READ_BY_ITSELF_MS): Promise<AsideEnd> {
  if (!await besideFlag.on()) return { why: 'off' };
  const until = Date.now() + ANSWER_MS;
  const line = sentUnder(message.id);
  if (!line || line.sessionId !== sessionId) return { why: 'read' };
  // The turn must have been running before the message came: one the message itself started reads it at once.
  const waits = async (): Promise<boolean> => {
    const since = await deps.turnSince(sessionId);
    return line.waits && since !== null && since < line.at;
  };
  if (!await waits()) return { why: 'read' };
  await whileWaited(line, gone, null, readMs);
  if (gone.aborted) return { why: 'gone' };
  if (!line.waits) return { why: 'read' };
  const talk = talks.get(sessionId) ?? { exchanges: [], newest: '', asking: Promise.resolve() };
  talks.delete(sessionId);
  talks.set(sessionId, talk);
  if (talks.size > TALKS_MAX) talks.delete(talks.keys().next().value!);
  // A client that lost the answer asks again: the same question, answered once.
  const before = talk.exchanges.find((x) => x.id === line.rowId);
  const mine: Exchange = before ?? { id: line.rowId, asked: message.words };
  if (!before) talk.exchanges.push(mine);
  talk.newest = mine.id;
  // One at a time: the next question holds what this one was and what was answered.
  await whileWaited(line, gone, talk.asking.catch(() => {}), until - Date.now());
  if (talk.newest !== mine.id) return { why: 'newer' };
  if (gone.aborted) return { why: 'gone' };
  if (!await waits()) return { why: 'read' };
  if (mine.said) return { words: mine.said };
  talk.exchanges = talk.exchanges.filter((x) => sent.get(x.id)?.waits);
  const t0 = Date.now();
  // The one before took all of the time: one more would come too late.
  if (until - t0 < SHORTEST_ASK_MS) return { why: 'nothing' };
  talk.asking = (async () => {
    // Read by the session, or the page is gone: the question is taken back, or it runs to its end for nobody.
    const over = new AbortController();
    const answer = await whileWaited(line, gone, deps.ask(sessionId, sideQuestionFor(mine.asked, talk.exchanges.filter((x) => x !== mine)), until - t0 - STORE_MS, over.signal));
    if (answer === null) over.abort();
    const said = answer === null ? null : speakable(answer);
    if (!said || gone.aborted || !await waits()) return;
    // The note first: what is said aloud is always known to the session.
    // (The last words noted, if they were never said: the question asked for an answer to that message as well.)
    const last = talk.exchanges.filter((x) => x !== mine && (x.said || x.unsaid)).at(-1);
    if (!await deps.tell(sessionId, saidAloudNote(said, mine.asked, mine.id, last?.unsaid ? last.id : undefined), () => line.waits && !gone.aborted && Date.now() < until)) return;
    if (!gone.aborted) { mine.said = said; delete mine.unsaid; return; }
    mine.unsaid = true;
    // The page went while the note was stored: the session must know nobody heard it. Not when they said
    // more meanwhile: that message is on its way, and the cut would ride the one after it.
    if (![...sent.values()].some((s) => s.sessionId === sessionId && s.at > line.at)) noteVoiceCut(sessionId, '', Date.now(), undefined, said);
  })();
  await talk.asking;
  const why = mine.said ? null : gone.aborted ? 'gone' : await waits() ? 'nothing' : 'read';
  log.session.info(why ? 'voice aside dropped' : 'voice aside said', { sessionId, messageId: mine.id, ms: Date.now() - t0, ...(why ? { why } : { chars: mine.said!.length }) });
  return why ? { why } : { words: mine.said! };
}

type CarriedEnd = AsideEnd | { why: 'gone'; unheard?: string };
/** The calls a companion carries here for a page on it, by session and message: what ends one when that page is gone, and its end. */
const carried = new Map<string, { gone: AbortController; end: Promise<CarriedEnd> }>();

/**
 * A message the companion queued on this host itself: such a row is stored with no event (session-channel/host-routes.ts
 * `send`), so the watch above never saw it. This host's own queue says whether it still waits.
 */
async function learnFromQueue(sessionId: string, rowId: string): Promise<void> {
  if (sentUnder(rowId)) return;
  const line: Sent = { sessionId, rowId, at: Date.now(), waits: true, over: new Set() };
  // Known before the queue is read: a row that leaves meanwhile is heard of.
  sent.set(rowId, line);
  const { getQueue } = await import('../session-message-queue.js');
  const row = (await getQueue(sessionId)).find((m) => m.id === rowId);
  if (row && row.status !== 'parked') line.at = Date.parse(row.enqueuedAt) || line.at;
  else line.waits = false;
  if (sent.size > SENT_MAX) sent.delete(sent.keys().next().value!);
}

/**
 * The aside of a page on the companion, answered by the host that runs the session (session-channel/companion-host-ops.ts
 * asideViaHost). `over`: that page is gone, or the answer was lost on its way to it, which only a second call can say.
 * The words nobody will hear go back as `unheard`, to both calls: the first one's answer may be lost too, and the
 * companion words the session's next message, so it is the one to tell it.
 */
export async function asideForCompanion(sessionId: string, asked: { id?: unknown; words?: unknown; unsaid?: unknown; over?: unknown }, deps: AsideDeps = liveDeps): Promise<CarriedEnd> {
  if (typeof asked.id !== 'string' || typeof asked.words !== 'string') return { why: 'nothing' };
  const key = `${sessionId}\u0000${asked.id}`;
  if (asked.over === true) {
    const under = carried.get(key);
    if (under) {
      under.gone.abort();
      return under.end.catch(() => ({ why: 'gone' as const }));
    }
    const unheard = neverSaid(sessionId, asked.id);
    return { why: 'gone', ...(unheard ? { unheard } : {}) };
  }
  if (typeof asked.unsaid === 'string') neverSaid(sessionId, asked.unsaid);
  const gone = new AbortController();
  const mine = { gone, end: carriedAside(sessionId, { id: asked.id, words: asked.words }, gone.signal, deps) };
  carried.set(key, mine);
  try {
    return await mine.end;
  } finally {
    if (carried.get(key) === mine) carried.delete(key);
  }
}

async function carriedAside(sessionId: string, message: { id: string; words: string }, gone: AbortSignal, deps: AsideDeps): Promise<CarriedEnd> {
  if (!await besideFlag.on()) return { why: 'off' };
  await learnFromQueue(sessionId, message.id);
  const end = await answerBeside(sessionId, message, gone, deps);
  if (!gone.aborted) return end;
  if ('words' in end) {
    neverSaid(sessionId, message.id);
    return { why: 'gone', unheard: end.words };
  }
  const cut = pendingVoiceCut(sessionId);
  if (!cut?.unheard || cut.heard) return { why: 'gone' };
  settleVoiceCut(sessionId, cut.id);
  return { why: 'gone', unheard: cut.unheard };
}
