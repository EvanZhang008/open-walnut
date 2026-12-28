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
 * A side question does not see what still waits to be read. What the person said since the step began,
 * and what was answered, goes into the next question, or the second answer would not know the first.
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { eventData } from '../event-types.js';
import { experimentCache } from '../experimental-cache.js';
import { log } from '../../logging/index.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { goneIdsOf } from '../session-channel/held-gone.js';
import { noteVoiceCut } from './voice-cut.js';
import { SAID_ALOUD_OUTCOME } from '../../lib/history-session-envelope.js';

const besideFlag = experimentCache('voice_answer_beside');

/** How long the CLI has to read the message by itself (it is between two calls) before the side question goes. */
export const READ_BY_ITSELF_MS = 700;
/** A side answer later than this helps nobody: the step it filled in for is most likely over. */
const ASK_MS = 20_000;
/** What is read aloud is one or two sentences; anything past this is not an answer to say. */
const WORDS_MAX = 600;
/** How much of the message the notice quotes: enough to know which one it was. */
const QUOTED = 120;
/** The sends remembered, all sessions together: only the ones of a running step are ever asked about. */
const SENT_MAX = 500;
/** The sessions whose running step's messages are remembered. */
const TALKS_MAX = 50;

/** One voice message of the running step, and what was said to it beside the step. */
export interface Exchange { uuid: string; asked: string; said?: string }

export function sideQuestionFor(asked: string, before: readonly Exchange[] = []): string {
  const earlier = before.map((x) => `They said: ${JSON.stringify(x.asked)} ${x.said ? `You answered aloud: ${JSON.stringify(x.said)}` : 'You have not answered that yet: answer it too.'}`);
  return (earlier.length
    ? `The user is talking to you by voice while your current step runs. Your conversation does not show this yet:\n${earlier.join('\n')}\nNow they said: ${JSON.stringify(asked)}\n`
    : `The user is talking to you by voice and just said, while your current step is still running: ${JSON.stringify(asked)}\n`)
    + 'Answer them now, aloud: one or two short plain sentences in their language, from what you already know, your running work included. '
    + 'You have no tools in this answer: if it needs work, say what you will do once this step ends, never that it is done. '
    + 'No markdown, file paths or ids.';
}

/** The notice that tells the session what it said, and to which message. */
export function saidAloudNote(words: string, asked: string): string {
  const quoted = asked.length > QUOTED ? `${asked.slice(0, QUOTED)}...` : asked;
  const note = `your own words, read aloud to the user while your step ran, as your answer to their voice message ${JSON.stringify(quoted)}: `
    + 'do not say this again, not even as your first words; go on from it, and say so if it turns out wrong';
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: SAID_ALOUD_OUTCOME, note }, body: words });
}

/** One line of plain words, or null when the answer is nothing to say. */
function speakable(answer: string): string | null {
  const words = answer.replace(/\s+/g, ' ').trim();
  return words && words.length <= WORDS_MAX ? words : null;
}

/**
 * One message sent under a uuid its client chose: its row, when it was stored, whether it still waits
 * to be read, and who hears that it no longer does.
 */
interface Sent { sessionId: string; rowId: string; at: number; waits: boolean; over: Set<() => void> }
const sent = new Map<string, Sent>();

/**
 * What still waits is kept here from the facts, never read from this server's queue: a session its host
 * runs has its rows in that host's queue, and this one is empty the moment they are handed over.
 */
function onFact(event: BusEvent): void {
  if (event.name === EventNames.SESSION_MESSAGE_QUEUED) {
    const d = eventData<'session:message-queued'>(event);
    if (!d.userUuid || sent.has(d.userUuid)) return;
    sent.set(d.userUuid, { sessionId: d.sessionId, rowId: d.messageId, at: d.enqueuedAt ? Date.parse(d.enqueuedAt) : Date.now(), waits: true, over: new Set() });
    if (sent.size > SENT_MAX) sent.delete(sent.keys().next().value!);
    return;
  }
  const d = event.data as { sessionId?: string; uuid?: string };
  // A parked row is one a Stop or a hold took back: nobody waits for its answer now.
  const parked = event.name === EventNames.SESSION_QUEUE_LEFT
    ? Object.entries(eventData<'session:queue-left'>(event).exits ?? {}).flatMap(([id, x]) => (x?.step === 'parked' ? [id] : []))
    : [];
  const rows = new Set([...goneIdsOf(event.name, event.data), ...parked]);
  for (const [uuid, s] of sent) {
    if (!s.waits || s.sessionId !== d.sessionId) continue;
    if (!rows.has(s.rowId) && !(event.name === EventNames.SESSION_USER_LINE && d.uuid === uuid)) continue;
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
  ask(sessionId: string, question: string, timeoutMs: number): Promise<string>;
  /** The notice goes in; `wanted` is asked right before it is stored. False: it was not wanted any more. */
  tell(sessionId: string, note: string, wanted: () => boolean): Promise<boolean>;
}

async function askBeside(sessionId: string, question: string, timeoutMs: number): Promise<string> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const session = sessionRunner.findByClaudeId(sessionId);
  if (!session) throw new Error('the session has no live process');
  return session.askSideQuestion(question, timeoutMs, true);
}

const liveDeps: AsideDeps = {
  async turnSince(sessionId) {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    // Only a process already there: this never starts or attaches one.
    if (!sessionRunner.isTurnRunning(sessionId)) return null;
    return sessionRunner.findByClaudeId(sessionId)?.turnStartedAt ?? null;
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

/** What was said in each session and is not read yet, the message asked last, and the question under way. */
const talks = new Map<string, { exchanges: Exchange[]; newest: string; asking: Promise<void> }>();

/** `words` to read aloud, or why there are none: the session answers the message itself, a newer one is asked for both, or nobody waits. */
export type AsideEnd = { words: string } | { why: 'off' | 'read' | 'newer' | 'gone' | 'nothing' };

/**
 * Answer a voice message the session has not read, beside its running step. `gone`: the page that asked
 * is not there any more, and then nothing waits for this answer, a later message of his neither. Throws
 * when the CLI gives no answer.
 */
export async function answerBeside(sessionId: string, message: { uuid: string; words: string }, gone: AbortSignal, deps: AsideDeps = liveDeps, readMs = READ_BY_ITSELF_MS): Promise<AsideEnd> {
  if (!await besideFlag.on()) return { why: 'off' };
  const line = sent.get(message.uuid);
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
  const mine: Exchange = { uuid: message.uuid, asked: message.words };
  talk.exchanges.push(mine);
  talk.newest = mine.uuid;
  // One at a time: the next question holds what this one was and what was answered.
  await talk.asking.catch(() => {});
  if (talk.newest !== mine.uuid) return { why: 'newer' };
  if (gone.aborted) return { why: 'gone' };
  if (!await waits()) return { why: 'read' };
  talk.exchanges = talk.exchanges.filter((x) => sent.get(x.uuid)?.waits);
  const t0 = Date.now();
  talk.asking = (async () => {
    const answer = await whileWaited(line, gone, deps.ask(sessionId, sideQuestionFor(mine.asked, talk.exchanges.filter((x) => x !== mine)), ASK_MS));
    const said = answer === null ? null : speakable(answer);
    if (!said || gone.aborted || !await waits()) return;
    // The note first: what is said aloud is always known to the session.
    if (!await deps.tell(sessionId, saidAloudNote(said, mine.asked), () => line.waits && !gone.aborted)) return;
    if (!gone.aborted) { mine.said = said; return; }
    // The page went while the note was stored: the session must know nobody heard it. Not when they said
    // more meanwhile: that message is on its way, and the cut would ride the one after it.
    if (![...sent.values()].some((s) => s.sessionId === sessionId && s.at > line.at)) noteVoiceCut(sessionId, '');
  })();
  await talk.asking;
  const why = mine.said ? null : gone.aborted ? 'gone' : await waits() ? 'nothing' : 'read';
  log.session.info(why ? 'voice aside dropped' : 'voice aside said', { sessionId, userUuid: mine.uuid, ms: Date.now() - t0, ...(why ? { why } : { chars: mine.said!.length }) });
  return why ? { why } : { words: mine.said! };
}
