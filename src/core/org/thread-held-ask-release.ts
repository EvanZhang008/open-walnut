/**
 * The other half of threads_answer_before_ask (thread-held-ask.ts): a decision set aside for his
 * question goes back on the card only when he asks for the choices (wantsChoices), once that message has
 * its answer (the turn's reply or a card line's part, so the line ending that turn never takes it off
 * again), and never by itself: until then the card says it is not decided. Run on every threads write
 * (threads-store.ts mutateThreads), before the joins and folds read the file. Pure but for a log line.
 *
 * It ends, with a log line, when the thread closed, merged or moved, when it is in needs again (asked
 * since), and when he decided it in his own words (decidedSince). A write that fails keeps it, logged
 * once: the next write tries again. With the switch off (read from a real config), every one is put back
 * at once, as the card stood without it; before the switch was read, none is.
 * Guard: tests/core/org/thread-held-ask.test.ts.
 */
import { answerBeforeAskKnown, answerBeforeAskNow } from './answer-before-ask-switch.js';
import { decidedSince, owedSinceAsk, unfiledSinceAsk, wantsChoices, type HeldAsk } from './thread-held-ask.js';
import { SINCE_MIN } from './thread-return.js';
import { setAnswers } from './thread-answer-write.js';
import { updateThread, type OrgThread, type ThreadsFile } from './threads-model.js';
import { log } from '../../logging/index.js';

const put = (file: ThreadsFile, next: OrgThread): ThreadsFile => ({ ...file, threads: file.threads.map((t) => (t.id === next.id ? next : t)) });

/** How long an answered summary waits for its reply to be filed under his message (the chat read runs 1.5 s after a turn). */
export const SUMMARY_SETTLE_MS = 60_000;

/** Every decision set aside that he wants to make now, put back; the ones that ended, gone; the rest kept. */
export function releaseHeldAsks(file: ThreadsFile, at: string): ThreadsFile {
  const ids = file.threads.filter((t) => t.askAfterAnswer).map((t) => t.id);
  if (!ids.length) return file;
  const on = answerBeforeAskNow();
  if (!on && !answerBeforeAskKnown()) return file;
  let out = file;
  // Each read from the file as the releases before it left it.
  for (const id of ids) { const t = out.threads.find((x) => x.id === id); if (t?.askAfterAnswer) out = releaseOne(out, t, at, on); }
  return out;
}

/** The card's own decision back as his question took it off, waiting on him from now. */
function putBack(t: OrgThread, held: HeldAsk, at: string): OrgThread {
  const { ask, reply, latest, options } = held.patch as Pick<OrgThread, 'ask' | 'reply' | 'latest' | 'options'>;
  // A decision with no summary of its own is its opening words: no answer's words stay in their place.
  const { lineState: _l, snoozed: _s, reply: _r, ...rest } = t;
  log.task.info('held decision written', { threadId: t.id, by: held.by, heldAt: held.at, for: held.for });
  return { ...rest, state: 'needs', needsAt: at, updatedAt: at, by: held.by, ...(ask ? { ask } : {}), ...(reply ? { reply, replyAt: at } : {}), ...(latest ? { latest, latest_at: at } : {}), ...(options?.length ? { options } : {}) };
}

function releaseOne(file: ThreadsFile, t: OrgThread, at: string, on: boolean): ThreadsFile {
  const held = t.askAfterAnswer!;
  const { askAfterAnswer: _h, ...bare } = t;
  const gone = t.closed ? 'closed' : t.mergedInto ? 'merged' : t.movedTo ? 'moved' : t.state === 'needs' ? 'asked since' : on && decidedSince(t) ? 'decided in his words' : null;
  if (gone) {
    log.task.info('held decision dropped', { threadId: t.id, by: held.by, heldAt: held.at, why: gone });
    return put(file, bare as OrgThread);
  }
  let base = put(file, bare as OrgThread);
  if (on) {
    if (!wantsChoices(t)) return file;
    const open = unfiledSinceAsk(t);
    // The decision's summary takes the place of an answer that is only the card's summary, so the
    // reply being filed under his message comes first (the same turn's part, or its chat read a
    // moment later). None came: that summary was the whole answer, and it is filed there itself.
    if (open.length && (owedSinceAsk(t).length || Date.parse(at) - Date.parse(t.replyAt ?? at) < SUMMARY_SETTLE_MS)) return file;
    if (open.length) {
      base = setAnswers(base, new Map(open.map((m) => [m.id, { text: t.reply!, at: t.replyAt! }])), { replace: true, filedAt: at }).file;
    }
  }
  if (held.own) return put(base, putBack(base.threads.find((x) => x.id === t.id)!, held, at));
  try {
    const r = updateThread(base, t.id, held.patch, held.by, at, held.source, { asSent: true, ...(on || (held.patch.since_you_wrote ?? '').trim().length < SINCE_MIN ? { answered: true } : {}), ...(held.line ? { line: true } : {}), ...(held.author ? { author: true } : {}) });
    log.task.info('held decision written', { threadId: t.id, by: held.by, heldAt: held.at, for: held.for });
    return r.file;
  } catch (err) {
    if (!held.failedAt) log.task.warn('held decision not written: kept, tried again on the next write', { threadId: t.id, by: held.by, heldAt: held.at, error: err instanceof Error ? err.message : String(err) });
    return held.failedAt ? file : put(file, { ...t, askAfterAnswer: { ...held, failedAt: at } });
  }
}
