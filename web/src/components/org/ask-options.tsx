/** A choice's buttons, in a file of their own: the chat's cards draw them with no answer box, and no composer, behind them. */
import { useContext, useLayoutEffect, useRef } from 'react';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { RECOMMENDED_WORD, shownOptionLabel } from '@/components/common/option-label';
import { useExperimental } from '@/hooks/useExperimental';
import { STAY_LIVE } from '@/utils/stay-live';
import { AnswerFieldsContext, pressOption } from './answer-fields';
import { eachOption } from '../../../../src/core/org/thread-repick';
import { AskedNoMore, DecidedPick } from './card-field-slot';
import { AnswerCard, AnswerThread } from './answer-card';
import { questionOfCard } from './kept-question';
import { LightOption, useLightOptions } from './light-options';
import { useHeldPress } from './held-press';
import '@/styles/inline-answer.css';
import '@/components/common/option-label.css';

/**
 * A choice's buttons, the one rendering wherever a choice is answered, so every place offers the
 * options the same way: an ask's options, a letter's actions, a Board choice, a thread's options. The recommended one first, marked "Recommended" (a CSS mark on
 * data-recommended, so the label stays the button's text); its line of detail beside the label in the
 * card (data-detail, ask-card.css) and whole on hover. Its click is
 * the answer. With threads_one_card off (core/org/one-card.ts) the buttons read as before it: in
 * their own order, the recommended one only highlighted.
 */
export function AskOptions({ options, recommended, onPick, testId, disabled: taken, chosen: given, alone, onChange, changeOut, failed, of, question }: {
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
  /** Once he picked: another one is still his to press (core/org/thread-repick.ts), on its greyed card too. */
  onChange?: (value: string) => void;
  /** The thread that other one is on, where it may leave this machine as the first did: it waits in the Card view too. */
  changeOut?: string;
  /** The one he pressed that did not go: said on its row's outline, so no option moves, and in sight on a card greyed by the pick (a line of its own could end up hidden there). */
  failed?: string | null;
  /** The question they answer, where it is not the card's own (AnswerCard): one whose answer leaves this machine waits there in the Card view, with an Undo (held-press.ts). */
  of?: OrgThread;
  /** That question by its name (kept-question.ts questionNameOf), where it is not the one the thread in `of`, AnswerCard or AnswerThread asks by itself. */
  question?: string;
}) {
  const oneCard = useExperimental('threads_one_card');
  const fields = useContext(AnswerFieldsContext), noMore = useContext(AskedNoMore), disabled = taken || noMore;
  // Of a decision he answered, from his press on (thread-decided.ts), every kind alike: none takes a press, the one he picked marked.
  const decided = useContext(DecidedPick);
  const chosen = given ?? (decided && !alone ? options.find((o) => o.label === decided.pick)?.value ?? '' : undefined);
  // He may have ticked several: each is his.
  const said = given ?? (alone ? undefined : decided?.pick), each = said ? eachOption(said, options.map((o) => o.label)) : [];
  const isMine = (value: string): boolean => value === chosen || options.some((o) => o.value === value && each.includes(o.label));
  const change = chosen === undefined ? undefined : onChange;
  const card = useContext(AnswerCard), held = useHeldPress(alone ? null : change && changeOut ? { id: changeOut, leavesHere: true } : of ?? card);
  // Which question they are, for that view: his keys and his words go by it (one-card-question.ts), never by what stands where.
  const box = useContext(AnswerThread), asks = of ?? card ?? box, name = held.here && !alone ? question ?? (asks && questionOfCard(asks)) : undefined;
  // Drawn at the foot of that view, in a short pane only a few of them (styles/one-card-view.css).
  const pins = !held.here || alone ? undefined : options.length > 3 ? 'tall' : 'any';
  // A label that carries its own "(Recommended)" shows without it and is the recommended one,
  // unless the caller named another (option-label.ts; its value, the answer, stays as it is).
  const shown = options.map((o) => { const words = shownOptionLabel(o.label); return { ...o, text: words.text, marked: words.recommended }; });
  // With threads_one_card off the buttons read as before it: their labels as written.
  const best = recommended ?? (oneCard ? shown.find((o) => o.marked)?.value : undefined);
  const ordered = oneCard && best ? [...shown.filter((o) => o.value === best), ...shown.filter((o) => o.value !== best)] : shown;
  // The Threads sweep (threads_sweep) and the Card view: each option holds the room of the number that presses it, shown
  // only on the card that has the sweep's focus (styles/thread-sweep.css); empty, so the label stays the button's text.
  const sweep = useExperimental('threads_sweep') || held.here;
  // His pick says "Your pick" in its row. Where that takes the row a line more, on its outline instead: nothing moves at his press (ask-card.css).
  const mine = useRef<HTMLButtonElement>(null);
  // On the lighter card they are the rows of light-options.tsx: the same keys, drawn otherwise. His own answer is one of
  // those rows, so an option goes alone: words he began there wait in their row, not sent (stay-said.tsx).
  const light = useLightOptions();
  useLayoutEffect(() => {
    const el = mine.current;
    if (!el) return;
    delete el.dataset.markOver;
    const tall = el.offsetHeight;
    el.dataset.markOver = '';
    if (el.offsetHeight === tall) delete el.dataset.markOver;
  }, [chosen]);
  // On the part of the card that holds them, which is what stays in sight: a `:has()` for it looked through all of that part.
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const part = !alone && held.here && row.current?.closest('.org-thread-box-choices');
    if (!part) return undefined;
    if (pins) part.setAttribute('data-pins', pins);
    // The words he types beside them go with the one he picks (on the lighter card it goes alone).
    if (!light) part.setAttribute('data-takes-words', '');
    return () => { part.removeAttribute('data-pins'); part.removeAttribute('data-takes-words'); };
  }, [pins, light, alone, held.here]);
  return (
    <div className={`org-answer-options${light ? ' light-options' : ''}`} ref={row} {...(name ? { 'data-of-question': name } : {})} data-testid={testId}>
      {ordered.map((o, i) => (
        <button
          key={o.value}
          ref={isMine(o.value) && !light ? mine : undefined}
          type="button"
          className={light ? `light-option${isMine(o.value) ? ' is-picked' : ''}` : `btn btn-sm${o.value === best ? ' btn-primary' : ''}`}
          data-testid="org-answer-option"
          data-value={o.value}
          {...(oneCard && o.value === best ? { 'data-recommended': 'true' } : {})}
          {...(o.title || o.value === best ? { 'aria-description': o.title ?? RECOMMENDED_WORD } : {})}
          {...(oneCard && o.title && !light ? { title: o.title, 'data-detail': o.title } : {})}
          {...(change ? STAY_LIVE : disabled || chosen !== undefined ? { disabled: true } : {})}
          {...(chosen !== undefined ? { 'aria-pressed': isMine(o.value), ...(isMine(o.value) ? { 'data-chosen': 'true' } : {}) } : {})}
          {...(o.value === failed ? { 'data-not-sent': 'true' } : {})}
          onClick={() => (change ? o.value !== chosen && held.press(() => change(o.value)) : held.press(() => pressOption(alone || light ? null : fields, (words, images) => onPick(o.value, words, images))))}
        >{light ? <LightOption n={i + 1} label={oneCard ? o.text : o.label} detail={o.title} recommended={oneCard && o.value === best} chosen={isMine(o.value)} failed={o.value === failed} /> : <>{sweep && <span className="org-answer-option-n" data-n={i + 1} aria-hidden="true" />}{oneCard ? o.text : o.label}{isMine(o.value) && <span className="org-answer-option-mine" aria-hidden="true" />}{o.value === failed && <span className="org-answer-option-failed" role="alert" data-testid="org-thread-ask-failed">Not sent. Try again.</span>}</>}</button>
      ))}
    </div>
  );
}
