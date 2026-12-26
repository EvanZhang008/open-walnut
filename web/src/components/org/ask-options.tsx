/** A choice's buttons, in a file of their own: the chat's cards draw them with no answer box, and no composer, behind them. */
import { useContext } from 'react';
import type { ImageAttachment } from '@/api/chat';
import { RECOMMENDED_WORD, shownOptionLabel } from '@/components/common/option-label';
import { useExperimental } from '@/hooks/useExperimental';
import { AnswerFieldsContext, pressOption } from './answer-fields';
import { DecidedPick } from './card-field-slot';
import '@/styles/inline-answer.css';
import '@/components/common/option-label.css';

/**
 * A choice's buttons, the one rendering wherever a choice is answered (2026-11-20, the user: "it has
 * to be unified ... it can always give an option"): an ask's options, a letter's actions, a Board
 * choice, a thread's options. The recommended one first, marked "Recommended" (a CSS mark on
 * data-recommended, so the label stays the button's text); its line of detail beside the label in the
 * card (data-detail, ask-card.css) and whole on hover. Its click is
 * the answer. With threads_one_card off (core/org/one-card.ts) the buttons read as before it: in
 * their own order, the recommended one only highlighted.
 */
export function AskOptions({ options, recommended, onPick, testId, disabled, chosen: given, alone }: {
  options: ReadonlyArray<{ value: string; label: string; title?: string }>;
  recommended?: string;
  /** The pick, with the words and pictures he left for this decision (answer-fields.tsx). */
  onPick: (value: string, words: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** It is no answer (Retry): his words stay in their field. */
  alone?: boolean;
  testId: string;
  /** Its answer is on its way, or went: no second one. */
  disabled?: boolean;
  /** The one he picked, while its card stays greyed with his choice: marked, so his choice stays in sight, and none of them takes a second one, by the keyboard either. */
  chosen?: string;
}) {
  const oneCard = useExperimental('threads_one_card');
  const fields = useContext(AnswerFieldsContext);
  // Of a decision he answered, from his press on (thread-decided.ts), every kind alike: none takes a press, the one he picked marked.
  const decided = useContext(DecidedPick);
  const chosen = given ?? (decided && !alone ? options.find((o) => o.label === decided.pick)?.value ?? '' : undefined);
  // A label that carries its own "(Recommended)" shows without it and is the recommended one,
  // unless the caller named another (option-label.ts; its value, the answer, stays as it is).
  const shown = options.map((o) => { const words = shownOptionLabel(o.label); return { ...o, text: words.text, marked: words.recommended }; });
  // With threads_one_card off the buttons read as before it: their labels as written.
  const best = recommended ?? (oneCard ? shown.find((o) => o.marked)?.value : undefined);
  const ordered = oneCard && best ? [...shown.filter((o) => o.value === best), ...shown.filter((o) => o.value !== best)] : shown;
  // The Threads sweep (threads_sweep): each option holds the room of the number that presses it, shown
  // only on the card that has the sweep's focus (styles/thread-sweep.css); empty, so the label stays the button's text.
  const sweep = useExperimental('threads_sweep');
  return (
    <div className="org-answer-options" data-testid={testId}>
      {ordered.map((o, i) => (
        <button
          key={o.value}
          type="button"
          className={`btn btn-sm${o.value === best ? ' btn-primary' : ''}`}
          data-testid="org-answer-option"
          data-value={o.value}
          {...(oneCard && o.value === best ? { 'data-recommended': 'true' } : {})}
          {...(o.title || o.value === best ? { 'aria-description': o.title ?? RECOMMENDED_WORD } : {})}
          {...(oneCard && o.title ? { title: o.title, 'data-detail': o.title } : {})}
          {...(disabled || chosen !== undefined ? { disabled: true } : {})}
          {...(chosen !== undefined ? { 'aria-pressed': o.value === chosen, ...(o.value === chosen ? { 'data-chosen': 'true' } : {}) } : {})}
          onClick={() => pressOption(alone ? null : fields, (words, images) => onPick(o.value, words, images))}
        >{sweep && <span className="org-answer-option-n" data-n={i + 1} aria-hidden="true" />}{oneCard ? o.text : o.label}</button>
      ))}
    </div>
  );
}
