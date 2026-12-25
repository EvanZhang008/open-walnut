/**
 * What he answered the decision of thread `id` with, while it stands answered on his page: THE one reading for a task's
 * own question, a decision letter and a Board choice, from his press on. The box it is drawn in says it
 * (thread-decided.ts DecidedPick); with no such box, his press held greyed on the card does. Undefined: it waits on him.
 * Each kind read its own part of this, so a letter or a Board choice marked no pick until the page was drawn anew (2026-12-25).
 */
import { useContext, useMemo } from 'react';
import { DECISION_BOX, boxGreyed, cardGreyed } from './ack-stay';
import { useAckStaysFor } from './ack-stay-store';
import { DecidedPick, type DecidedWith } from './card-field-slot';
import { pickedOf } from './stay-sent';

export function useDecided(id: string): DecidedWith | undefined {
  const stays = useAckStaysFor(id);
  const box = useContext(DecidedPick);
  const held = cardGreyed(stays, id) || boxGreyed(stays, id, DECISION_BOX);
  const pick = held ? pickedOf(stays, id) : undefined;
  const pressed = useMemo(() => (held ? { past: false, ...(pick ? { pick } : {}) } : undefined), [held, pick]);
  return box ?? pressed;
}
