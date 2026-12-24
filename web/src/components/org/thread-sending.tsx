/**
 * His reply on a thread card from the moment he sends it (QA round 2 of 2026-12-20: after Send on an old
 * answered card nothing showed; his rule: after Send he sees his reply), under the one-card switch
 * (threads_one_card). The card's one field (thread-card-field.tsx) draws his words at once in its note's
 * slot, the one line under the field that said where they go and that keeps its room while the card holds
 * its place (review r1 of round 2, finding 1): marked "Sending", "Sent" once the send is taken. So nothing
 * on the card or below it moves at his Send, at a failure (its "Not sent" takes the same slot: FieldNote),
 * or when the line goes (the slot keeps its room, hidden, while the card stays).
 *
 * The line ends (finding 2): at the card's first update after the send was taken (the stored copy is in,
 * or the words changed on the server; on a card that holds its place only once the card as drawn holds
 * his words, so they are never nowhere), when the thread already holds his words at the moment it is taken,
 * when the card's stay ends, and at a failure (the field has his words back, never lost, never twice). A
 * send that answers a decision draws none: the decision box draws its own answered line.
 * Each send ends by these on its own: one he sends while an earlier one of his has no other place on the
 * card yet stands beside it, both in that one line, so nothing moves (2026-12-24: two questions in a row on
 * a card that held its place, and only the second was left on it).
 * Guard: tests/e2e/browser/thread-card-round2.spec.ts (6), tests/web/thread-sending.test.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { useHidesHighlights } from '@/hooks/useHidesHighlights';
import { flat } from '../../../../src/core/org/thread-card-boxes';
import { optionAndWords } from './option-words';
import { isLocalWords } from './thread-drawn-now';
import type { SentInPlace } from './sent-in-place';

export type SendingMark = 'Sending' | 'Sent';
/** The card field's note: where his words go, his reply on its way (`mark`; `earlier`: the ones before it with no other place on the card), or the room it keeps (hidden). */
export interface FieldNoteOf { text: string; hidden?: boolean; mark?: SendingMark; earlier?: readonly SentLine[] }
export interface SentLine { text: string; mark: SendingMark }

interface CardNews { updatedAt?: string; messages?: readonly { id: string; text: string }[] }
/** What a card's thread says now, as far as his reply goes: when it changed, and its messages' words. */
export const newsOf = (t: CardNews): string => `${t.updatedAt ?? ''}\n${(t.messages ?? []).map((m) => `${m.id}:${flat(m.text)}`).join('\n')}`;

interface Sending { text: string; before: ReadonlySet<string>; taken: string | null; place?: SentInPlace }
const lineOf = (s: Sending): SentLine => ({ text: s.text, mark: s.taken !== null ? 'Sent' : 'Sending' });

/** The thread as drawn holds the words of the send `s`: a message it did not have at his Send says them, alone or under the option he picked with them (option-words.ts). Pure. */
export const holdsWords = (t: CardNews, s: Pick<Sending, 'text' | 'before'>): boolean =>
  (t.messages ?? []).some((m) => !s.before.has(m.id) && [m.text, optionAndWords(m.text).words].some((said) => flat(said) === flat(s.text)));

/** The sends on their way from the card's field: `text` and `mark` the newest, `earlier` the ones before it. `t`: the card's thread as drawn; `staying`: the card holds its place (useCardStaying); `held`: his press holds the card or a part of it. */
export function useSending(t: CardNews, staying: boolean, held = staying) {
  const on = useExperimental('threads_one_card');
  const [sends, set] = useState<readonly Sending[]>([]);
  const newest = useRef<Sending | null>(null);
  const news = newsOf(t);
  const now = useRef({ news, t });
  now.current = { news, t };
  // The card's first update after the send was taken. A card that holds its place draws itself as at his
  // press (ack-stay-draw.ts), so an update there may bring no words of his: the line stays, their one place
  // on the card, till the card as drawn holds them or its stay ends (2026-12-24: his follow-up on a card he
  // had acknowledged was nowhere on it till his Clear all).
  useEffect(() => {
    const over = (s: Sending) => s.taken !== null && news !== s.taken && ((!staying && !s.place) || holdsWords(t, s));
    if (sends.some(over)) set((all) => all.filter((s) => !over(s)));
  }, [news, sends, staying]);
  // The card's stay ends: a line that is their place on the card goes with the last of it.
  const was = useRef({ staying, held });
  useEffect(() => {
    if ((was.current.held && !held) || (was.current.staying && !staying)) set((all) => all.filter((s) => held && !!s.place));
    was.current = { staying, held };
  }, [staying, held]);
  // Gone in the draw that draws the stored copy, never a frame after it.
  const stored = sends.length ? { messages: (t.messages ?? []).filter((m) => !isLocalWords(m)) } : t;
  const earlier = sends.filter((s) => !holdsWords(stored, s)).map(lineOf);
  const line = earlier.pop();
  const places = useMemo(() => sends.flatMap((s) => (s.place ? [s.place] : [])), [sends]);
  return {
    places,
    mark: line?.mark ?? null,
    text: line?.text ?? null,
    earlier: earlier as readonly SentLine[],
    begin: (text: string, place?: SentInPlace) => {
      newest.current = null;
      if (!on || !text.trim()) return;
      const s: Sending = { text: text.trim(), before: new Set((now.current.t.messages ?? []).map((m) => m.id)), taken: null, ...(place ? { place } : {}) };
      newest.current = s;
      set((all) => [...all, s]);
    },
    // The field sends one at a time (its composer waits for the answer): these are about the newest.
    taken: () => {
      const s = newest.current;
      // The thread holds his words already (the stored copy came before the answer): drawn there, no line.
      set((all) => all.flatMap((x) => (x !== s ? [x] : holdsWords(now.current.t, x) ? [] : [{ ...x, taken: now.current.news }])));
    },
    failed: () => { const s = newest.current; set((all) => all.filter((x) => x !== s)); },
  };
}

/**
 * The card field's one note slot: a send's "Not sent" (`failure`), else his reply on its way, else where
 * his words go, else the room the slot keeps (hidden). One line, so one becoming another moves nothing.
 */
export function FieldNote({ note, failure }: { note: FieldNoteOf | null | undefined; failure: string | null }) {
  // The kept room holds the words it showed, and the Threads search may have marked them (threads-found-marks.ts).
  useHidesHighlights(!failure && !!note?.hidden && !note.mark);
  if (failure) return <span className="org-answer-note org-thread-field-target org-thread-error" data-testid="org-thread-follow-failed">{failure}</span>;
  if (!note) return null;
  if (note.mark) {
    return (
      <span className="org-answer-note org-thread-field-target org-thread-sending" data-testid="org-thread-sending" aria-live="polite" title={[...(note.earlier ?? []), note].map((s) => s.text).join('\n')}>
        {note.earlier?.map((s, i) => (
          <span key={i} className="org-thread-sending-one" data-testid="org-thread-sending-earlier">
            <span className="org-thread-sending-words">{s.text}</span>
            <span className="org-thread-sending-end">{' \u00b7 '}<span className="org-thread-sending-mark">{s.mark}</span></span>
          </span>
        ))}
        <span className="org-thread-sending-one">
          <span className="org-thread-sending-words">{note.text}</span>
          <span className="org-thread-sending-end">{' \u00b7 '}<span className="org-thread-sending-mark" data-testid="org-thread-sending-mark">{note.mark}</span></span>
        </span>
      </span>
    );
  }
  return <span className="org-answer-note org-thread-field-target" data-testid="org-thread-field-target" {...(note.hidden ? { style: { visibility: 'hidden' as const }, 'aria-hidden': true } : {})}>{note.text}</span>;
}
