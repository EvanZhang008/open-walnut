/** What the session is told at once, as a note of its own, of the lines of its last reply (reply-card-told.ts says when), and how many in a row. */
import { log } from '../../logging/index.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';

/**
 * The note for decisions that were not written (`texts`), for those he has another message to read with (`leftUnread`), and for
 * those asked over his unanswered words (`over`), and for words of the turn that are on no card he waits on (`bare`): Walnut's notification, each one's own words once. Pure.
 */
export function decisionNote(texts: readonly string[], leftUnread: readonly string[] = [], over: readonly string[] = [], bare: readonly string[] = []): string {
  const one = texts.length === 1;
  const parts = [
    ...(texts.length ? [[
      `${one ? 'A decision line' : `${texts.length} decision lines`} of your last reply ${one ? 'was' : 'were'} not written, so he does not see ${one ? 'the decision' : 'these decisions'} and cannot answer until a line for ${one ? 'it' : 'each'} is written:`,
      ...texts.map((t) => `- ${t}`),
    ]] : []),
    ...([over, bare].flatMap((x) => (x.length ? [x.map((t) => `- ${t}`)] : []))),
    ...(leftUnread.length ? [texts.length || over.length ? ['Written, with messages he has to read beside it:', ...leftUnread.map((t) => `- ${t}`)] : [...leftUnread]] : []),
  ];
  const note = texts.length ? `${one ? 'a decision line' : 'decision lines'} of your last reply not written` : over.length ? 'you asked him again before answering him' : bare.length ? 'his answer is not on the card' : 'messages he has to read beside your decision';
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: threads', outcome: 'card-line-late', note }, body: parts.map((x) => x.join('\n')).join('\n\n') });
}

/** A decision that was not written, or (`up`: those messages) was, over words of his with no answer: its thread, the words told for it, its riding item, and the thread's row that may say it instead. */
export interface DecisionItem { thread: string; text: string; ride: string; row?: string; /** It asks a step (asksStep). */ asks?: true; /** It was written: he has a message to read beside it. */ leftUnread?: true; up?: readonly string[]; /** Its card has none of the words the turn said. */ bare?: true; /** The mark of its whole text (reply-card-again.ts), kept once told. */ mark?: string }

/** The riding line of a refusal. */
export const rideText = (text: string, via?: 'status answer'): string => `- On the ${via === 'status answer' ? 'thread lines of your last status answer' : 'card lines of your last reply'}: ${text}`;

/**
 * Per session and thread (or message of his), the notes sent in a row for its refused decisions. A note starts a turn, whose own
 * line may be refused again: NOTES_IN_A_ROW, each within NOTE_ROW_MS of the one before, then it is told as
 * any refusal, so a session that repeats a bad line never runs on by itself. What he sends the session ends the row: the
 * turn after it is his, no note's.
 */
const notesSent = new Map<string, { n: number; at: number }>();
export const NOTES_IN_A_ROW = 3;
export const NOTE_ROW_MS = 10 * 60_000;
/** The notes one message of his that waits starts, asked over again and again: then it is told as any refusal. */
export const NOTES_PER_MESSAGE = 2;
const NOTES_KEPT = 500;

/**
 * Send the session one note now for these decisions (reply-card-told.ts, its header), in place of their riding items, so
 * each is said once. Answers the ones no note was sent for: they ride. Never throws.
 */
export async function tellNow(taskId: string, sessionId: string, items: readonly DecisionItem[], now: number): Promise<DecisionItem[]> {
  const keys = (i: DecisionItem) => (i.up ?? [i.thread]).map((id) => `${sessionId}:${id}`);
  const { noteLineTold, rideLine, unrideLine } = await import('../sessions/status-riding.js');
  let told: DecisionItem[] = [];
  try {
    const [{ getTask }, { getSessionsForTask }, { pickDeliverySession }, { personStopped, sendThreadNote }] = await Promise.all([
      import('../task-manager.js'), import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js'),
    ]);
    if ((await getTask(taskId).catch(() => null))?.phase === 'COMPLETE') return [...items];
    const target = pickDeliverySession(await getSessionsForTask(taskId));
    if (!target || target.claudeSessionId !== sessionId || personStopped(target)) return [...items];
    const hisLast = Date.parse(target.humanInputAt ?? '') || 0;
    const row = (i: DecisionItem, key: string) => { const at = notesSent.get(key); return at && (i.up || (now - at.at <= NOTE_ROW_MS && at.at >= hisLast)) ? at.n : 0; };
    const due = items.filter((i) => keys(i).some((k) => row(i, k) < (i.up ? NOTES_PER_MESSAGE : NOTES_IN_A_ROW)));
    // The note says them, so their riding items come off; one that rides no more, a message told meanwhile.
    told = due.filter((i) => unrideLine(sessionId, i.ride));
    if (told.length) {
      // `afterTurn`: a turn that runs is never interrupted; an idle session starts one now.
      await sendThreadNote(sessionId, decisionNote(told.filter((i) => !i.up && !i.leftUnread).map((i) => i.text), told.filter((i) => i.leftUnread).map((i) => i.text), told.filter((i) => i.up && !i.bare).map((i) => i.text), told.filter((i) => i.bare).map((i) => i.text)), taskId, { afterTurn: true });
      for (const i of told) noteLineTold(sessionId, i.ride, i.mark, now);
      for (const i of told) for (const k of keys(i)) { const n = row(i, k) + 1; notesSent.delete(k); notesSent.set(k, { n, at: now }); }
      while (notesSent.size > NOTES_KEPT) notesSent.delete(notesSent.keys().next().value!);
      log.task.info('reply card lines: the session is told of its decision line now', { taskId, sessionId, threads: told.map((i) => i.thread) });
    }
    return items.filter((i) => !due.includes(i));
  } catch (err) {
    for (const i of told) rideLine(sessionId, i.ride, rideText(i.text), now, undefined, i.mark, undefined, !!i.asks);
    log.task.warn('reply card lines: the note of a refused decision line was not sent, it rides', { taskId, sessionId, error: err instanceof Error ? err.message : String(err) });
    return [...items];
  }
}

/** Tests only. */
export function forgetNotesSent(): void { notesSent.clear(); }
