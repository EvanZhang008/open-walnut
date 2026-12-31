/**
 * The summary a conversation too long to go along whole starts its new session from. The session that
 * held the conversation writes it: it has all of it in its context, where any other writer reads a cut
 * text. It is asked beside the conversation (a side question: no tools, nothing added to its transcript,
 * its own model and prompt cache), so a move that does not happen after all leaves it as it was. One
 * whose CLI has exited is resumed for it without a message. It then reads its own draft once against the
 * conversation: a first draft leaves things out and overstates others.
 *
 * When it cannot (its host is away, its engine has no side question or is out of usage, no answer in time, or it never
 * read what an earlier move brought it) Walnut's own model writes it, reading the conversation from its
 * start in parts (transfer/brief.ts). When neither could, there is no summary (null) and the caller says
 * so: never the newest part in its place. All of it ends within SUMMARY_MS, or when `signal` says so.
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import { isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import type { SessionHistoryMessage } from '../session-history.js';
import type { SessionRecord, Task } from '../types.js';

export interface HandoffSummary { text: string; by: 'session' | 'walnut' }

/** The draft, and the check of it: a 400K conversation took about 1.5 minutes for each. */
const DRAFT_MS = 5 * 60_000;
const CHECK_MS = 4 * 60_000;
/** All of it, whoever writes: the task's messages wait meanwhile. */
const SUMMARY_MS = 10 * 60_000;
/** A shorter answer is no summary (a refusal, a line of the CLI's own). */
const SHORTEST = 200;

/** `chosen`: someone asked for a start from a summary; else the conversation is too long to go along. */
export function draftQuestion(where: string, chosen = false): string {
  return [
    `This task moves ${where}, and ${chosen ? 'its new session starts from a summary instead of this conversation' : 'this conversation is too long to go with it'}. A new session takes the work over there. It sees what you write now, your newest messages, and a file with the transcript; it has none of the rest of your context.`,
    'Write that handoff now, as your whole answer, in markdown. Use no tools and do nothing else. Cover, each concretely and in full:',
    '## Goal: what the user wants, in their own words where they matter',
    '## Where it stands: what is done, what is under way, what was checked and how',
    '## Decisions: each choice and why, and what the user approved, refused or limited (quote standing rules and limits word for word)',
    '## Files, commands and places: what was changed or matters, branches and commits, how to build, test and run it',
    '## Open: questions, requests to answer (with their ids), things waited for, risks',
    '## Next steps, in order',
    'Say what you did not check as not checked. Leave out secrets: say where one is kept instead.',
  ].join('\n');
}

export function checkQuestion(draft: string): string {
  return [
    'You wrote the handoff below for the session that takes this work over. Read it once against this whole conversation: add what it leaves out and the new session needs (a limit, a decision, a promise, an open request, a path, an id), and correct what is wrong or said too strongly.',
    'Answer with the complete corrected handoff and nothing else, no note on what you changed. Use no tools.',
    '', draft,
  ].join('\n');
}

export interface SummaryDeps {
  /** One question to the old session, beside its conversation; resumes a CLI that has exited. `signal`: nobody waits for the answer any more. */
  ask: (old: SessionRecord, question: string, timeoutMs: number, signal?: AbortSignal) => Promise<string>;
  /** Walnut's own model over the conversation, from its start; null when it could not. */
  own: (conversation: string, task: Pick<Task, 'id' | 'title'>, old: SessionRecord) => Promise<string | null>;
}

/** A host's answer to a call for a session it holds no live object of (session-channel/host-routes.ts). */
const HOLDS_NO_LIVE_SESSION = /\bno_live_session\b/;

export async function askOld(old: SessionRecord, question: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const sid = old.claudeSessionId;
  if (isAcpEngine(old.engine)) return sessionRunner.requestTurnCompleteSelfReport(sid, question, timeoutMs);
  const until = Date.now() + timeoutMs;
  // Its owner says whether a CLI runs: the runner keeps the object of one that has exited, and answers for it.
  // Only one known to be gone is started; one that runs, or an owner that does not answer, is asked as it is.
  const { ownerView } = await import('./replaced-session.js');
  if ((await ownerView(old))?.alive === false) {
    log.session.info('handoff summary: the session\'s CLI has exited; resumed without a message to write it', { sessionId: sid });
    await sessionRunner.reinitialize(sid);
  }
  const ask = async (): Promise<string> => {
    const live = await sessionRunner.getOrAttachLiveSession(sid);
    if (!live) throw new Error('the session could not be reached to be asked');
    if (signal?.aborted) throw new Error('nobody waits for this answer');
    const id = `handoff-${randomUUID()}`;
    signal?.addEventListener('abort', () => live.cancelSideQuestion(id), { once: true });
    // Its own words only, and the conversation as it is: never a copy compacted first.
    return live.askSideQuestion(question, Math.max(1_000, until - Date.now()), true, id);
  };
  try {
    return await ask();
  } catch (err) {
    // A host whose Walnut server restarted after the CLI exited sends no live state of it, so its owner had no answer above:
    // that it holds no live session, and its own row saying the CLI ended, together say the CLI is gone.
    const { hostJudgedView } = await import('../../providers/host-judged-view.js');
    if (signal?.aborted || !HOLDS_NO_LIVE_SESSION.test(err instanceof Error ? err.message : String(err)) || (await hostJudgedView(sid))?.alive !== false) throw err;
    log.session.info('handoff summary: the session\'s host runs no CLI of it; resumed without a message to write it', { sessionId: sid });
    await sessionRunner.reinitialize(sid);
    return ask();
  }
}

const defaults: SummaryDeps = {
  ask: askOld,
  own: async (conversation, task, old) => {
    const { writeWholeBrief } = await import('../transfer/brief.js');
    return writeWholeBrief(conversation, { title: task.title, taskId: task.id, sessionId: old.claudeSessionId });
  },
};
let deps = defaults;
export function __setSummaryDepsForTesting(d: Partial<SummaryDeps> | null): void { deps = d ? { ...defaults, ...d } : defaults; }

/** `work`, or null when `ms` pass or `signal` aborts first; what it still does then is nobody's. */
async function within<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  const ended = new Promise<null>((resolve) => {
    stop = () => resolve(null);
    timer = setTimeout(stop, Math.max(0, ms));
    timer.unref?.();
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  });
  work.catch(() => { /* read by the race, or nobody's */ });
  try { return await Promise.race([work, ended]); }
  finally { clearTimeout(timer); if (stop) signal?.removeEventListener('abort', stop); }
}

export interface SummaryAsk {
  task: Pick<Task, 'id' | 'title'>;
  old: SessionRecord;
  /** What the session holds, read only when Walnut has to write it. */
  messages: () => Promise<readonly SessionHistoryMessage[]>;
  /** A context an earlier move left that the session never read (SessionRecord.switchContext): it cannot tell of it, Walnut writes. */
  unread?: string;
  /** "from this Mac to cloud", or what else happens to the task. */
  where: string;
  /** The old session's host does not answer: nothing can be asked of it. */
  away?: boolean;
  /** Someone asked for a start from a summary (state.brief). */
  chosen?: boolean;
  /** Only the session itself will do: Walnut could not read all of the conversation. */
  sessionOnly?: boolean;
  /** Ends the wait: nobody wants the summary any more. */
  signal?: AbortSignal;
}

/** Out of its engine's usage until a reset known to be still to come: its CLI could only answer with the limit, after its own retries. */
export function outOfUsage(old: Pick<SessionRecord, 'usageLimit'>, now = Date.now()): boolean {
  const limit = old.usageLimit;
  const until = limit?.resetsAt ?? limit?.dueAt;
  return !!limit && limit.state !== 'resumed' && !!until && Date.parse(until) > now;
}

export async function writeHandoffSummary(o: SummaryAsk): Promise<HandoffSummary | null> {
  const sessionId = o.old.claudeSessionId;
  const t0 = Date.now();
  const left = () => t0 + SUMMARY_MS - Date.now();
  if (!o.away && !o.unread && !outOfUsage(o.old)) {
    // Over (late, or called off): the question is taken back too, so no draft is written for nobody.
    const over = new AbortController();
    const bySession = await within(askSession(o, over.signal), left(), o.signal);
    over.abort();
    if (bySession) return { text: bySession, by: 'session' };
  }
  if (o.sessionOnly || o.signal?.aborted || left() <= 0) return null;
  // Everything the session holds, what an earlier move carried in included.
  const { renderCarriedContext } = await import('./engine-switch-context.js');
  const engine = resolveEngine(o.old.engine);
  const own = o.messages().then(async (messages) => {
    // Nothing to sum up (a lost host Walnut holds no copy from): a model asked anyway writes a summary of nothing.
    if (!messages.length && !o.unread) return null;
    const whole = await renderCarriedContext(messages, { fromEngine: engine, toEngine: engine, compacted: false, ...(o.unread ? { unread: o.unread } : {}) }, Infinity);
    return deps.own(whole.text, o.task, o.old);
  });
  const text = await within(own, left(), o.signal).then((s) => s?.trim(), () => undefined);
  log.session.info('handoff summary: by Walnut', { sessionId, written: !!text, chars: text?.length ?? 0, ms: Date.now() - t0 });
  return text ? { text, by: 'walnut' } : null;
}

/** The session's own draft, checked by it once; null when it did not write one. */
async function askSession(o: SummaryAsk, signal: AbortSignal): Promise<string | null> {
  const sessionId = o.old.claudeSessionId;
  const t0 = Date.now();
  try {
    const draft = (await deps.ask(o.old, draftQuestion(o.where, o.chosen), DRAFT_MS, signal)).trim();
    if (draft.length < SHORTEST) throw new Error(`it answered ${draft.length} characters`);
    if (signal.aborted) return null;
    const checked = await deps.ask(o.old, checkQuestion(draft), CHECK_MS, signal).then((s) => s.trim(), (err: unknown) => {
      log.session.warn('handoff summary: the draft was not checked; it goes as written', { sessionId, error: err instanceof Error ? err.message : String(err) });
      return '';
    });
    // A check that answers with far less than the draft is no corrected handoff.
    const text = checked.length >= draft.length / 2 ? checked : draft;
    log.session.info('handoff summary: written by the session', { sessionId, chars: text.length, checked: text === checked, ms: Date.now() - t0 });
    return text;
  } catch (err) {
    log.session.warn('handoff summary: the session did not write it', { sessionId, error: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 });
    return null;
  }
}
