/**
 * What a thread card's plain-text lines read to take internal thread ids out of their words: the card's
 * own id while its face does (card-id-words.tsx CardIdWordsOf provides it, under the one-card switch),
 * else nothing and every word is drawn as written. Light on purpose: pure helpers (thread-opener-from.ts)
 * read it without the rich-text renderer. Rule: thread-id-words.ts.
 */
import { createContext, useContext, useMemo } from 'react';
import { withoutThreadIds } from './thread-id-words';

/** The card's own id while its face takes ids out; null: words as written. */
export const CardIds = createContext<{ own: string } | null>(null);

const asWritten = (text: string): string => text;

/** What a card's plain-text line draws of `text`: its ids out under the switch, the card's own one "this thread". */
export function useCardIds(): (text: string) => string {
  const ids = useContext(CardIds);
  return useMemo(() => (ids ? (text: string) => withoutThreadIds(text, ids.own) : asWritten), [ids]);
}
