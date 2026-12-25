/** The words of an Undo that cannot be made, for a person (thread-change-undo.ts, thread-merge-back.ts, thread-home.ts). Pure. */
import { ThreadError } from './threads-model.js';

/** An Undo that cannot be made, in a sentence for a person. */
export const noUndo = (words: string): ThreadError => new ThreadError('undo_gone', 409, words);
export const CHANGE_GONE = 'This can no longer be undone: it was undone already, or the thread changed since.';

/** A title as a sentence names it. */
export const said = (title: string | undefined): string => {
  const words = (title ?? '').replace(/\s+/g, ' ').trim();
  return words ? `"${words.length > 60 ? `${words.slice(0, 59).trimEnd()}\u2026` : words}"` : 'that thread';
};

/** Why a thread went to another node with an Undo, on the pointer it leaves: the merge or the move undone, or its words put back there. */
export const MERGE_UNDONE = 'the merge was undone', MOVE_UNDONE = 'the move was undone', WORDS_BACK = 'its words were put back';
export const UNDO_MOVES: ReadonlySet<string> = new Set([MERGE_UNDONE, MOVE_UNDONE, WORDS_BACK]);
