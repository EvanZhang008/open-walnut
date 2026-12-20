/**
 * The quick bar's take (QuickBar.tsx): the mic from its start to the send that follows it. A take
 * starts when the bar opens listening or the mic is turned on by hand (quickbar-voice.ts); it
 * ends by itself, by the key, or by Enter. Its words then count down two seconds to the send;
 * after Enter the bar is already gone and they go as soon as they are written out, alone, before
 * anything asked for since (the next take, words put back).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLineClose } from '@/utils/notice-dismiss';
import { useSpeechToText } from '@/hooks/useSpeechToText';
import { useBoxDictation } from '@/hooks/useBoxDictation';
import { useSendAfterDictation, type DictationControl } from '@/hooks/useSendAfterDictation';
import { useSttStatus, sttBlocksMic } from '@/hooks/useSttStatus';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { QuickPerson } from './quickbar-people';
import { rememberVoice } from './quickbar-voice';

/** How long the count runs after a take ends before the words go. */
export const SEND_COUNTDOWN_MS = 2_000;

const VOICE_NOT_SET_UP = 'Voice input is not set up (Settings, Voice).';

/** What an ended take worked out: who gets the words, and the words without the name said first. */
export interface Taken { to: QuickPerson | null; words: string }

/**
 * What the take needs of the bar it runs in. A new object every render: the callbacks below read it
 * through useLeanCallback (always the latest committed render's), so it is never one of their deps.
 */
interface TakeBar {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  setText: (words: string) => void;
  /** Pictures wait with the words: a take that caught nothing still has something to send. */
  hasPictures: boolean;
  /** The box holds the message, not a search or a question. */
  inSend: () => boolean;
  /** Back to the message from a search or a question. */
  toSend: () => void;
  /** The bar is on screen. */
  onScreen: () => boolean;
  /** Read who the words of an ended take go to (once per message). */
  address: (value: string) => Taken;
  /** A take starts in an empty box: a new message. */
  onNewMessage: () => void;
  send: (taken?: Taken, stay?: boolean) => void;
  setNotice: (words: string | null) => void;
}

/**
 * Run `fn` once the words just set are on the page. A frame is the usual moment; a hidden window
 * (the Mac app's panel, ordered out right after Enter) paints no frames, so a short timer stands in.
 */
function afterPaint(fn: () => void): void {
  let done = false;
  const once = () => { if (!done) { done = true; fn(); } };
  requestAnimationFrame(once);
  setTimeout(once, 60);
}

export function useQuickTake(bar: TakeBar) {
  const [countdownAt, setCountdownAt] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Enter pressed while the take was still running: send once its words are in.
  const sendWhenDone = useRef(false);
  // The same, for the page: a bar opened again before those words went shows them, takes no
  // typing into them, and starts the next take only once they are gone (2026-12-04: left
  // listening, the next Cmd-K began a second take whose words went out in the first message).
  const [finishing, setFinishing] = useState(false);
  const takeAfterSend = useRef(false);
  // Words put back while those are on their way: they come into the box once it is empty again.
  const putBackAfterSend = useRef<((stillShown: boolean) => void) | null>(null);
  // A put-back replaces the box under a take still being written out: that take's end is then nobody's to act on.
  const takeEpoch = useRef(0);
  // Esc during a take: it only stops listening, so no count follows it.
  const quietAfterTake = useRef(false);
  // Opened before the voice setup was read: the take waits for it, and never starts without voice
  // (a take started blind kept recording, and its late words landed in a box put back since).
  const takeWhenKnown = useRef(false);
  // The mic was turned on by hand before the voice setup was read: kept as on only once it is known to work.
  const onWhenKnown = useRef(false);
  // A take about to start (takeWhenKnown, takeAfterSend), for the page: the mic shows it as on, so
  // the key that turns the mic off acts on what the person sees.
  const [takeDue, setTakeDue] = useState(false);
  const due = (which: { current: boolean }, on: boolean): void => {
    which.current = on;
    setTakeDue(takeWhenKnown.current || takeAfterSend.current);
  };

  // "A take runs" is the recorder's own answer, as in the composer (the recorder is made
  // below, with the hook's callbacks).
  const takeRuns = useRef<() => boolean>(() => false);
  // The box is the dictation's only while it holds the message. In a search or a question it
  // holds the query, and reading it cannot tell the two apart when they are equal (both empty):
  // the message's late words would be written into the query.
  const inSend = useRef(bar.inSend);
  inSend.current = bar.inSend;
  const [messageBox] = useState(() => {
    const box = bar.boxRef;
    return { get current() { return inSend.current() ? box.current : null; } };
  });
  const dictation = useBoxDictation(messageBox, bar.text, bar.setText, () => takeRuns.current());
  const stt = useSpeechToText({ onDraft: dictation.onDraft, onTranscribe: dictation.onTranscribe, onRefine: dictation.onRefine });
  takeRuns.current = stt.isBusy;
  // The microphone's own line (its failure, a silent mic, a stalled live draft) is the STT hook's to
  // keep: its × hides those words, and the next take that says something shows again.
  const sttWords = stt.error ?? stt.silenceWarning ?? (stt.isRecording ? stt.draftNotice : null) ?? null;
  const sttNote = useLineClose(sttWords);
  const sttStatus = useSttStatus();
  const voiceOff = !stt.isSupported || sttBlocksMic(sttStatus, stt.isRecording || stt.isTranscribing);
  const recording = stt.isRecording || stt.micOpening;
  // The take is over for the recorder, with words or without, or its mic never opened: nothing
  // typed from here on is typed during it (utils/dictation-landing.ts, R2).
  const takeBusy = recording || stt.isTranscribing;
  const takeSettled = dictation.settled;
  useEffect(() => { if (!takeBusy) takeSettled(); }, [takeBusy, takeSettled]);

  // The message's words still on their way to the text the bar last drew: they wait for an input
  // method, or the bar has not drawn them yet (useBoxDictation). The bar's send reads that text,
  // so a send of it waits for them, as every other box's does (useSendAfterDictation): the one
  // the person asks for (`sendNow`), and the one the count ends in. 2026-12-20: a plain Enter
  // and the count's end sent at once; coming after such words landed (or a refined final came)
  // and before React drew them, the message went without them and the emptied box dropped
  // them. A take that records or is being written out is not asked here: Enter has its own
  // way for it (sendWhenWritten).
  const [wordsOnTheirWay] = useState<{ current: DictationControl }>(() => ({
    current: {
      busy: () => dictation.wordsWait(),
      finish: async () => { await dictation.landed(); return { error: null }; },
      wordsGoNow: () => dictation.landNow(),
    },
  }));
  const sendGate = useSendAfterDictation([wordsOnTheirWay], () => bar.send());

  const stopCount = useLeanCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setCountdownAt(null);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  /** The take ended with words: show who they go to, then count down to the send. */
  const tookWords = useLeanCallback(() => {
    // In a mode the box holds a query (opened again before these words came): the message is the store's.
    const value = bar.inSend() ? bar.boxRef.current?.value ?? bar.text : bar.text;
    const { to, words } = bar.address(value);
    if (sendWhenDone.current) {
      sendWhenDone.current = false;
      setFinishing(false);
      // Opened again since Enter: the bar stays for the next message, and listens if it was asked to.
      const stay = bar.onScreen();
      const listenNext = stay && takeAfterSend.current;
      due(takeAfterSend, false);
      quietAfterTake.current = false;
      const putBack = putBackAfterSend.current;
      putBackAfterSend.current = null;
      // Enter already closed the bar: what was said goes, or nothing did and the next open says so.
      const said = words.trim().length > 0 || bar.hasPictures;
      if (said) bar.send({ to, words }, stay);
      else bar.setNotice("Didn't catch that. Nothing was sent.");
      // Once the emptied box is on the page: the words put back come into it, or the next take
      // starts in it, never in the words just sent.
      if (putBack) afterPaint(() => putBack(stay));
      else if (said && listenNext) afterPaint(() => startTake());
      return;
    }
    if (!words.trim() && !bar.hasPictures) { quietAfterTake.current = false; bar.setNotice("Didn't catch that. Try again, or type."); return; }
    if (quietAfterTake.current) { quietAfterTake.current = false; bar.boxRef.current?.focus({ preventScroll: true }); return; }
    // Two takes ending together (Enter, then the key) arm one count, never two.
    stopCount();
    setCountdownAt(Date.now());
    // The count's end is a send like the person's Enter: a refined final may have come during
    // the count and not be drawn yet, so it asks the gate.
    timer.current = setTimeout(() => { timer.current = null; setCountdownAt(null); sendGate.send(); }, SEND_COUNTDOWN_MS);
  }, [bar.text, bar.hasPictures]);

  const finishTake = useLeanCallback(async () => {
    const epoch = takeEpoch.current;
    const outcome = await stt.finishRecording();
    // Final words that wait for an input method to finish composing in the box (R4) are this
    // take's: the box is read once they are in it.
    await dictation.landed();
    if (epoch !== takeEpoch.current) { quietAfterTake.current = false; return; }
    if (outcome.error) {
      bar.setNotice(outcome.error);
      quietAfterTake.current = false;
      // Enter closed the bar already: the live words it showed still go, never nothing.
      if (sendWhenDone.current) afterPaint(() => tookWords());
      return;
    }
    // The final words reach the box a frame after the promise; read them after it paints.
    afterPaint(() => tookWords());
  }, [stt, dictation, tookWords]);

  const startTake = useLeanCallback(() => {
    if (!bar.inSend()) return;
    // The words of the take sent before go first: this one starts after them (tookWords).
    if (sendWhenDone.current) { due(takeAfterSend, true); return; }
    quietAfterTake.current = false;
    // A take into an empty box starts a new message: a name said first picks the person again.
    if (!(bar.boxRef.current?.value ?? bar.text).trim()) bar.onNewMessage();
    if (sttStatus.isLoading) { due(takeWhenKnown, true); return; }
    if (voiceOff || recording) return;
    bar.setNotice(null);
    dictation.started();
    stt.toggleRecording();
  }, [voiceOff, recording, dictation, stt, sttStatus.isLoading, bar.text]);

  useEffect(() => {
    if (sttStatus.isLoading) return;
    if (onWhenKnown.current) {
      onWhenKnown.current = false;
      if (voiceOff) bar.setNotice(VOICE_NOT_SET_UP);
      else rememberVoice(true);
    }
    if (!takeWhenKnown.current) return;
    due(takeWhenKnown, false);
    startTake();
  }, [sttStatus.isLoading, startTake, voiceOff]);

  /** The mic as the person sees it: listening, or about to (after the voice setup is read, after the words on their way). */
  const micOn = useLeanCallback((): boolean => recording || takeWhenKnown.current || takeAfterSend.current, [recording]);

  /**
   * The mic turned on or off by hand (its key, its button): the next Cmd-K opens the same way
   * (quickbar-voice.ts). Off stops the take as Esc does: the words stay, nothing is sent.
   */
  const switchVoice = useLeanCallback((on: boolean) => {
    if (!on) {
      rememberVoice(false);
      // A take still to come (the voice setup not read yet, the words before it not sent yet) never starts.
      due(takeWhenKnown, false);
      onWhenKnown.current = false;
      due(takeAfterSend, false);
      // The mic is not open yet: nothing was said. Cancel the start, or it would open and listen after all.
      if (stt.micOpening && !stt.isRecording) { stt.toggleRecording(); return; }
      if (recording) { quietAfterTake.current = true; stopCount(); void finishTake(); }
      return;
    }
    if (voiceOff) { bar.setNotice(VOICE_NOT_SET_UP); return; }
    if (sttStatus.isLoading) onWhenKnown.current = true;
    else rememberVoice(true);
    // More words for the message: the count of the take before them stops, and a search goes back to it.
    stopCount();
    if (!bar.inSend()) bar.toSend();
    startTake();
  }, [recording, voiceOff, finishTake, startTake, stt, sttStatus.isLoading]);

  /** Enter during a take: the bar leaves now; the last words are written out and sent from here, out of sight. */
  const sendWhenWritten = useLeanCallback(() => {
    sendWhenDone.current = true;
    setFinishing(true);
    quietAfterTake.current = false;
    stopCount();
    void finishTake();
  }, [finishTake]);

  /** The bar closes: a take still running keeps its words for the next open; nothing is sent. */
  const park = useLeanCallback(() => {
    stopCount();
    due(takeWhenKnown, false);
    // A take still being written out (its key ended it) only fills the box: no count starts out of
    // sight, so nothing goes without the person's Enter (2026-12-16 review: Cmd-Enter, which opens a
    // chat and sends nothing, sent those words two seconds later). Words Enter sent keep going.
    if (!sendWhenDone.current) quietAfterTake.current = true;
    // A mic still opening never opens in a bar that is gone.
    if (stt.micOpening && !stt.isRecording) stt.toggleRecording();
    if (stt.isRecording) void stt.finishRecording();
  }, [stt]);

  /** The box turns to a search or a question: a take running or about to start is dropped, its words with it. */
  const drop = useLeanCallback(() => {
    due(takeWhenKnown, false);
    if (stt.isRecording || stt.micOpening) { stt.discardRecording(); dictation.reset(); }
  }, [stt, dictation]);

  /**
   * Words put back into the box. While words sent with Enter are still being written out, those
   * go first, alone: `putBack` then runs after them (true: it waits). Otherwise the box is the
   * put-back's now: a take still running, or its late words, add nothing to it.
   */
  const replacedBy = useLeanCallback((putBack: (stillShown: boolean) => void): boolean => {
    if (sendWhenDone.current) {
      due(takeAfterSend, false);
      putBackAfterSend.current = putBack;
      return true;
    }
    stopCount();
    due(takeWhenKnown, false);
    takeEpoch.current += 1;
    if (stt.isRecording) stt.discardRecording();
    dictation.reset();
    return false;
  }, [stt, dictation]);

  return {
    stt,
    recording,
    voiceOff,
    /** When the count to the send began; null outside it. */
    countdownAt,
    stopCount,
    /** Words sent with Enter are still being written out, as the page shows it. */
    finishing,
    /** The same, as of now (a key handler reads it before the page does). */
    sending: (): boolean => sendWhenDone.current,
    /** A take is about to start: the mic shows as on. */
    takeDue,
    /** The microphone's own line, and its ×. */
    note: sttNote.shown ? sttWords : null,
    closeNote: sttNote.close,
    startTake,
    finishTake,
    micOn,
    switchVoice,
    sendWhenWritten,
    /** The person sends the box's words (Enter, the key during the count): now, or, when words of
     *  the message are still on their way to the text the bar drew, once they are in it. */
    sendNow: sendGate.send,
    /** The bar left: no take starts behind it once the words on their way are gone. */
    dropNext: (): void => due(takeAfterSend, false),
    park,
    drop,
    replacedBy,
    /** The words went: what the take holds of them goes too. */
    sent: (): void => dictation.reset(),
  };
}
