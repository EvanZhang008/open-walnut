/**
 * The quick bar (experimental `quick_bar`): pressed open with Control-Option-Command-Space, it
 * listens at once and shows the words as they are said; the name said first ("to Walnut VP,
 * ...") or the picker (Tab) chooses who gets them; two seconds after the take ends it sends,
 * unless Esc stops the count or a key is typed into the words. Enter sends at once: the bar
 * leaves at that moment and a take still running finishes and goes from here, out of sight.
 * Esc during a take only stops listening. A keyword and Tab switch to searching tasks or notes,
 * or to a quick question answered in the bar (quickbar-modes.ts). Cmd-K opens the bar with the
 * mic as the person last left it, and Cmd-Shift-K is the mic's key (quickbar-voice.ts).
 *
 * The same component is the in-app overlay (QuickBarHost.tsx) and the Mac app's floating panel
 * (QuickBarPanelPage.tsx). It stays mounted while hidden, so a take still being transcribed when
 * the bar closes lands in the words kept for the next open, never nowhere.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import type { QuickImage } from '@/api/quick';
import { addresseeOf, quickSwitchTarget, readChosen, readRecents, rememberChoice, sectionPeople, startingPerson, type QuickPerson } from './quickbar-people';
import { MODES, matchMode, modeSpec, type QuickMode } from './quickbar-modes';
import { QuickBarResults, type QuickBarResultsHandle, type QuickResult } from './QuickBarResults';
import { QuickBarAsk, useQuickAsk } from './QuickBarAsk';
import { QuickBarFoot, MicGlyph, Waveform } from './QuickBarFoot';
import { QuickBarPicker, flatPicks } from './QuickBarPicker';
import { PersonAvatar } from './PersonAvatar';
import { voiceLeftOn } from './quickbar-voice';
import { isQuickBarOpenMod, isQuickBarVoiceKey, quickBarVoiceKeyLabel } from './quickbar-native';
import { useQuickPeople } from './useQuickPeople';
import { SEND_COUNTDOWN_MS, useQuickTake, type Taken } from './useQuickTake';
import { AttachPictureButton, PictureStrip, usePictureInput } from '@/components/common/PictureStrip';
import { useImageAttachments } from '@/components/common/image-attachments';
import '@/styles/quickbar.css';
import { taskPath } from '@/utils/task-path';
import { MenuCaret } from '@/components/controls';
import { ICON_CROSS } from '@/components/common/Icons';

export interface OpenOptions {
  /** Start listening at once (the key, the magnifier); Cmd-K opens it with the mic as it was left. */
  listen?: boolean | 'as-left';
  /** Open in this mode (Cmd-K on the Notes page opens the notes search). */
  mode?: QuickMode;
}

export interface QuickBarHandle {
  /** The bar was just opened: read the people again and start listening (unless told not to). */
  opened(opts?: OpenOptions): void;
  /** The hotkey was pressed while the bar is open: stop the take, send now, or close. */
  hotkey(): void;
  /** The mic's key (Cmd-Shift-K): turn the mic on or off by hand; no argument switches it. */
  voice(on?: boolean): void;
  /** A screenshot to send with the words (the Mac app's capture). */
  attach(image: QuickImage): void;
  /** A send that never went out comes back into the bar, to fix and send again. */
  restore(person: QuickPerson, text: string, images: QuickImage[]): void;
  /** Close as Esc does: a take still running keeps its words for the next open. */
  close(): void;
}

interface QuickBarProps {
  surface: 'overlay' | 'panel';
  onClose: () => void;
  /** `stay`: the bar was opened again while these words were still being written out, so it stays. */
  onSend: (person: QuickPerson, text: string, images: QuickImage[], stay?: boolean) => void;
  /** Open an app path (a task's chat, a note): the page navigates, the Mac app's panel asks the app. */
  onOpen: (to: string) => void;
  /** The Mac app can take a screenshot of an area (Cmd-Shift-S). */
  onCapture?: () => void;
}

const IGNORE_DROP = {
  onDragOver: (e: React.DragEvent) => e.preventDefault(),
  onDrop: (e: React.DragEvent) => e.preventDefault(),
};

export const QuickBar = forwardRef<QuickBarHandle, QuickBarProps>(function QuickBar({ surface, onClose, onSend, onOpen, onCapture }, ref) {
  const [person, setPerson] = useState<QuickPerson | null>(null);
  // The words wait in the draft store, so a reload, an app restart or the panel's release keeps them.
  const draft = useDraft(draftKey('quickbar'));
  const text = draft.text;
  const setText = draft.setText as (t: string) => void;
  // Pictures as every box for an AI takes them (pasted, dropped, picked), plus the Mac app's capture.
  const pictures = useImageAttachments();
  const images = pictures.images;
  const pictureInput = usePictureInput(pictures);
  const [picking, setPicking] = useState(false);
  // The Tab list's highlight is on a person (Cmd-Enter opens their chat) or on a mode (it starts).
  const [pickOnPerson, setPickOnPerson] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pickedBySpeech, setPickedBySpeech] = useState(false);
  // What the words are for (quickbar-modes.ts); in a mode the box holds a query, never the message.
  const [mode, setMode] = useState<QuickMode>('send');
  // The mode as of now, for calls made in the same tick as a switch (opened() switches, then listens).
  const modeNow = useRef<QuickMode>('send');
  // The message a typed keyword switched away from ("ask the VP ..." + Tab): it comes back on the
  // way back to the message, unless the mode opened something or asked.
  const leftMessage = useRef<string | null>(null);
  // The bar is on screen: a failed people read is tried again only then.
  const onScreen = useRef(false);
  const [query, setQuery] = useState('');
  const resultsRef = useRef<QuickBarResultsHandle | null>(null);
  const asking = useQuickAsk();
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  // The person was chosen by hand (the list, a number key, a put-back), or a take's address was
  // already read from these words: either way no name is read from them again until they are sent
  // or emptied (an edit during the count keeps the person the count names).
  const pickedByHand = useRef(false);
  const addressTaken = useRef(false);
  // A pick by hand changes who the chip names (shownFor reads the ref): this renders it, even when
  // the person picked is the one already held (a typed address showed another).
  const [, setHandPicks] = useState(0);

  const { people, failed: peopleFailed, focusNote, load: loadPeople, stopRetry: stopPeopleRetry } = useQuickPeople(onScreen, setPerson);
  // The mic, the count after a take and the words Enter left on their way (useQuickTake.ts).
  const take = useQuickTake({
    boxRef,
    text,
    setText,
    hasPictures: images.length > 0,
    inSend: () => modeNow.current === 'send',
    toSend: () => enterMode('send'),
    onScreen: () => onScreen.current,
    address: (value) => takeAddress(value),
    onNewMessage: () => { addressTaken.current = false; },
    send: (taken, stay) => send(taken, stay),
    setNotice,
  });
  const { stt, recording, voiceOff, countdownAt, stopCount, finishing, takeDue, startTake, finishTake, switchVoice, micOn, sendNow } = take;

  const sections = useMemo(() => sectionPeople(people, readRecents()), [people]);
  const picks = useMemo(() => flatPicks(sections), [sections]);

  /** The words as they will go: a name said first picks that person and leaves the words. */
  const addressed = useLeanCallback((words: string): Taken => {
    const hit = addresseeOf(words, people);
    if (!hit) return { to: person, words };
    return { to: hit.person, words: hit.rest };
  }, [people, person]);

  /**
   * Who the chip names, as the send will pick: a name typed first, unless the person was chosen by
   * hand or the address was already read (then the words are only words, as `send` reads them).
   */
  const shownFor = useLeanCallback((words: string): QuickPerson | null => {
    if (pickedByHand.current || addressTaken.current) return person;
    return addressed(words).to ?? person;
  }, [addressed, person]);

  /** A take ended: who its words go to. The chip shows that person, and the box the words without the name. */
  const takeAddress = useLeanCallback((value: string): Taken => {
    // A person picked by hand stays: words that start like a name are only words then.
    const hit = pickedByHand.current || addressTaken.current ? null : addresseeOf(value, people);
    if (hit) {
      // The address picked the person; the words go without it.
      if (hit.person.id !== person?.id) setPickedBySpeech(true);
      setPerson(hit.person);
      setText(hit.rest);
    }
    // Read once: the send after the count must not take a second name from what is left.
    addressTaken.current = true;
    return hit ? { to: hit.person, words: hit.rest } : { to: person, words: value };
  }, [people, person]);

  /**
   * Send the box's words. `taken` is what a take that just ended worked out (its person and the
   * words without the address), passed straight in: its state is not rendered yet when Enter
   * pressed during the take sends at once.
   */
  const send = useLeanCallback((taken?: Taken, stay = false) => {
    stopCount();
    const parse = !taken && !pickedByHand.current && !addressTaken.current;
    const { to, words } = taken ?? (parse ? addressed(text) : { to: person, words: text });
    const trimmed = words.trim();
    if (!trimmed && images.length === 0) { setNotice('Nothing to send yet.'); return; }
    const target = to ?? { id: '', title: 'CEO', kind: 'ceo', project: '', state: '', stateLabel: '', line: '', needs: 0 } as QuickPerson;
    if (!stay) {
      onScreen.current = false;
      stopPeopleRetry();
    }
    onSend(target, trimmed, images, stay);
    take.sent();
    // The words sent, whatever this render shows: the store's copy goes with them.
    draft.clear();
    pickedByHand.current = false;
    addressTaken.current = false;
    pictures.clear();
    setNotice(null);
    setPickedBySpeech(false);
    setPerson(target.id ? target : person);
  }, [text, images, addressed, onSend, person, draft]);

  /** The bar goes away (closed, sent, or a result opened): it reads nothing again until it opens. */
  const leave = useLeanCallback(() => {
    onScreen.current = false;
    take.dropNext();
    stopPeopleRetry();
    onClose();
  }, [onClose]);

  const close = useLeanCallback(() => {
    take.park();
    setPicking(false);
    leave();
  }, [leave]);

  /**
   * Switch what the words are for. `typed`: the keyword was typed into the message box (Tab on
   * "task tile"), so it leaves the box; a message waiting there otherwise stays for when the bar
   * comes back to it.
   */
  const enterMode = useLeanCallback((next: QuickMode, words = '', typed = false) => {
    stopCount();
    setPicking(false);
    setNotice(null);
    if (next !== 'send') {
      take.drop();
      if (typed) { leftMessage.current = text; setText(''); }
    } else if (leftMessage.current !== null) {
      // Back without opening or asking anything: the message typed before the switch comes back.
      if (!text.trim()) setText(leftMessage.current);
      leftMessage.current = null;
    }
    if (next !== 'ask') asking.reset();
    modeNow.current = next;
    setMode(next);
    setQuery(next === 'send' ? '' : words);
    requestAnimationFrame(() => boxRef.current?.focus({ preventScroll: true }));
  }, [asking, text]);

  const openResult = useLeanCallback((result: QuickResult) => {
    leftMessage.current = null;
    onOpen(result.to);
    enterMode('send');
    leave();
  }, [onOpen, enterMode, leave]);

  /**
   * Cmd-Enter: open the chat of who the words go to, a task, a VP or the CEO, instead of sending
   * (2026-12-16, the user: "what if u want to open this task ... how about command enter and open
   * that task?"). Nothing is sent: the words stay in the bar for its next open, as Esc keeps them.
   */
  const openChatOf = useLeanCallback((p: QuickPerson | null) => {
    setPicking(false);
    onOpen(p?.id ? taskPath(p.id) : '/');
    // Words already on their way from an Enter keep going: the bar only leaves, as Enter would.
    if (take.sending()) leave();
    else close();
  }, [onOpen, close, leave, take]);

  /** A send that never went out comes back into the box, to fix and send again. */
  const restoreWords = useLeanCallback((to: QuickPerson, words: string, shots: QuickImage[], shown = true) => {
    // The host shows the bar for them (a put-back that waited may find it closed again: then they
    // only wait in the box for the next open).
    if (shown) onScreen.current = true;
    // Words sent with Enter are still being written out: they go first, alone, and these come
    // into the box after them, for the person's own Enter. Else they come back as they were sent.
    if (take.replacedBy((stillShown) => restoreWords(to, words, shots, stillShown))) return;
    if (shown) loadPeople();
    setPicking(false);
    pickedByHand.current = true;
    setPerson(to);
    setText(words);
    pictures.set(shots.map((shot) => ({ name: 'screenshot.png', ...shot })));
    setNotice('Put back. Press Enter to send it again.');
    requestAnimationFrame(() => boxRef.current?.focus({ preventScroll: true }));
  }, []);

  useImperativeHandle(ref, () => ({
    opened: (opts = {}) => {
      onScreen.current = true;
      leftMessage.current = null;
      stopCount();
      loadPeople();
      setPicking(false);
      // Words on their way from an Enter keep the person they were sent to, a box still empty too.
      const fresh = !text.trim() && !take.sending();
      setPerson((cur) => (fresh ? startingPerson(people, readRecents(), readChosen()) ?? cur : cur));
      // An empty box is a new message: its first words may name who gets it again.
      if (fresh) { pickedByHand.current = false; addressTaken.current = false; }
      enterMode(opts.mode ?? 'send');
      boxRef.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => boxRef.current?.focus({ preventScroll: true }));
      const listen = opts.listen === 'as-left' ? voiceLeftOn() : opts.listen ?? true;
      if (listen && !opts.mode) startTake();
    },
    voice: (on) => switchVoice(on ?? !micOn()),
    hotkey: () => {
      if (recording) { void finishTake(); return; }
      if (countdownAt !== null) { stopCount(); sendNow(); return; }
      if (!text.trim() && images.length === 0) { leave(); return; }
      startTake();
    },
    // Words sent with Enter and still being written out go as they were said: no picture joins them.
    attach: (image) => { if (!take.sending()) pictures.set([...pictures.images, { ...image, name: 'screenshot.png' }]); },
    restore: restoreWords,
    close: () => close(),
  }), [close, stopCount, loadPeople, startTake, finishTake, recording, countdownAt, sendNow, text, images, leave, people, switchVoice, micOn, restoreWords, enterMode]);


  /** A person chosen by hand (the list, a number key, Shift-Tab; null is the CEO when the list did not load): kept for the next open. */
  const pick = useLeanCallback((p: QuickPerson | null) => {
    pickedByHand.current = true;
    rememberChoice(p ?? { id: '', title: 'CEO', kind: 'ceo' });
    setHandPicks((n) => n + 1);
    setPerson(p);
    setPickedBySpeech(false);
    setPicking(false);
    requestAnimationFrame(() => boxRef.current?.focus({ preventScroll: true }));
  }, []);

  // A keyword switches only typed words: a take still running or being written out is a message.
  const typedMode = mode === 'send' && !recording && !stt.isTranscribing ? matchMode(text) : null;

  const onKeyDown = useLeanCallback((e: React.KeyboardEvent) => {
    // A key that belongs to an input method (its confirming Enter, its Esc; Safari reports keyCode 229) is never the bar's.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey;
    if (isQuickBarVoiceKey(e)) { e.preventDefault(); e.stopPropagation(); switchVoice(!micOn()); return; }
    // Words sent with Enter and still being written out go as they were said: nobody else is picked
    // for them and no picture joins them.
    if (take.sending() && (e.key === 'Tab' || (mod && (/^[1-9]$/.test(e.key) || (e.shiftKey && /^s$/i.test(e.key)))))) { e.preventDefault(); return; }
    if (mode === 'send' && mod && /^[1-9]$/.test(e.key)) {
      const p = picks[Number(e.key) - 1];
      if (p) { e.preventDefault(); stopCount(); pick(p); }
      return;
    }
    if (mod && e.shiftKey && (e.key === 's' || e.key === 'S') && onCapture) { e.preventDefault(); stopCount(); onCapture(); return; }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (picking) { setPicking(false); boxRef.current?.focus(); return; }
      // During a take Esc only stops listening: the words stay in the box, nothing is sent.
      if (recording) { switchVoice(false); return; }
      if (countdownAt !== null) { stopCount(); setNotice('Not sent. Edit the words, then press Enter.'); return; }
      if (mode !== 'send') { enterMode('send'); return; }
      close();
      return;
    }
    if (picking) return;
    if (mode === 'tasks' || mode === 'notes') {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); resultsRef.current?.move(e.key === 'ArrowDown' ? 1 : -1); return; }
      if (e.key === 'Enter') { e.preventDefault(); const hit = resultsRef.current?.chosen(); if (hit) openResult(hit); return; }
    }
    if (mode !== 'send') {
      if (e.key === 'Tab') { e.preventDefault(); return; }
      // Backspace past the query clears it on purpose: back to an empty message.
      if (e.key === 'Backspace' && !query) { e.preventDefault(); leftMessage.current = null; enterMode('send'); return; }
      if (mode === 'ask' && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (query.trim()) { leftMessage.current = null; asking.ask(query.trim()); setQuery(''); }
      }
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      stopCount();
      // A keyword typed first ("task tile") switches to its mode; else Tab is who gets the words.
      if (typedMode && !e.shiftKey) { enterMode(typedMode.mode.id, typedMode.rest, true); return; }
      // Shift-Tab is the quick way to the CEO, and from the CEO back to the one chosen before
      // (2026-11-22, the user: "there should be a way to quickly select CEO ... like shift tab").
      if (e.shiftKey) {
        const to = quickSwitchTarget(shownFor(text), picks, readRecents(), readChosen());
        if (to !== undefined) { pick(to); return; }
      }
      setPicking(true);
      return;
    }
    if (e.key === 'Enter' && isQuickBarOpenMod(e) && !e.shiftKey) {
      e.preventDefault();
      openChatOf(shownFor(text));
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (stt.micOpening && !stt.isRecording) {
        // The mic is not open yet: nothing was said. Cancel the start; typed words go now.
        stt.toggleRecording();
        // The count stops at the press here too: its end asks the same gate, and would cancel
        // a wait this send is in.
        if (text.trim() || images.length > 0) { stopCount(); sendNow(); }
        else leave();
        return;
      }
      // Already on their way from an Enter before: the bar only leaves again.
      if (take.sending()) { setPicking(false); leave(); return; }
      if (recording || stt.isTranscribing) {
        // The bar leaves now; the last words are written out and sent from here, out of sight.
        take.sendWhenWritten();
        setPicking(false);
        leave();
        return;
      }
      // Words of the message that are still on their way to the text drawn here go with it:
      // the send waits for them (useQuickTake's sendNow). The count stops at the press.
      stopCount();
      sendNow();
      return;
    }
    // Any other key during the count is an edit: the words wait for Enter.
    if (countdownAt !== null && !['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) stopCount();
  }, [picks, pick, picking, countdownAt, close, recording, stt, finishTake, sendNow, stopCount, onCapture, mode, query, typedMode, enterMode, openResult, asking, leave, text, images, shownFor, switchVoice, openChatOf, onOpen]);

  // The box grows with the words, up to five lines.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  const shown = shownFor(text);
  const spec = modeSpec(mode);
  const value = mode === 'send' ? text : query;
  // Who Shift-Tab goes to, named in the foot; read fresh each render, as the key reads it (the other
  // surface, the Mac panel or the in-app bar, may have chosen since).
  const switchTo = quickSwitchTarget(shown, picks, readRecents(), readChosen());
  // Idle, the box says Tab is there: what else the bar does is never a hidden key (2026-11-20).
  const phone = usePhoneLayout();
  // A phone's one-line bar cut the longer hint: there it says only what typing does.
  const findHint = phone ? '' : ', or find tasks and notes';
  const placeholder = spec ? spec.placeholder : recording ? 'Speak now…' : voiceOff ? `Send a message${findHint}` : `Speak or type a message${findHint}`;

  return (
  <div
    className={`${surface === 'panel' ? 'qb-bar qb-bar-panel' : 'qb-bar'}${pictureInput.dragOver ? ' qb-drag-over' : ''}`}
    role="dialog"
    aria-label="Quick bar"
    data-recording={recording ? 'true' : 'false'}
    data-mode={mode}
    onKeyDown={onKeyDown}
    // Words on their way take no picture, and a file dropped on them must not open in the window instead.
    {...(mode === 'send' ? (finishing ? IGNORE_DROP : pictureInput.dropProps) : {})}
  >
    <div className="qb-row">
      <button
        type="button"
        data-choice-exempt="its name says what a press does (Start / Stop listening); the class draws the live mic"
        className={`qb-mic${recording || takeDue ? ' qb-mic-on' : ''}${voiceOff ? ' qb-mic-off' : ''}`}
        aria-label={recording || takeDue ? 'Stop listening' : 'Start listening'}
        // The mic's key is named here, on the mic: the foot has no room for it beside Shift-Tab's name.
        title={voiceOff ? 'Voice input is not set up (Settings, Voice)' : recording ? 'Stop listening (Esc)' : takeDue ? `Stop listening (${quickBarVoiceKeyLabel()})` : `Speak (${quickBarVoiceKeyLabel()})`}
        // During a take the button says "done speaking", as it always did (the words count down to the
        // send): like any send it leaves the switch alone. Idle, it turns the mic on; before a take
        // that is about to start, it turns it off.
        onClick={() => (recording ? void finishTake() : switchVoice(!takeDue))}
        disabled={(voiceOff || mode !== 'send') && !recording}
      >
        <MicGlyph level={recording ? stt.level : 0} />
      </button>
      {spec ? (
        <button type="button" className={`qb-to qb-mode-chip qb-mode-${mode}`} onClick={() => enterMode('send')} aria-label={`${spec.chip}. Back to the message`} title="Back to the message (Esc)">
          <span className="qb-to-name">{spec.chip}</span>
          <span className="qb-mode-x" aria-hidden="true">{ICON_CROSS}</span>
        </button>
      ) : (
        <button
          type="button"
          className={`qb-to${pickedBySpeech ? ' qb-to-heard' : ''}`}
          // A Cmd-click opens the chat of who it names, as Cmd-Enter does (the Tab list's rows do the same).
          onClick={(e) => { if (isQuickBarOpenMod(e)) { openChatOf(shown); return; } if (take.sending()) return; stopCount(); setPicking((v) => !v); }}
          aria-label={`To ${shown?.title ?? 'CEO'}. Change`}
          title={switchTo === undefined ? 'Change who gets it (Tab)' : `Change who gets it (Tab). Shift-Tab: ${switchTo?.title ?? 'CEO'}`}
          aria-haspopup="dialog"
          aria-disabled={finishing || undefined}
          aria-expanded={picking}
        >
          {shown && <PersonAvatar person={shown} size={20} />}
          <span className="qb-to-name">{shown?.title ?? 'CEO'}</span>
          <MenuCaret className="qb-to-caret" />
        </button>
      )}
      <textarea
        ref={boxRef}
        className="qb-text"
        data-draft-key={draft.key ?? undefined}
        rows={1}
        value={value}
        placeholder={placeholder}
        aria-label={spec ? spec.action : 'Message'}
        // Words sent with Enter and still being written out: they go as said, nothing is typed into them.
        readOnly={finishing && mode === 'send'}
        onChange={(e) => {
          if (mode !== 'send') { setQuery(e.target.value); return; }
          setText(e.target.value);
          setNotice(null);
          if (!e.target.value.trim()) addressTaken.current = false;
        }}
        onPaste={mode === 'send' && !finishing ? pictureInput.onPaste : undefined}
        spellCheck={false}
      />
      {recording ? <Waveform level={stt.level} /> : mode === 'send' && !finishing && <AttachPictureButton pictures={pictures} className="qb-attach" testId="qb-attach" />}
    </div>
    {mode === 'send' && <PictureStrip pictures={pictures} className="qb-shots" testId="qb-pictures" />}
    {countdownAt !== null && <div key={countdownAt} className="qb-count" style={{ animationDuration: `${SEND_COUNTDOWN_MS}ms` }} />}
    {picking && (
      <QuickBarPicker
        sections={sections}
        current={shown}
        onPick={pick}
        onOpenPerson={openChatOf}
        onCursorKind={setPickOnPerson}
        onClose={() => { setPicking(false); boxRef.current?.focus(); }}
        modes={MODES}
        // During a take the words are a message: Enter still picks who gets them.
        startOnPeople={recording || stt.isTranscribing}
        focusNote={focusNote}
        // The words in the box become the search or the question; Esc brings them back.
        onMode={(next) => { const words = text.trim(); enterMode(next, words, words.length > 0); }}
      />
    )}
    {(mode === 'tasks' || mode === 'notes') && <QuickBarResults ref={resultsRef} mode={mode} query={query} onOpen={openResult} />}
    {mode === 'ask' && <QuickBarAsk turns={asking.turns} onTask={(taskId) => openResult({ key: taskId, title: '', sub: '', to: taskPath(taskId) })} />}
    <QuickBarFoot
      mode={mode}
      recording={recording}
      transcribing={stt.isTranscribing}
      micLive={stt.micLive}
      counting={countdownAt !== null}
      to={shown}
      note={notice ?? take.note}
      onCloseNote={notice ? () => setNotice(null) : take.closeNote}
      peopleFailed={peopleFailed}
      onRetryPeople={loadPeople}
      switchTo={switchTo}
      typedMode={typedMode}
      // The Tab list shows the modes itself: no second row of them under it.
      empty={!text.trim() && !picking}
      onMode={(next) => enterMode(next)}
      canCapture={!!onCapture}
      finishing={finishing}
      picking={picking}
      pickOnPerson={pickOnPerson}
    />
  </div>
);
});

