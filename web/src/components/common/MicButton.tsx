/**
 * Microphone button for speech-to-text input.
 *
 * States: idle (gray) → recording (red pulse) → transcribing (spinner)
 * After transcription, a small ▾ chevron badge appears on the mic button.
 * Clicking it opens a dropdown with: retry models, vocabulary, copy audio path.
 */

import { useState, useRef, useEffect, useCallback, useContext, useId } from 'react';
import { MicSeatsContext, type MicSeat } from '@/voice/mic-seats';
import { holdDictationAt } from '@/utils/dictation-live';
import { MicPopover, ownsMicControl } from '@/components/common/MicPopover';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { useSpeechToText, type HandedClip } from '@/hooks/useSpeechToText';
import { SttDiffModal } from '@/components/common/SttDiffModal';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { useSttStatus, sttBlocksMic } from '@/hooks/useSttStatus';
import { fetchSttDetection, fetchVocab, addVocabWord, fetchRecordings, retranscribeRecording, MODEL_CATALOG, type GgmlModel, type VoiceRecording } from '@/api/stt';
import { registerVoiceInsertTarget } from '@/utils/voice-status';
import { log } from '@/utils/log';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import { KEEP_SELECTION_ATTR } from '@/utils/selection-guard';
import { releasePageSelection } from '@/utils/selection-release';
import { notifyDictationActivity, type DictationControl } from '@/hooks/useSendAfterDictation';
import { DisclosureChevron, MenuCaret } from '@/components/controls';
import { ICON_PLUS, ICON_COPY, ICON_MORE } from './Icons';
import { MIC_GLYPH } from './mic-glyph';
import { NoticeClose } from './NoticeClose';
import { lineStart, pointInTime } from '@/utils/time';

/** How long the mic may take to send its first sound before the button says so in words. */
const SLOW_START_HINT_MS = 700;

export interface MicControl extends DictationControl {
  discard: () => void;
  /** Take the running clip off the mic, before its words are ready (useSpeechToText handOff). */
  handOff: () => Promise<HandedClip | null>;
  /** Whether something was said in the take that runs. */
  heard: () => boolean;
}

interface MicButtonProps {
  /** Called with transcribed text */
  onTranscribe: (text: string) => void;
  /**
   * Opt in to live drafting: called with the running transcription of what has
   * been said so far, every ~2s while recording. Each call REPLACES the text of
   * the previous one, and the final onTranscribe replaces it too, so the words
   * appear in the caller's text box as the user speaks. Omit for final-only.
   */
  onDraft?: (text: string) => void;
  /**
   * When the user stops mid-sentence the draft is handed to onTranscribe straight
   * away so it is usable, and this is called with the authoritative text a moment
   * later. Apply it only if `provisional` is still sitting there untouched, and
   * return true when the box now holds `finalText` in its place.
   */
  onRefine?: (finalText: string, provisional: string) => boolean | void;
  /** The engine's final text for a stored recording, with its id (useSpeechToText onTake). */
  onTake?: (recordingId: string, text: string) => void;
  /**
   * Receives the composer's handle on this mic: `discard` stops and throws the
   * audio away (the user switched the box to another target), and `busy` /
   * `finish` let a Send wait for the words (useSendAfterDictation).
   */
  controlRef?: React.MutableRefObject<MicControl | null>;
  /** ISO 639-1 language hint */
  language?: string;
  /** Disable the button */
  disabled?: boolean;
  /** Button size */
  size?: 'sm' | 'md';
  /** The box this mic writes into: the Voice panel's Insert follows it only
   *  once the user focuses it (voice-status.ts). Omitted: the target on mount. */
  insertBox?: () => Element | null;
  /** Recording and transcribing are both over (with words or without: a failure too). */
  onSettled?: () => void;
}

// How long the chevron stays after a SUCCESSFUL transcription. After a failure
// (or empty result) the chevron persists until the next recording — it's the
// recovery entry point, hiding it would strand the user.
const RETRY_DISMISS_MS = 10_000;

/**
 * Live mic waveform shown while recording. Five columns whose heights track
 * the input level (0..1) with fixed per-column weights so it reads as a voice
 * meter. A near-flat waveform = the mic isn't picking up sound (the user's cue
 * that something's wrong, before the auto-silence error fires).
 */
function MicWaveform({ level }: { level: number }) {
  const weights = [0.45, 0.75, 1, 0.7, 0.4];
  return (
    <span className="mic-waveform" aria-hidden="true">
      {weights.map((w, i) => {
        // Idle floor so columns are always faintly visible; scale up with level. Each column is the
        // meter's full height, scaled: a transform the compositor runs, never a layout per frame.
        const h = 3 + Math.min(1, level * w) * 15;
        return <span key={i} className="mic-waveform-bar" style={{ transform: `scaleY(${(h / 18).toFixed(3)})` }} />;
      })}
    </span>
  );
}

export function MicButton({ onTranscribe, onDraft, onRefine, onTake, controlRef, language, disabled, size = 'md', insertBox, onSettled }: MicButtonProps) {
  const popupOwner = useId();
  /**
   * Did this recording deliver a FINAL text? Tracked because the mic now KEEPS the
   * user's selection (see the mousedown note below), and something has to release it
   * when the recording ends without one. The final write is what normally releases
   * it: it focuses the composer and the browser collapses the selection. Live drafts
   * do not count — a draft changes the composer's text and deliberately never takes
   * focus, so the selection outlives every draft by design, and a recording whose
   * drafts landed but whose final text never did still has to give it back.
   *
   * These three refs are that bookkeeping, per press:
   *  · `delivered` — a final transcript (or its refinement) reached the consumer;
   *  · `armed` — a press started a recording (so a dropdown insert, which delivers
   *    text without a press, never triggers the release);
   *  · `sawLive` — the recorder (or its transcribe step) actually ran, so the release
   *    check cannot fire in the frame between the press and `isRecording` turning
   *    true, which would clear the very selection this whole change exists to keep.
   */
  const delivered = useRef(false);
  const armed = useRef(false);
  const sawLive = useRef(false);
  const sttOptions: Parameters<typeof useSpeechToText>[0] = {
    onTranscribe: (text) => { delivered.current = true; onTranscribe(text); },
    ...(onDraft ? { onDraft } : {}),
    ...(onRefine
      ? { onRefine: (final: string, provisional: string) => { delivered.current = true; return onRefine(final, provisional); } }
      : {}),
    ...(onTake ? { onTake } : {}),
    ...(language ? { language } : {}),
  };
  const { isSupported, isRecording, isTranscribing, error, toggleRecording, retryWithModel, retryLast, lastDebugPath, hasLastRecording, level, micLive, micOpening, silenceWarning, draftNotice, discardRecording, finishRecording, handOff, isBusy, isOpen, heard, sure } = useSpeechToText(sttOptions);
  // The final words (if any) are delivered before transcribing turns false, so a
  // box that listens here knows no more text is coming for this recording.
  const busyNow = isRecording || isTranscribing;
  const wasBusy = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  useEffect(() => {
    notifyDictationActivity();
    if (busyNow) { wasBusy.current = true; return; }
    if (wasBusy.current) { wasBusy.current = false; onSettledRef.current?.(); }
  }, [busyNow]);

  /**
   * A recording that ends without text must give the selection back.
   *
   * Four ordinary ways that happens: microphone permission denied, no sound
   * detected, an empty transcription, a failed POST. In every one of them nothing
   * ever writes into the composer, so nothing collapses the selection — and a
   * selection lingering inside a STREAMING reply keeps that reply's html frozen
   * (`useSelectionFrozen`) and auto-scroll paused, which reads as "the answer stopped
   * mid-sentence" with no visible cause. Before the mic opted out of the instant
   * clear, the press itself ended that; now this does, and only in the case where the
   * user got nothing for it.
   */
  useEffect(() => {
    if (isRecording || isTranscribing) { sawLive.current = true; return; }
    if (!armed.current || !(sawLive.current || error)) return;
    armed.current = false;
    sawLive.current = false;
    if (delivered.current) return;
    log.info('stt', 'recording ended with no text — releasing the selection it was holding');
    // Not the caret of a box being typed in: releasePageSelection leaves that where it is.
    releasePageSelection();
  }, [isRecording, isTranscribing, error]);
  // Hand the parent a stable way to abandon a live recording.
  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = { discard: discardRecording, finish: finishRecording, busy: isBusy, handOff, heard };
    return () => { controlRef.current = null; };
  }, [controlRef, discardRecording, finishRecording, handOff, heard, isBusy]);
  // A view that works its fields' mics by keys of its own (voice/mic-seats.ts).
  const seats = useContext(MicSeatsContext);
  useEffect(() => {
    if (!seats) return undefined;
    const button = () => wrapperRef.current?.querySelector<HTMLElement>('.mic-btn');
    // As his finger does it: the box hears of a take by the press (BoxMic).
    const toggle = () => { button()?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); button()?.click(); };
    const seat: MicSeat = { el: () => wrapperRef.current, busy: isBusy, open: isOpen, heard, sure, toggle, discard: () => { if (isBusy()) discardRecording(true); else if (isOpen()) void toggleRecording(); }, finish: () => finishRecording(!sure()) };
    seats.add(seat);
    return () => { seats.delete(seat); };
  }, [seats, isBusy, isOpen, heard, sure, discardRecording, finishRecording, toggleRecording]);
  const sttStatus = useSttStatus();
  const navigate = useStableNavigate();

  // Dropdown state
  const [showChevron, setShowChevron] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [downloadedModels, setDownloadedModels] = useState<GgmlModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  // Vocab state
  const [vocabWords, setVocabWords] = useState<string[]>([]);
  // The word being added is kept as a draft (one vocabulary, so one key) until it is added.
  const vocabDraft = useDraft(draftKey('stt-vocab', 'new'));
  const vocabInput = vocabDraft.text;
  const setVocabInput = vocabDraft.setText;
  const [vocabStatus, setVocabStatus] = useState<string | null>(null);
  const vocabInputRef = useRef<HTMLInputElement>(null);
  // Voice history (server-side recordings — survives lost responses)
  const [recordings, setRecordings] = useState<VoiceRecording[]>([]);
  const [retranscribingId, setRetranscribingId] = useState<string | null>(null);
  // Expanded history item: shows BOTH engines' full text + latency side by side
  // (the A/B comparison view). The most recent recording auto-expands on open.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Recording open in the full-size diff popup (null = closed)
  const [diffRec, setDiffRec] = useState<VoiceRecording | null>(null);
  // Per-recording "⋯" menu holding the row actions (Diff / Insert / Redo)
  const [actionMenuId, setActionMenuId] = useState<string | null>(null);

  const dismissTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // From his press on the key (the mic still opening) while it records and until its last words
  // arrived, the page knows a dictation runs here (dictation-live.ts): a list holding this key's
  // field counts it as typing (components/org/shows-new-at-top.ts).
  const dictating = busyNow || micOpening;
  useEffect(() => (dictating ? holdDictationAt(() => wrapperRef.current) : undefined), [dictating]);

  // A mic that is slow to open (a Bluetooth headset, up to 2 s) says so in words:
  // the grey ring alone does not tell a first-time user to wait. A mic that opens
  // at once (well under this delay) never shows it, so the bubble does not flash.
  // From the press: the browser opening the mic, then the mic sending nothing yet.
  const starting = (micOpening || (isRecording && !micLive)) && !silenceWarning;
  const [slowStart, setSlowStart] = useState(false);
  useEffect(() => {
    if (!starting) { setSlowStart(false); return; }
    const t = setTimeout(() => setSlowStart(true), SLOW_START_HINT_MS);
    return () => clearTimeout(t);
  }, [starting]);

  // Error bubble dismissal — re-arm whenever a new error arrives.
  const [errorDismissed, setErrorDismissed] = useState(false);
  useEffect(() => { setErrorDismissed(false); }, [error]);
  // Hidden while the history menu is open: it opens in the same spot, and the
  // menu is the fuller recovery surface (Redo, Insert) for the same clip.
  const showErrorBubble = !!error && !isRecording && !isTranscribing && !errorDismissed && !dropdownOpen;

  // Register this input as the sidebar Voice panel's insert target. Last mount
  // wins (the composer the user is looking at); onTranscribe already knows how
  // to insert at the caret of its own textarea.
  const onTranscribeStable = useRef(onTranscribe);
  onTranscribeStable.current = onTranscribe;
  const insertBoxRef = useRef(insertBox);
  insertBoxRef.current = insertBox;
  useEffect(() => registerVoiceInsertTarget(
    (text) => onTranscribeStable.current(text),
    insertBoxRef.current ? () => insertBoxRef.current?.() ?? null : undefined,
  ), []);

  // Show chevron after transcription completes. On success it auto-dismisses;
  // on failure/empty (error set) it STAYS — it's the recovery entry point.
  const wasTranscribing = useRef(false);
  useEffect(() => {
    if (isTranscribing) {
      wasTranscribing.current = true;
    } else if (wasTranscribing.current) {
      wasTranscribing.current = false;
      if (hasLastRecording) {
        setShowChevron(true);
        clearTimeout(dismissTimer.current);
        if (!error) {
          dismissTimer.current = setTimeout(() => {
            setShowChevron(false);
            setDropdownOpen(false);
          }, RETRY_DISMISS_MS);
        }
      }
    }
  }, [isTranscribing, hasLastRecording, error]);

  // Hide on new recording
  useEffect(() => {
    if (isRecording) {
      setShowChevron(false);
      setDropdownOpen(false);
      clearTimeout(dismissTimer.current);
    }
  }, [isRecording]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!dropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !ownsMicControl(wrapperRef.current.parentElement, e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [dropdownOpen]);

  useEffect(() => () => clearTimeout(dismissTimer.current), []);

  // Close the per-row action menu on outside click or when the dropdown closes.
  useEffect(() => {
    if (!dropdownOpen) setActionMenuId(null);
  }, [dropdownOpen]);
  useEffect(() => {
    if (!actionMenuId) return;
    const handler = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.('.mic-history-actions')) setActionMenuId(null);
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActionMenuId(null);
    };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [actionMenuId]);

  const handleChevronClick = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    const opening = !dropdownOpen;
    setDropdownOpen(opening);
    if (!opening) return;

    setVocabStatus(null);
    // Fetch models + vocab in parallel on open
    const promises: Promise<void>[] = [];
    if (downloadedModels.length === 0 && !modelsLoading) {
      setModelsLoading(true);
      promises.push(
        fetchSttDetection()
          .then(det => setDownloadedModels(det.models))
          .catch(err => log.error('stt', `Failed to fetch models: ${err}`))
          .finally(() => setModelsLoading(false))
      );
    }
    promises.push(
      fetchVocab()
        .then(res => setVocabWords(res.words))
        .catch(() => {})
    );
    promises.push(
      fetchRecordings(8)
        .then(res => {
          setRecordings(res.recordings);
          // Auto-expand the most recent recording — the comparison the user
          // opened this panel to see.
          setExpandedId(res.recordings[0]?.id ?? null);
        })
        .catch(() => {})
    );
    await Promise.all(promises);
  }, [dropdownOpen, downloadedModels.length, modelsLoading]);

  // While the dropdown or diff popup is open, poll briefly so the shadow
  // engine's result (which lands a few seconds after the primary) appears
  // without reopening.
  useEffect(() => {
    if (!dropdownOpen && !diffRec) return;
    let ticks = 0;
    const timer = setInterval(() => {
      if (++ticks > 10) { clearInterval(timer); return; } // ~30s then stop
      fetchRecordings(8).then(res => setRecordings(res.recordings)).catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [dropdownOpen, !!diffRec]);

  // Keep an open diff popup in sync with refreshed recordings (its shadow
  // result may arrive while it's on screen).
  useEffect(() => {
    if (!diffRec) return;
    const fresh = recordings.find(r => r.id === diffRec.id);
    if (fresh && fresh !== diffRec) setDiffRec(fresh);
  }, [recordings, diffRec]);

  // Re-transcribe a stored recording server-side and insert the text.
  const handleRecordingRetry = useCallback(async (rec: VoiceRecording) => {
    setRetranscribingId(rec.id);
    try {
      const result = await retranscribeRecording(rec.id, language);
      if (result.text) {
        onTranscribe(result.text);
        setDropdownOpen(false);
        log.info('stt', `Recovered recording ${rec.id}: "${result.text.slice(0, 50)}"`);
      }
      // Refresh list so the item now shows its text
      fetchRecordings(8).then(res => setRecordings(res.recordings)).catch(() => {});
    } catch (err) {
      log.error('stt', `Recording retry failed: ${err}`);
    } finally {
      setRetranscribingId(null);
    }
  }, [language, onTranscribe]);

  // Insert a recording's text — primary or shadow, whichever the user picked.
  const handleTextInsert = useCallback((text?: string) => {
    if (text) {
      onTranscribe(text);
      setDropdownOpen(false);
    }
  }, [onTranscribe]);

  const handleRetryModel = useCallback(async (modelName: string) => {
    setDropdownOpen(false);
    clearTimeout(dismissTimer.current);
    await retryWithModel(modelName);
    dismissTimer.current = setTimeout(() => setShowChevron(false), RETRY_DISMISS_MS);
  }, [retryWithModel]);

  const handleCopyPath = useCallback(() => {
    if (lastDebugPath) {
      navigator.clipboard.writeText(lastDebugPath).catch(() => {});
      log.info('stt', `Copied debug audio path: ${lastDebugPath}`);
    }
    setDropdownOpen(false);
  }, [lastDebugPath]);

  const handleAddVocab = useCallback(async () => {
    const w = vocabInput.trim();
    if (!w) return;
    // Check client-side duplicate
    if (vocabWords.some(v => v.toLowerCase() === w.toLowerCase())) {
      setVocabStatus(`"${w}" already exists`);
      vocabDraft.clear();
      setTimeout(() => setVocabStatus(null), 2000);
      return;
    }
    const sentKey = vocabDraft.key;
    try {
      const res = await addVocabWord(w);
      if (res.added) {
        setVocabWords(prev => [...prev, w]);
        setVocabStatus(`Added "${w}"`);
      } else {
        setVocabStatus(`"${w}" already exists`);
      }
      vocabDraft.clear(sentKey);
      setTimeout(() => setVocabStatus(null), 2000);
    } catch (err) {
      setVocabStatus(`Error: ${err}`);
    }
  }, [vocabInput, vocabWords, vocabDraft]);

  if (!isSupported) return null;

  // A live recording (or its transcription) is never "unavailable": the status is
  // a periodic server read, and a blip in it while the user talks must not dim the
  // button, swap its title, or turn the stop click into a jump to Settings.
  const sttUnavailable = sttBlocksMic(sttStatus, isRecording || isTranscribing);
  // Never grey out for "not configured" — a disabled button with a hover-only tooltip is
  // undiscoverable (first-run users think voice input doesn't exist). Keep it clickable
  // and route the click to Settings → Voice instead.
  const isDisabled = disabled || isTranscribing;

  const btnClass = [
    'btn mic-btn',
    size === 'sm' && 'mic-btn-sm',
    sttUnavailable && 'mic-unconfigured',
    isRecording && 'mic-recording',
    // Recording, but the mic has not sent sound yet: not red until it hears.
    starting && 'mic-starting',
    isRecording && silenceWarning && 'mic-recording-silent',
    isTranscribing && 'mic-transcribing',
  ].filter(Boolean).join(' ');

  // Unconfigured: the click lands on the one-button setup, so say that, not the
  // server's "No STT engine configured". Configured but broken: name the problem.
  // The server installing its own voice model is neither: say how far along it is.
  const installing = sttStatus.setup?.state === 'installing';
  const title = sttUnavailable
    ? installing
      ? `Installing the voice model${sttStatus.setup?.percent !== undefined ? ` (${sttStatus.setup.percent}%)` : ''}`
      : sttStatus.isConfigured ? `Dictation is not ready: ${sttStatus.error ?? 'engine not available'}. Click to fix it.` : 'Set up dictation'
    : error
      ? `Error: ${error}`
      : isTranscribing
        ? 'Transcribing…'
        : isRecording
          ? (silenceWarning ?? (micLive ? 'Stop recording' : 'Starting the microphone: speak when it turns red'))
          : starting
            ? 'Starting the microphone: speak when it turns red'
            : 'Voice input';

  // Plain function (not useCallback): we're past an early return, hooks are not allowed here.
  const handleClick = () => {
    if (sttUnavailable) {
      navigate('/settings#stt');
      return;
    }
    // Arm the release bookkeeping on the press that STARTS a recording (the same
    // click stops one, and stopping must not re-arm it).
    if (!isRecording) {
      armed.current = true;
      delivered.current = false;
      sawLive.current = false;
    }
    void toggleRecording();
  };

  /**
   * Reaching for the mic must not cost the user their text selection: they select a
   * passage in a reply and dictate a question about it. What actually took it away
   * was the instant-clear guard in `main.tsx`, which this button now opts out of
   * (`data-keep-selection`) — that is the fix, and removing it puts the bug back.
   *
   * Dropping the press's FOCUS is a floor, not a proven fix, and the honest version
   * of the measurement is: focusing a button collapses the document selection in
   * WebKit (Chromium keeps it), but on macOS a click does not focus a button at all,
   * so the press test passes in both engines without this line. It stays because
   * "does a click focus a button" is a platform setting (macOS Full Keyboard Access
   * turns it on), not an invariant — and this is the same trade the quote pill's
   * buttons already make. Keyboard focus is untouched: only a pointer press is
   * prevented, Tab still lands here.
   */
  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 0) e.preventDefault();
  };

  // Right-click opens the history/retry dropdown — a persistent entry point
  // that survives page reloads (the chevron only appears after a transcription).
  const handleContextMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (sttUnavailable || isRecording) return;
    e.preventDefault();
    setShowChevron(true);
    void handleChevronClick(e);
  };

  const modelDisplayName = (m: GgmlModel) => {
    const cat = MODEL_CATALOG.find(c => c.filename === m.name || c.name === m.name);
    return cat?.displayName ?? m.name.replace('ggml-', '').replace('.bin', '');
  };

  const fmtLatency = (ms?: number) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)}s` : '');

  return (
    <div className="mic-btn-wrapper" ref={wrapperRef} data-mic-id={popupOwner} data-at-work={isRecording || starting || isTranscribing ? '' : undefined}>
      <button
        className={btnClass}
        // THE BUTTON ONLY, never the wrapper: the wrapper also holds this mic's
        // dropdown (retry with another model, re-insert a past transcript), and those
        // items write into the composer too. Opting the whole wrapper out of the
        // instant-clear guard would keep a minutes-old selection alive across a menu
        // press and let it become the anchor for a transcript that has nothing to do
        // with it. Only the press that IS "dictate about this passage" keeps it.
        // Spread from the constant the guard matches on, so the two cannot drift.
        {...{ [KEEP_SELECTION_ATTR]: '' }}
        onClick={handleClick}
        onMouseDown={handleMouseDown}
        onContextMenu={handleContextMenu}
        type="button"
        disabled={isDisabled}
        // Transcribing is busy, not off: the key keeps its accent while it works (globals.css).
        aria-busy={isTranscribing || undefined}
        aria-label={title}
        title={title}
      >
        {isTranscribing ? (
          <span className={size === 'sm' ? 'wn-spinner wn-spinner-own' : 'wn-spinner wn-spinner-md wn-spinner-own'} aria-hidden="true" />
        ) : isRecording ? (
          <MicWaveform level={level} />
        ) : MIC_GLYPH}
      </button>
      {slowStart && starting && (
        <MicPopover anchor={wrapperRef} owner={popupOwner} aboveField className="mic-start-hint" role="status">
          <span>Starting the microphone: speak when it turns red</span>
        </MicPopover>
      )}
      {/* Non-destructive dead-mic warning — shown WHILE recording; recording is never
          auto-stopped, and this clears itself the moment sound is detected again. */}
      {isRecording && silenceWarning && (
        <MicPopover anchor={wrapperRef} owner={popupOwner} aboveField className="mic-silence-warning wn-tone-warning" role="status">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <span>{silenceWarning}</span>
        </MicPopover>
      )}
      {/* The live text stopped moving while the take records on: never a silent stop. */}
      {isRecording && !silenceWarning && draftNotice && (
        <MicPopover anchor={wrapperRef} owner={popupOwner} aboveField className="mic-silence-warning mic-draft-notice wn-tone-warning" role="status">
          <span>{draftNotice}</span>
        </MicPopover>
      )}
      {/* Transcription failure — visible bubble (title-attr tooltips are undiscoverable).
          Offers Retry when the audio is still held; dismissed by starting a new recording
          (toggleRecording clears error) or clicking ✕. */}
      {showErrorBubble && (
        <MicPopover anchor={wrapperRef} owner={popupOwner} aboveField className="mic-silence-warning mic-error-bubble wn-tone-error" role="alert" onClose={() => setErrorDismissed(true)}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span>{error}</span>
          {hasLastRecording && (
            <button type="button" className="btn btn-primary btn-sm btn-dense mic-error-retry" onClick={() => void retryLast()}>
              Retry
            </button>
          )}
          <NoticeClose onClose={() => setErrorDismissed(true)} className="mic-error-dismiss" />
        </MicPopover>
      )}
      {/* Chevron badge — appears after transcription (outside button to avoid nested interactive elements) */}
      {showChevron && !isRecording && !isTranscribing && (
        <span
          className="mic-chevron-badge"
          onClick={handleChevronClick}
          role="button"
          tabIndex={0}
          aria-haspopup="menu"
          aria-expanded={dropdownOpen}
          title="Retry, vocabulary, or copy audio"
        >
          <MenuCaret size={8} />
        </span>
      )}

      {/* Dropdown */}
      {dropdownOpen && (
        <MicPopover anchor={wrapperRef} owner={popupOwner} className="mic-retry-dropdown" onClose={() => setDropdownOpen(false)}>
          {/* Model retry */}
          <div className="mic-retry-header wn-menu-heading">Retry with model</div>
          {modelsLoading && <LoadingState size="row" title="Loading models…" />}
          {downloadedModels.map(m => {
            const name = MODEL_CATALOG.find(c => c.filename === m.name)?.name ?? m.name;
            return (
              <button key={m.name} className="mic-retry-item" onClick={() => handleRetryModel(name)} type="button">
                <span className="mic-retry-model-name wn-title">{modelDisplayName(m)}</span>
                <span className="mic-retry-model-size wn-fixed">{(m.sizeBytes / 1e9).toFixed(1)}G</span>
              </button>
            );
          })}
          {!modelsLoading && downloadedModels.length === 0 && (
            <EmptyState size="row" title="No models downloaded" />
          )}

          {/* Vocabulary */}
          <div className="mic-retry-divider" />
          <div className="mic-retry-header wn-menu-heading">Vocabulary</div>
          {vocabWords.length > 0 && (
            <div className="mic-vocab-tags">
              {vocabWords.map(w => (
                <span key={w} className="badge mic-vocab-tag"><span>{w}</span></span>
              ))}
            </div>
          )}
          <div className="mic-vocab-input-row">
            <input
              ref={vocabInputRef}
              data-draft-key={vocabDraft.key ?? undefined}
              className="mic-vocab-input is-sm"
              type="text"
              placeholder="Add word…"
              value={vocabInput}
              onChange={e => setVocabInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); handleAddVocab(); }
                // Its own Escape: the dialog or popover the mic sits in must not close too.
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDropdownOpen(false); }
              }}
            />
            <button
              className="btn btn-sm mic-vocab-add-btn"
              onClick={handleAddVocab}
              type="button"
              disabled={!vocabInput.trim()}
              aria-label="Add word"
            >
              {ICON_PLUS}
            </button>
          </div>
          {vocabStatus && <div className="mic-vocab-status">{vocabStatus}</div>}

          {/* Voice history — server-side recordings; every one is recoverable */}
          {recordings.length > 0 && (
            <>
              <div className="mic-retry-divider" />
              <div className="mic-retry-header wn-menu-heading">Recent voice input</div>
              {recordings.map(rec => {
                const time = lineStart(pointInTime(rec.timestamp));
                const text = rec.result?.text ?? '';
                const failed = !text;
                // Text AND an error: the final pass failed after the draft was
                // kept, so this is only the start of what was said. Redo gets the rest.
                const partial = !failed && !!rec.error;
                const shown = partial ? `Partial: ${text}` : text;
                const expanded = expandedId === rec.id;
                return (
                  <div key={rec.id} className={`mic-history-item${failed ? ' mic-history-failed' : ''}${expanded ? ' mic-history-open' : ''}`}>
                    {/* Header row — click toggles the full A/B comparison */}
                    <div className="mic-history-main" role="button" tabIndex={0} aria-expanded={expanded}
                      title={expanded ? 'Collapse' : 'Expand to compare both engines'}
                      onClick={() => setExpandedId(expanded ? null : rec.id)}>
                      <DisclosureChevron open={expanded} />
                      <span className="mic-history-time">{time}</span>
                      {!expanded && (
                        <span className="mic-history-text" title={failed ? (rec.error ?? 'No transcription') : partial ? `Only part was transcribed. ${rec.error}` : text}>
                          {failed ? (rec.error ? `Failed: ${rec.error}` : 'No transcription') : shown}{/* empty-state-ok: one recording's text in a history row */}
                        </span>
                      )}
                    </div>
                    <div className="mic-history-actions">
                      <button type="button" className="btn btn-icon btn-sm" title="Actions"
                        aria-haspopup="menu" aria-expanded={actionMenuId === rec.id}
                        onClick={() => setActionMenuId(actionMenuId === rec.id ? null : rec.id)}>
                        {retranscribingId === rec.id ? '…' : ICON_MORE}
                      </button>
                      {actionMenuId === rec.id && (
                        <div className="mic-history-menu wn-overlay wn-menu" role="menu">
                          {rec.secondary && (
                            <button type="button" className="mic-history-menu-item" title="Compare both engines in a popup"
                              onClick={() => { setActionMenuId(null); setDiffRec(rec); }}>
                              Diff
                            </button>
                          )}
                          {text && (
                            <button type="button" className="mic-history-menu-item" title="Insert this text"
                              onClick={() => { setActionMenuId(null); handleTextInsert(text); }}>
                              Insert
                            </button>
                          )}
                          <button type="button" className="mic-history-menu-item" title="Re-transcribe from stored audio"
                            disabled={retranscribingId === rec.id}
                            onClick={() => { setActionMenuId(null); void handleRecordingRetry(rec); }}>
                            Redo
                          </button>
                        </div>
                      )}
                    </div>
                    {/* Expanded: both engines' FULL text + latency, each insertable —
                        the side-by-side comparison this panel exists for. */}
                    {expanded && (
                      <div className="mic-history-expanded">
                        <div className="mic-history-full">
                          <div className="mic-history-full-head">
                            <span className="mic-history-alt-engine">{rec.engine ?? 'primary'}</span>
                            <span className="mic-history-lat">{fmtLatency(rec.result?.durationMs)}</span>
                            {text && (
                              <button type="button" className="btn btn-sm" title="Insert this text"
                                onClick={() => handleTextInsert(text)}>
                                Insert
                              </button>
                            )}
                          </div>
                          <div className={`mic-history-full-text${failed ? ' mic-history-alt-error' : ''}`}>
                            {failed ? (rec.error ? `Failed: ${rec.error}` : 'No transcription') : shown}{/* empty-state-ok: one recording's text in a history row */}
                          </div>
                        </div>
                        {rec.secondary ? (
                          <div className="mic-history-full">
                            <div className="mic-history-full-head">
                              <span className="mic-history-alt-engine">{rec.secondary.engine}</span>
                              <span className="mic-history-lat">{fmtLatency(rec.secondary.durationMs)}</span>
                              {rec.secondary.text && (
                                <button type="button" className="btn btn-sm" title="Insert the secondary engine's text"
                                  onClick={() => handleTextInsert(rec.secondary?.text)}>
                                  Insert
                                </button>
                              )}
                            </div>
                            <div className={`mic-history-full-text${rec.secondary.error ? ' mic-history-alt-error' : ''}`}>
                              {rec.secondary.error ? `Failed: ${rec.secondary.error}` : rec.secondary.text}
                            </div>
                          </div>
                        ) : (
                          <div className="mic-history-full-pending">secondary engine still running…</div>
                        )}
                      </div>
                    )}
                    {/* Collapsed: one-line shadow preview. Single-letter engine
                        badge — the full name ("WHISPER-SERVER") eats half the
                        row and hurts readability; it lives in the tooltip and
                        the expanded/diff views instead. */}
                    {!expanded && rec.secondary && (
                      <div className="mic-history-secondary">
                        <span className="mic-history-alt-engine mic-history-alt-badge" title={`Secondary engine: ${rec.secondary.engine}`}>
                          {(rec.secondary.engine?.[0] ?? '?').toUpperCase()}
                        </span>
                        <span
                          className={`mic-history-text${rec.secondary.error ? ' mic-history-alt-error' : ''}`}
                          title={rec.secondary.error ?? rec.secondary.text}
                        >
                          {rec.secondary.error ? `Failed: ${rec.secondary.error}` : rec.secondary.text}
                        </span>
                        {rec.secondary.text && (
                          <button type="button" className="btn btn-sm" title="Insert the secondary engine's text"
                            onClick={() => handleTextInsert(rec.secondary?.text)}>
                            Insert
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}

          {/* Copy path */}
          {lastDebugPath && (
            <>
              <div className="mic-retry-divider" />
              <button className="mic-retry-item" onClick={handleCopyPath} type="button">
                <span>Copy audio path</span>
                <span className="mic-retry-model-size wn-glyph">{ICON_COPY}</span>
              </button>
            </>
          )}
        </MicPopover>
      )}

      {/* Full-size A/B diff popup (word-level, latency per engine) */}
      {diffRec && (
        <SttDiffModal
          rec={diffRec}
          onInsert={(t) => { handleTextInsert(t); setDiffRec(null); }}
          onClose={() => setDiffRec(null)}
        />
      )}
    </div>
  );
}
