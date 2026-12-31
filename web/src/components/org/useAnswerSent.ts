/**
 * Whether his answer to the letter or the Board choice a card holds went from here, for as long as it is his answer: once he took it
 * back the item asks him again (`again`, its mark's time of that), and a card still saying "Answer sent." had nothing to answer with.
 */
import { useState } from 'react';

export function useAnswerSent(again: string | undefined): [sent: boolean, setSent: (sent: boolean) => void] {
  const now = again ?? '';
  const [of, setOf] = useState<string | null>(null);
  return [of === now, (sent) => setOf(sent ? now : null)];
}
