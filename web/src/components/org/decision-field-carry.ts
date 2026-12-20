/**
 * The decision box's one field keeps his words and his focus when another field takes its place
 * (2026-12-19, the task owner: "he never loses words he typed"). The card's one reply place on a card
 * waiting on his decision is the decision's own field, and its kind follows the task's state: a held
 * ask draws the ask card's answer row, a step behind and the thread's own decision draw the thread's
 * field (thread-card-decision.tsx). Those are two components with two draft keys, so a flip between
 * held and a step behind mounts a new field: before this, his typed words and his focus stayed in the
 * one that went.
 *
 * The box itself stays (one instance across kinds), so it carries them: each render reads the field
 * on screen (its words, whether it has the focus, its draft key) while the DOM is still the one drawn
 * before; after the commit, if another field stands there and the old one is gone, the words go to
 * the new field's draft key (the draft store tells an open field of its key: ChatInput) and leave the
 * old key, and the focus goes to the new field when it was in the old one and nothing else took it.
 * A field that had no words and no focus carries nothing (the new one shows its own draft). A flip
 * that keeps the same field (a step behind and the thread's own decision) needs nothing.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { writeDraft } from '@/utils/drafts';

/** The decision's one field, inside its answer area (thread-decision-box.tsx). */
const FIELD = '[data-testid="org-thread-decision-answer"] textarea';

interface Seen { el: HTMLTextAreaElement; value: string; focused: boolean; key: string | null }

export function useDecisionFieldCarry(root: RefObject<HTMLElement | null>): void {
  const seen = useRef<Seen | null>(null);
  // Read during render, on purpose: the DOM here is still the one drawn before this render commits.
  const el = root.current?.querySelector<HTMLTextAreaElement>(FIELD) ?? null;
  seen.current = el ? { el, value: el.value, focused: el.ownerDocument.activeElement === el, key: el.getAttribute('data-draft-key') } : null;
  useLayoutEffect(() => {
    const was = seen.current;
    if (!was || (!was.value && !was.focused)) return;
    const now = root.current?.querySelector<HTMLTextAreaElement>(FIELD) ?? null;
    if (!now || now === was.el || was.el.isConnected) return;
    const key = now.getAttribute('data-draft-key');
    if (key && key !== was.key) {
      writeDraft(key, was.value);
      if (was.key) writeDraft(was.key, '');
    }
    const doc = now.ownerDocument;
    if (was.focused && (!doc.activeElement || doc.activeElement === doc.body)) now.focus({ preventScroll: true });
  });
}
