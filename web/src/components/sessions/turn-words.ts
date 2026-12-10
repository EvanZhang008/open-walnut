/**
 * What a session's saved row says once the reply tag (`[Q<n>]`, question-tag.ts) and the
 * turn-end line (turn-end-marker.ts) are off: words to read, the no-action line alone, or
 * nothing. The fold rule and the row's draw ask it of every row on every pass of a chat,
 * about 0.4 s of every busy two minutes of the Org page on the user's Mac (2026-12-10), so it
 * is read once per row: kept on the row object (a chat keeps its rows across passes), for the
 * text it was read from, and gone with the row.
 */
import { stripQuestionTag } from '@/utils/question-tag';
import { readTurnMarker } from '@/utils/turn-end-marker';

export type TurnWords = 'words' | 'ack' | 'none';

const read = new WeakMap<object, { text: string; words: TurnWords }>();

export function turnWordsOf(row: { text?: string }): TurnWords {
  const text = row.text ?? '';
  const hit = read.get(row);
  if (hit && hit.text === text) return hit.words;
  const marker = readTurnMarker(stripQuestionTag(text));
  const words: TurnWords = marker.text.trim() ? 'words' : marker.noAction ? 'ack' : 'none';
  read.set(row, { text, words });
  return words;
}
