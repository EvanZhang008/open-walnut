/**
 * What a page says and does when a read of the notes index has no answer. The server never gives an
 * empty list for an index it is still building, or could not build: it answers 503 with a code
 * (src/core/notes-index-errors.ts), at once. Every place that would say "no notes match" says the
 * matching sentence below instead, and asks again by itself until the build is over.
 */
import { errorBodyCode } from './coming-back-codes';

/** The notes are still being indexed; they could not be indexed; or the request had no answer at all. */
export type NotesNoAnswer = 'indexing' | 'index_failed' | 'failed';

export const NOTES_NO_ANSWER_TEXT: Record<NotesNoAnswer, string> = {
  indexing: 'Indexing notes…',
  index_failed: 'Notes could not be indexed',
  failed: 'Notes search did not answer',
};

/** How long after an "indexing" answer the same place asks again, at the soonest. */
export const INDEXING_ASK_AGAIN_MS = 2_000;

/** Why a notes read that threw has no answer. */
export function notesNoAnswerOf(err: unknown): NotesNoAnswer {
  const e = err as { name?: string; status?: unknown; body?: unknown } | null;
  const code = e?.name === 'ApiError' && e.status === 503 ? errorBodyCode(e.body) : undefined;
  return code === 'notes_index_building' ? 'indexing' : code === 'notes_index_failed' ? 'index_failed' : 'failed';
}

/** Until it is time to ask again: the pause, and then until the page is on screen. Ends at once on abort. */
export async function untilNextAsk(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    let due = false;
    const seen = () => { if (due && document.visibilityState !== 'hidden') done(); };
    const timer = setTimeout(() => { due = true; seen(); }, INDEXING_ASK_AGAIN_MS);
    const done = () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
      signal.removeEventListener('abort', done);
      resolve();
    };
    document.addEventListener('visibilitychange', seen);
    signal.addEventListener('abort', done);
  });
}

/**
 * `ask`, asked again while its answer is that the notes are being indexed: `onIndexing` runs at each
 * such answer, so the place can say so. `signal` ends it (the words changed, the place closed); it then
 * throws, as it does for every other failure.
 */
export async function askUntilIndexed<T>(ask: () => Promise<T>, { signal, onIndexing }: { signal: AbortSignal; onIndexing?: () => void }): Promise<T> {
  for (;;) {
    try {
      return await ask();
    } catch (err) {
      if (signal.aborted || notesNoAnswerOf(err) !== 'indexing') throw err;
      onIndexing?.();
      await untilNextAsk(signal);
      if (signal.aborted) throw err;
    }
  }
}
