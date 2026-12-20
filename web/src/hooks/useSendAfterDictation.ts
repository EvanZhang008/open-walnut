/**
 * Send waits for the dictation (2026-11-01, the user: "currently send doesn't
 * wait the voice button I think it should wait, and send afterward").
 *
 * Pressing Send (the button or Enter) while the composer's mic is recording, or
 * its words are still being transcribed, stops the recording, waits for the
 * final words to land in the box, then sends the whole message once. While it
 * waits the send button says so (`dictationWaitProps`); a second press or Esc
 * cancels the wait and the words still land in the box, unsent. A recording
 * that ends on a transcription error sends nothing: the text stays and the
 * mic shows its error.
 *
 * One wait is not cancelled by the second press: a plain box whose words are all
 * in, and wait only for an input method to finish composing (BoxMic's handle).
 * That press lands them and the send goes with them: a leaving waits only once
 * (utils/dictation-landing.ts, R4), so an end of a composition that is never
 * heard cannot hold a message for good.
 *
 * Every composer with a mic routes its send through this hook; the guard test
 * `tests/web/send-waits-for-dictation-ratchet.test.ts` lists them.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { DictationOutcome } from '@/hooks/useSpeechToText';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { log } from '@/utils/log';
import '@/styles/dictation-wait.css';

/** What a mic hands its composer: MicButton's controlRef, BoxMic's handle. */
export interface DictationControl {
  /** Recording, or its words still on their way: not transcribed yet, waiting for an input
   *  method, or handed to an owner that has not drawn them (its send would read the text from
   *  before them). */
  busy: () => boolean;
  /** Stop recording (if it is) and resolve once the words are in the box. */
  finish: () => Promise<DictationOutcome>;
  /**
   * The send was pressed again while it waits on this mic. A mic whose words are all in and
   * wait only for an input method lands them now and answers true: the send goes with them,
   * once their owner has drawn them (`finish` resolves then). Any other (a recording, a
   * transcription, a mic that has no such words) answers false.
   */
  wordsGoNow?: () => boolean;
}

type ControlRef = RefObject<Partial<DictationControl> | null>;

// Mics tell composers when they start or stop being busy, so a Send button that
// is disabled on an empty box can light up while the first words are coming.
const activityListeners = new Set<() => void>();
export function notifyDictationActivity(): void {
  for (const listener of activityListeners) listener();
}

// The send waiting on each mic. One mic can feed several sends (Send and
// Interrupt & send, Send and Ask on phone): the last one pressed is the one that
// runs, so a press on another of them takes the wait over instead of adding a second send.
const waitOwners = new Map<DictationControl, () => void>();

export const DICTATION_WAIT_TITLE = 'Waiting for your words before sending. Press again or Esc to cancel';

export interface SendAfterDictation {
  /** Send now, or stop the dictation, wait for its words and send then. A press while waiting cancels, or sends with words that waited only for an input method. */
  send: () => void;
  /** Stop waiting; the words still land in the box. */
  cancel: () => void;
  /** A send is waiting on the dictation. */
  waiting: boolean;
  /** The same, read at the call: `waiting` is the last render's, and a wait begun since is not in it yet. */
  isWaiting: () => boolean;
  /** A mic of this composer is recording or transcribing (so Send should be pressable). */
  micBusy: boolean;
}

/**
 * `target`: what the composer is writing to (a draft key). A wait never carries
 * over to another target: switching cancels it, so the words land but nothing is sent.
 */
export function useSendAfterDictation(mics: ReadonlyArray<ControlRef>, send: () => void, target?: unknown): SendAfterDictation {
  const sendRef = useRef(send);
  sendRef.current = send;
  const micsRef = useRef(mics);
  micsRef.current = mics;
  const [waiting, setWaiting] = useState(false);
  const waitingRef = useRef(false);
  const [micBusy, setMicBusy] = useState(false);
  // Each wait gets a number; a cancel or unmount moves it on, so a stale wait never sends.
  const seq = useRef(0);
  // The send runs from an effect after the render that holds the final words,
  // so it reads the composer's text as it is now, not as it was at the press.
  // `dueRef` is consumed once, so an effect that re-runs never sends again.
  const [due, setDue] = useState(0);
  const dueRef = useRef(false);
  // The mics this gate's wait holds in waitOwners.
  const claimed = useRef<DictationControl[]>([]);

  const busyControls = useCallback(() => micsRef.current
    .map((ref) => ref.current)
    .filter((c): c is DictationControl => !!c && typeof c.busy === 'function' && typeof c.finish === 'function' && c.busy()), []);

  // Every mic on the page tells every composer when it mounts or changes (notifyDictationActivity),
  // so the answer is set only when it is another one. A set of the value held draws nothing at
  // once, but React keeps it in the hook's queue and runs the composer's body once more for it at
  // the composer's next draw, or at once when the composer drew a moment ago: a chat opened in
  // one column ran the body of the composer just typed in, in another (2026-12-18).
  const micBusyRef = useRef(false);
  useEffect(() => {
    const update = () => {
      const busy = busyControls().length > 0;
      if (busy === micBusyRef.current) return;
      micBusyRef.current = busy;
      setMicBusy(busy);
    };
    activityListeners.add(update);
    update();
    return () => { activityListeners.delete(update); };
  }, [busyControls]);

  const release = useCallback(() => {
    for (const c of claimed.current) if (waitOwners.get(c) === cancelRef.current) waitOwners.delete(c);
    claimed.current = [];
  }, []);
  const setWait = useCallback((on: boolean) => {
    waitingRef.current = on;
    setWaiting(on);
    if (!on) release();
  }, [release]);

  const cancelRef = useRef<() => void>(() => {});
  const cancel = useCallback(() => {
    if (!waitingRef.current) return;
    seq.current += 1;
    dueRef.current = false;
    setWait(false);
    log.info('stt', 'send after dictation cancelled; the words stay in the box');
  }, [setWait]);
  cancelRef.current = cancel;

  const run = useCallback(() => {
    if (waitingRef.current) {
      // Pressed again. Words that waited only for an input method are in now, and nothing else
      // is on its way: the wait ends by itself and the send goes. Any other wait is cancelled.
      // A mic whose words went just now is not asked whether it is busy: it is, until its
      // owner has drawn them, and that is the wait this send is in.
      const mics = claimed.current;
      const went = mics.map((c) => c.wordsGoNow?.() ?? false);
      if (went.some(Boolean) && mics.every((c, i) => went[i] || !c.busy())) return;
      cancel();
      return;
    }
    const busy = busyControls();
    if (busy.length === 0) { sendRef.current(); return; }
    const mine = ++seq.current;
    // Another send waiting on one of these mics gives way to this press.
    for (const c of busy) {
      const other = waitOwners.get(c);
      if (other && other !== cancelRef.current) other();
    }
    setWait(true);
    claimed.current = busy;
    for (const c of busy) waitOwners.set(c, cancelRef.current);
    const startedAt = performance.now();
    log.info('stt', `send waits for the dictation (${busy.length} mic${busy.length === 1 ? '' : 's'})`);
    void Promise.all(busy.map((c) => c.finish().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))))
      .then((outcomes) => {
        if (mine !== seq.current) return;
        const failed = outcomes.find((o) => o.error);
        const ms = Math.round(performance.now() - startedAt);
        if (failed) {
          setWait(false);
          log.warn('stt', `send after dictation held: the dictation ended on an error after ${ms}ms (${failed.error})`);
          return;
        }
        log.info('stt', `dictation finished after ${ms}ms; sending`);
        dueRef.current = true;
        setDue((n) => n + 1);
      });
  }, [busyControls, cancel, setWait]);

  useEffect(() => {
    if (!dueRef.current || !waitingRef.current) return;
    dueRef.current = false;
    setWait(false);
    sendRef.current();
  }, [due, setWait]);

  // Esc cancels the wait, before the composer's own Esc handling sees it: a passive layer on the
  // overlay stack, so it sits above a selection bar opened before it (which took the key first when
  // the wait was a window listener of its own, 2026-11-22 review) and leaves the page's shortcuts be.
  // A press elsewhere is not a cancel: the layer does nothing on it and lets the click through.
  useOverlayLayer({
    open: waiting,
    refs: [],
    passive: true,
    trapFocus: false,
    passOutsideClick: true,
    onClose: (reason) => { if (reason === 'escape') cancel(); },
  });

  useEffect(() => () => { seq.current += 1; dueRef.current = false; release(); }, [release]);

  const targetRef = useRef(target);
  // Cancel before passive delivery effects can observe a different object.
  useLayoutEffect(() => {
    if (Object.is(targetRef.current, target)) return;
    targetRef.current = target;
    dueRef.current = false;
    cancel();
  }, [target, cancel]);

  return { send: run, cancel, waiting, isWaiting: () => waitingRef.current, micBusy };
}

/**
 * A composer with one mic per row (a question each, an executor field each):
 * `micOf(key)` is the ref a row hands its mic, and `group` is all of them as the
 * one control a Send waits on (busy while any is; finished when every busy one is,
 * with the first error).
 */
export function useDictationGroup<T extends DictationControl = DictationControl>(): { micOf: (key: string) => RefObject<T | null>; group: RefObject<DictationControl> } {
  const refs = useRef(new Map<string, { current: T | null }>());
  const micOf = useCallback((key: string) => {
    let ref = refs.current.get(key);
    if (!ref) { ref = { current: null }; refs.current.set(key, ref); }
    return ref;
  }, []);
  const group = useRef<DictationControl>({
    busy: () => [...refs.current.values()].some((r) => r.current?.busy() ?? false),
    // The words of some row went, and no other row has anything on its way (a row whose words
    // went just now is busy until its owner has drawn them: it is not asked).
    wordsGoNow: () => {
      const rows = [...refs.current.values()].map((r) => r.current);
      const went = rows.map((row) => row?.wordsGoNow?.() ?? false);
      return went.some(Boolean) && rows.every((row, i) => went[i] || !(row?.busy() ?? false));
    },
    finish: async () => {
      const busy = [...refs.current.values()].map((r) => r.current).filter((c): c is T => !!c && c.busy());
      const outcomes = await Promise.all(busy.map((c) => c.finish()));
      return outcomes.find((o) => o.error) ?? { error: null };
    },
  });
  return { micOf, group };
}

/** Props for a composer's send button: marks it while it waits, and says what a press does then. */
export function dictationWaitProps(gate: Pick<SendAfterDictation, 'waiting'>, title?: string) {
  return gate.waiting
    ? { 'data-dictation-wait': 'true', 'aria-busy': true, title: DICTATION_WAIT_TITLE, 'aria-label': DICTATION_WAIT_TITLE }
    : (title ? { title } : {});
}
