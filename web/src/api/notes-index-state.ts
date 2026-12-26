/**
 * What a page says and does when a read of the notes index has no answer. The server never gives an
 * empty list for an index it is still building, or could not build: it answers 503 with a code
 * (src/core/notes-index-errors.ts), at once. Every place that would say "no notes match" says the
 * matching sentence below instead, and asks again by itself until it has an answer.
 */
import { errorBodyCode } from './coming-back-codes';
import { wsClient } from './ws';

/** The notes are still being indexed; they could not be indexed; or the request had no answer at all. */
export type NotesNoAnswer = 'indexing' | 'index_failed' | 'failed';

export const NOTES_NO_ANSWER_TEXT: Record<NotesNoAnswer, string> = {
  indexing: 'Indexing notes…',
  index_failed: 'Notes could not be indexed',
  failed: 'Notes search did not answer',
};

/** How long after an "indexing" answer the same place asks again, at the soonest. */
export const INDEXING_ASK_AGAIN_MS = 2_000;
/**
 * The same after any other failure, when nothing says sooner that it is over (untilNextAsk). A server
 * whose build failed tries it again when it is asked, and each try reads every note: not too often.
 */
export const FAILED_ASK_AGAIN_MS = 30_000;

/** Why a notes read that threw has no answer. */
export function notesNoAnswerOf(err: unknown): NotesNoAnswer {
  const e = err as { name?: string; status?: unknown; body?: unknown } | null;
  const code = e?.name === 'ApiError' && e.status === 503 ? errorBodyCode(e.body) : undefined;
  return code === 'notes_index_building' ? 'indexing' : code === 'notes_index_failed' ? 'index_failed' : 'failed';
}

/**
 * Until it is time to ask again: the pause, or word that the index is whole or that the server is back,
 * and then until the page is on screen. Ends at once on abort.
 */
export async function untilNextAsk(signal: AbortSignal, why: NotesNoAnswer = 'indexing'): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    let due = false;
    const seen = () => { if (due && document.visibilityState !== 'hidden') done(); };
    const over = () => { due = true; seen(); };
    const connection = (state: string) => { if (state === 'connected') over(); };
    const timer = setTimeout(over, why === 'indexing' ? INDEXING_ASK_AGAIN_MS : FAILED_ASK_AGAIN_MS);
    const done = () => {
      clearTimeout(timer);
      wsClient.offEvent('notes:index-ready', over);
      wsClient.offConnectionChange(connection);
      document.removeEventListener('visibilitychange', seen);
      signal.removeEventListener('abort', done);
      resolve();
    };
    wsClient.onEvent('notes:index-ready', over);
    wsClient.onConnectionChange(connection);
    document.addEventListener('visibilitychange', seen);
    signal.addEventListener('abort', done);
  });
}

/** Whether the same question may get another answer later: not after a 4xx, but for "too slow" and "too many". */
export function mayAnswerLater(err: unknown): boolean {
  const e = err as { name?: string; status?: unknown } | null;
  const status = e?.name === 'ApiError' ? Number(e.status) : NaN;
  return !(status >= 400 && status < 500) || status === 408 || status === 429;
}

/**
 * `ask`, asked again until it has an answer: the notes are being indexed, could not be (and may be
 * mended), or the server did not answer (it may be restarting). `onNoAnswer` runs each time, so the
 * place can say why. It throws when `signal` ends it (the words changed, the place closed), and for an
 * answer that stays the same (mayAnswerLater).
 */
export async function askUntilAnswered<T>(ask: () => Promise<T>, { signal, onNoAnswer }: { signal: AbortSignal; onNoAnswer?: (why: NotesNoAnswer, err: unknown) => void }): Promise<T> {
  for (;;) {
    try {
      return await ask();
    } catch (err) {
      if (signal.aborted) throw err;
      const why = notesNoAnswerOf(err);
      onNoAnswer?.(why, err);
      if (!mayAnswerLater(err)) throw err;
      await untilNextAsk(signal, why);
      if (signal.aborted) throw err;
    }
  }
}
