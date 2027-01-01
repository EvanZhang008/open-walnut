/**
 * His voice in the Card view (OneCardView.tsx). V starts the mic of the field 0 goes to, and is drawn on that mic; pressed again
 * it ends the take, its words in the field. Answering by voice is a way of going through the cards, so it stays on: the next card,
 * or the next question of this one, comes with its mic open, till he ends a take he said nothing in.
 *
 * An open mic changes none of the card's keys as long as he said nothing: a number picks and Enter acknowledges, and the take
 * ends with no words. Once he spoke, Enter sends that. What tells them apart is voice/heard-yet.ts; where it cannot tell, he spoke.
 *
 * Kept by the view on the page and nowhere else: a view that opens after a reload, or as he comes from another page, never opens a mic by itself.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { MicSeat } from '@/voice/mic-seats';
import { VOICE_EMPTY } from './answer-fields';

const COMPOSER = '.reply-composer, .answer-box', MIC = '.mic-btn';
/** How often a running mic is asked whether he spoke. */
const ASK_MS = 250;
/** A mic nobody speaks into closes after so long (our own number: longer than a long card takes to read), and at once with the page out of sight. */
const SILENT_MS = 120_000;
/** Draws a card gets to put its field on the page before no mic is opened on it. */
const DRAWS = 40;

export interface CardVoice {
  seats: Set<MicSeat>;
  /** '' no mic runs, 'open' one does, 'said' and he spoke, 'ended' none does and the words of the last take stand in its field, not sent. */
  now: '' | 'open' | 'said' | 'ended';
  /** The mic of the field `words`, for its cap; none where voice is not set up. */
  micOf: (words: HTMLElement | null) => HTMLElement | null;
  /** V. */
  press: () => void;
  /** What Enter presses once he spoke, and after V ended that or Undo gave it back: the send of that field. */
  sendKey: () => HTMLElement | null;
  /** Enter after he spoke: that send. Where only a sound says that he did, its words come first, and with none `otherwise` is what Enter does. */
  send: (otherwise: () => void) => void;
  /** Before a press on the view reaches what it is on. 'wait': he spoke, so it comes again by itself once his words are in the field; 'stop': it was for the mic alone. `deals`: it answers, so a take he said nothing in ends with it. */
  pressing: (target: Element, deals: boolean) => 'wait' | 'stop' | null;
  /** He leaves the card by a press that sends nothing: what he said is in its field first. */
  leaving: (then: () => void) => void;
}

/** A press on one of these only shows something: a take goes on. */
const SHOWS = '[aria-expanded], [aria-haspopup], .one-card-below, [data-testid="one-card-above"], .reply-open-plain, .org-thread-head, [data-testid="one-card-unheard"]';
/** How often, and how long, a mic to open waits for the take before it to end. */
const ENDS_MS = 100, ENDS_TRIES = 100;
/** After words that could not be made out, a press that was on its way already takes no card away (ms). */
const TOLD_MS = 1_500;

/** Its take ends with no words, and nothing else is in it: its send key, on till the take is gone, is not one to press with an option. */
const markEmpty = (box: Element) => { if (!box.querySelector('textarea')?.value.trim() && !box.querySelector('.chat-image-preview')) box.setAttribute(VOICE_EMPTY, ''); };

/** `turn`: it changes with each card that comes and each thing he does on one; '' where no mic opens by itself (he came back to it). */
export function useCardVoice({ body, turn, words, again: back }: { body: () => HTMLElement | null; turn: string; words: () => HTMLElement | null; /** The field of words he took back with Undo. */ again: () => HTMLElement | null }): CardVoice {
  const seats = useState(() => new Set<MicSeat>())[0], on = useRef(false), again = useRef(false), waits = useRef(false), ended = useRef<Element | null>(null), [now, setNow] = useState<CardVoice['now']>('');
  const poll = useRef<ReturnType<typeof setInterval> | undefined>(undefined), openedAt = useRef(0), said = useRef(words), returned = useRef(back);
  said.current = words;
  returned.current = back;
  const work = useLeanCallback((): MicSeat | null => [...seats].find((s) => s.busy() || s.open()) ?? null, [seats]);
  const seatOf = useLeanCallback((words: HTMLElement | null): MicSeat | null => { const box = words?.closest(COMPOSER); return (box && [...seats].find((s) => box.contains(s.el()))) || null; }, [seats]);
  const micOf = useLeanCallback((words: HTMLElement | null) => {
    // A field nobody opened has its mic too (open-reply.tsx).
    if (words?.matches('.reply-open-plain')) return words.parentElement!.querySelector<HTMLElement>('.reply-open-keys');
    const el = seatOf(words)?.el();
    return el?.querySelector(`${MIC}:not(.mic-unconfigured)`) ? el : null;
  }, [seatOf]);
  /** The send of the field whose take V ended, or whose words he took back, as long as they stand there. */
  const unsent = useLeanCallback((): HTMLElement | null => { const box = ended.current ?? returned.current()?.closest(COMPOSER); return box?.isConnected && box.querySelector('textarea')?.value.trim() ? box.querySelector<HTMLElement>('.wn-input-send:not(:disabled)') : null; }, []);
  const watch = useLeanCallback(() => {
    openedAt.current = Date.now();
    ended.current = null;
    clearInterval(poll.current);
    const ask = () => {
      const s = work();
      if (!s) { if (Date.now() - openedAt.current > ASK_MS * 4) clearInterval(poll.current); setNow(unsent() ? 'ended' : ''); return; }
      const spoke = s.heard();
      // Nobody is there, or he looks elsewhere: it opens again by his key alone.
      if (!spoke && s.open() && (document.hidden || Date.now() - openedAt.current > SILENT_MS)) { on.current = false; s.discard(); }
      setNow(spoke ? 'said' : 'open');
    };
    poll.current = setInterval(ask, ASK_MS);
    requestAnimationFrame(ask);
  }, [work, unsent]);
  useEffect(() => () => clearInterval(poll.current), []);
  /** Opens the field, where it is still a plain line, then its mic. The focus stays the card's: its keys go on. */
  const start = useLeanCallback((from?: Element) => {
    const field = () => (from ? from.querySelector<HTMLElement>('textarea') ?? from.querySelector<HTMLElement>('.reply-open-plain') : said.current());
    let left = DRAWS, ends = ENDS_TRIES, live = true;
    const go = () => {
      const w = field(), s = seatOf(w), was = live ? work() : null;
      if (!live || was?.open()) return;
      // The take his press ended is still on its way out.
      if (was) { if (--ends > 0) setTimeout(go, ENDS_MS); return; }
      if (s && w!.matches('textarea')) {
        if (!micOf(w) || s.el()!.querySelector<HTMLButtonElement>(MIC)!.disabled) return;
        s.el()!.closest(COMPOSER)!.removeAttribute(VOICE_EMPTY);
        s.toggle();
        watch();
        body()?.focus({ preventScroll: true });
        return;
      }
      if (w && !w.matches('textarea') && left === DRAWS) w.click();
      if (--left > 0) requestAnimationFrame(go);
    };
    go();
    return () => { live = false; };
  }, [body, seatOf, micOf, work, watch]);
  useEffect(() => { ended.current = null; return turn && on.current ? start() : undefined; }, [turn, start]);
  /** Ends the take. Its words bring the focus to their field (useBoxDictation.ts); where he was on the card, the keys stay the card's: his next V is no letter. */
  const finish = useLeanCallback(async (s: MicSeat) => {
    const was = document.activeElement, end = await s.finish(), box = s.el()?.closest(COMPOSER);
    if (box && !box.contains(was) && box.contains(document.activeElement)) body()?.focus({ preventScroll: true });
    return end;
  }, [body]);
  const press = useLeanCallback(() => {
    const s = work();
    if (!s) { on.current = true; start(); return; }
    if (s.heard()) { if (s.open()) { const box = s.el()?.closest(COMPOSER) ?? null; void finish(s).then(({ error }) => { if (!error) { ended.current = box; setNow(unsent() ? 'ended' : ''); } }); } } else { on.current = false; s.discard(); }
    setNow(s.busy() ? now : '');
  }, [work, start, now, finish, unsent]);
  const sendKey = useLeanCallback(() => { const s = work(); return !s ? unsent() : s.heard() ? s.el()?.closest(COMPOSER)?.querySelector<HTMLElement>('.wn-input-send') ?? null : null; }, [work, unsent]);
  /** Ends the take and goes on once his words are in the field: one press at a time, and none where they could not be made out, for the mic says so there and tries again. */
  const after = useLeanCallback((s: MicSeat, then: () => void) => {
    const box = s.el()?.closest(COMPOSER);
    if (waits.current) return;
    waits.current = true;
    void finish(s).then(({ error }) => { if (!error) { waits.current = false; if (box) markEmpty(box); then(); } else setTimeout(() => { waits.current = false; }, TOLD_MS); }, () => { waits.current = false; });
  }, [finish]);
  const pressing = useLeanCallback((target: Element, deals: boolean) => {
    if (again.current) return null;
    // The mic of a field nobody opened: as V does it, so the keys stay the card's.
    const plain = target.closest('.reply-open-mic')?.closest('.reply-open');
    if (plain) {
      if (!work()) { on.current = true; start(plain); }
      return 'stop';
    }
    const mic = target.closest(MIC);
    if (mic) {
      const s = [...seats].find((x) => x.el()?.contains(mic));
      if (!s?.open()) { on.current = true; mic.closest(COMPOSER)?.removeAttribute(VOICE_EMPTY); watch(); return null; }
      if (s.heard()) return null;
      on.current = false;
      s.discard();
      return 'stop';
    }
    const key = target.closest<HTMLElement>('button, a[href], [role="radio"]'), s = key && !key.closest(SHOWS) ? work() : null, box = s?.el()?.closest(COMPOSER);
    if (!s || !box || box.contains(target)) return null;
    if (!s.heard()) { if (deals) { markEmpty(box); s.discard(); } return null; }
    // Beside a choice of the question he spoke on, his words go with it (answer-fields.tsx).
    if (s.sure() && box.hasAttribute('data-answers-ask') && target.closest('.org-answer-options')) return null;
    after(s, () => { if (!key!.isConnected) return; again.current = true; try { key!.click(); } finally { again.current = false; } });
    return 'wait';
  }, [seats, work, watch, after, start]);
  const send = useLeanCallback((otherwise: () => void) => {
    const s = work(), key = sendKey();
    if (!key) { otherwise(); return; }
    if (!s || s.sure() || !s.open()) { key.click(); return; }
    const field = key.closest(COMPOSER)?.querySelector('textarea');
    after(s, () => { if (field?.value.trim()) key.click(); else otherwise(); });
  }, [work, sendKey, after]);
  const leaving = useLeanCallback((then: () => void) => {
    if (waits.current) return;
    const s = work();
    if (!s?.heard()) { s?.discard(); then(); return; }
    after(s, then);
  }, [work, after]);
  return useMemo(() => ({ seats, now, micOf, press, sendKey, send, pressing, leaving }), [seats, now, micOf, press, sendKey, send, pressing, leaving]);
}
