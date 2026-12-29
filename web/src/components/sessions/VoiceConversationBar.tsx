/**
 * Voice conversation's keys in a session's composer (the experimental `voice_conversation`
 * flag): Talk to start, then the state key, Replay and the way back to the keyboard. Only the
 * short spoken part of an answer is read aloud; the whole of it stays in the transcript.
 */

import type { VoiceConversation } from '../../hooks/useVoiceConversation';
import { NoticeClose } from '@/components/common/NoticeClose';
import type { VoicePhase } from '../../voice/conversation-machine';
import { lineWords } from '../../voice/unsent-lines';
import { ICON_CLOSE } from '@/components/common/Icons';
import '@/styles/voice-conversation.css';

const STATUS: Record<VoicePhase, { title: string; hint: string; button: string }> = {
  listening: { title: 'Listening', hint: 'Pause to send', button: 'Send now' },
  transcribing: { title: 'Sending', hint: 'Turning speech into text', button: 'Sending' },
  waiting: { title: 'Working on it', hint: 'Talk or tap to add more', button: 'Say more' },
  speaking: { title: 'Speaking', hint: 'Talk or tap to interrupt', button: 'Interrupt' },
  paused: { title: 'Paused', hint: 'Tap to talk', button: 'Talk' },
};

const GETTING_READY = { ...STATUS.speaking, title: STATUS.waiting.title };
// The session makes room in its context, a minute or more: its step stands still meanwhile, so the wait says why.
const COMPACTING = { ...STATUS.waiting, title: 'Compacting context' };
const HEARING_HINT = 'Hearing you, pause to send';
// While the engine reads the words before: what they add is recorded, and is sent only if they are still talking
// when it is done (else it is kept and shown as not sent), so this line promises no send.
const HEARING_MORE_HINT = 'Hearing you';
// A short sound under the answer that the speech engine did not read (a slow engine, or one that refused it): if it was "stop",
// the answer goes on, so for a few seconds the bar says it was not caught and what works instead.
const UNHEARD = { title: 'Did not catch that', hint: 'Tap to interrupt' };
// The stop word cannot be heard (voice/stop-word-off.ts: the speech engine refuses its clips, no listener came up,
// the device's own voice reads the answer): the microphone is open and saying "stop" does nothing, so for as long
// as that is so the bar says it over every answer, and what works instead. Not "off": nobody turned it off.
// The title is as short as "Speaking", which it stands in for: the status word gives way in a narrow row
// (voice-conversation.css), and 'Can\'t hear "stop"' was cut in every window under 470 px where this one is
// whole from 420 px on (measured in Chromium on Linux). The hint has the long form.
const STOP_WORD_OFF = { title: 'Tap to stop', hint: 'Can\'t hear "stop": tap, or say a whole sentence, to interrupt' };
// A dictation has the microphone (the machine's `dictating`): what is said goes to its box, so the keys do not say
// "Listening", and say when they will again. A tap still pauses.
const DICTATING = { title: 'Dictating', hint: 'Voice mode waits until the dictation ends', button: 'Pause' };

function OrbIcon({ phase, busy }: { phase: VoicePhase; busy: boolean }) {
  if (busy || phase === 'transcribing' || phase === 'waiting') {
    return <span className="wn-spinner wn-spinner-md wn-spinner-own" aria-hidden="true" />;
  }
  if (phase === 'speaking') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
      </svg>
    );
  }
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0M12 17v4" />
    </svg>
  );
}

/** `keysRef` (here and on VoiceKeys): the composer's voice control, for the card that shows while it is out of sight (voice/voice-keys-seen.ts). */
export function VoiceTalkButton({ onClick, disabled, keysRef }: { onClick: () => void; disabled?: boolean; keysRef?: (el: HTMLElement | null) => void }) {
  // The mic's twin beside it in the composer: an input-box tool, drawn by .mic-btn, not the button family.
  return (
    <button
      ref={keysRef}
      type="button"
      className="mic-btn voice-talk-entry"
      onClick={onClick}
      disabled={disabled}
      title="Talk: a pause sends, the answer is read aloud"
      aria-label="Start a voice conversation"
      data-testid="voice-talk-entry"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
      </svg>
    </button>
  );
}

/** What of a conversation its status is read from. */
export type VoiceStatusOf = Pick<VoiceConversation, 'state' | 'reading' | 'hearingMore' | 'unheard' | 'stopWordOff'> & Partial<Pick<VoiceConversation, 'compacting'>>;

/** Where the conversation is, as the keys say it: the one reading of it, for the keys and for the card on the other pages. */
function voiceStatus(voice: VoiceStatusOf) {
  const phase: VoicePhase = voice.state?.phase ?? 'paused';
  // An answer is on its way to the voice and nothing of it sounds yet (the local voice loads): not "Speaking".
  const gettingReady = phase === 'speaking' && !voice.reading;
  // They talk on while the take before is sent or worked on (2026-12-27: the bar said "Sending" over their words):
  // those words are recorded and wait their turn, so the bar says it listens, as it does. The key keeps its own job.
  const hearingMore = voice.hearingMore && (phase === 'transcribing' || phase === 'waiting');
  const unheard = voice.unheard && phase === 'speaking' && !gettingReady;
  // Over an answer that sounds, as the line above: that is when the word would be said. It stands before
  // "Did not catch that": that is about one sound, this about every one.
  const stopWordOff = voice.stopWordOff && phase === 'speaking' && !gettingReady;
  const dictating = !!voice.state?.dictating && phase === 'listening';
  const status = gettingReady ? GETTING_READY : dictating ? DICTATING
    : hearingMore ? { ...STATUS[phase], title: STATUS.listening.title, hint: HEARING_MORE_HINT }
      : stopWordOff ? { ...STATUS[phase], ...STOP_WORD_OFF }
        : unheard ? { ...STATUS[phase], ...UNHEARD }
          : voice.compacting && phase === 'waiting' ? COMPACTING : STATUS[phase];
  return { phase, gettingReady, hearingMore, status, title: voice.state ? status.title : 'Opening the microphone' };
}

/**
 * The word the keys show for where the conversation is (VoiceKeys' `title`), for the card that says it
 * on the other pages (VoiceElsewhereCard.tsx): one word in both places, from the one reading above.
 * tests/web/voice/voice-elsewhere.test.ts draws the keys in every state and fails when the two differ.
 *
 * But for one: a sound that was not read ("Did not catch that") passes in a few seconds and asks for a tap
 * on the keys. The card has no such key, so it goes on saying where the conversation is.
 */
export function voiceStatusWord(voice: Omit<VoiceStatusOf, 'unheard'>): string {
  return voiceStatus({ ...voice, unheard: false }).title;
}

/**
 * Voice conversation in the composer (2026-11-23, the user: the words he says show in the input
 * box, and the composer shows only a mic mark while it waits for his pause): the box keeps its
 * place, the live words go in it (ChatInput `voiceText`), and these keys stand where Talk was.
 * The round key is the conversation's state and its one control (a tap pauses, listens again, or
 * cuts the answer short); Replay reads the last answer again; the x key goes back to the keyboard.
 * Stopping the turn is the composer's own stop key. The full answer streams into the transcript.
 */
export function VoiceKeys({ voice, keysRef }: { voice: VoiceConversation; keysRef?: (el: HTMLElement | null) => void }) {
  const state = voice.state;
  const { phase, gettingReady, hearingMore, status, title } = voiceStatus(voice);
  const ring = phase === 'listening' || phase === 'speaking' || hearingMore ? Math.min(1, voice.level) : 0;
  const engineLabel = voice.engine === 'elevenlabs' ? 'Voice: ElevenLabs' : voice.engine === 'device' ? 'Voice: built-in' : '';
  const hint = state ? (phase === 'listening' && state.heard ? HEARING_HINT : status.hint) : '';
  const canReplay = !!state?.lastSpoken && phase !== 'speaking' && phase !== 'transcribing' && !(phase === 'listening' && state.heard);
  return (
    <span ref={keysRef} className={`voice-keys is-${phase}`} data-testid="voice-bar" data-phase={phase} data-engine={voice.engine ?? ''} role="group" aria-label="Voice conversation">
      <span className="voice-keys-status" data-testid="voice-status" aria-live="polite" title={hint}>{title}</span>
      {canReplay && (
        <button type="button" className="btn btn-icon" onClick={voice.replay} data-testid="voice-replay" title="Read the last answer again" aria-label="Read the last answer again">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="voice-key"
        onClick={voice.tap}
        disabled={!state || phase === 'transcribing'}
        aria-label={status.button}
        title={[title, hint, engineLabel].filter(Boolean).join(' \u00b7 ')}
        data-testid="voice-orb"
        style={{ '--voice-level': ring.toFixed(3) } as React.CSSProperties}
      >
        <OrbIcon phase={hearingMore ? 'listening' : phase} busy={gettingReady} />
      </button>
      <button type="button" className="btn btn-icon" onClick={voice.stop} data-testid="voice-close" title="Back to the keyboard" aria-label="Back to the keyboard">
        {ICON_CLOSE}
      </button>
    </span>
  );
}

/**
 * How far the voice has read, right over the composer while an answer is read aloud: the passage
 * being said (a sentence, one clause of a very long one, or a few short ones: the piece the voice
 * was given), in full, with the words already said in the text colour and the rest of it quiet.
 * The whole answer is in the transcript; this line is only where the voice is now. Nothing
 * announces it (the voice itself is the announcement), but a screen reader can read it.
 *
 * When the person cuts the reading short (2026-12-20, the user: "you have to know where I
 * interrupted"), the line stays as it was at that moment, so they see where it stopped while they
 * say what they have to say. It goes when something is read again or they speak a second time.
 */
export function VoiceReadingLine({ voice }: { voice: VoiceConversation }) {
  const live = voice.state?.phase === 'speaking' ? voice.reading : null;
  const reading = live ?? voice.stoppedReading;
  if (!reading) return null;
  return (
    <div className="voice-reading" data-testid="voice-reading" data-at={reading.at} data-stopped={live ? undefined : 'true'} role="group" aria-label={live ? 'Being read aloud' : 'Where the reading stopped'}>
      <span className="voice-reading-said" data-testid={live ? 'voice-reading-said' : 'voice-reading-stopped-said'}>{reading.text.slice(0, reading.at)}</span>
      <span className="voice-reading-rest">{reading.text.slice(reading.at)}</span>
    </div>
  );
}

/**
 * The lines over the composer: what voice mode has to say about itself; and a take that did not become a
 * message (the engine did not hear it or found no words, an answer began over it, it was taken for a
 * noise): its words, which go in the box on
 * request and are never sent on their own, or that its recording is kept and can be tried again.
 */
export function VoiceNotice({ voice }: { voice: VoiceConversation }) {
  // The conversation's own notice shows while it is open; the lines of words not sent stay after it closed.
  const notice = voice.open ? voiceNotice(voice) : null;
  return (
    <>
      {notice && (
        <div className="composer-prompt-warning voice-notice" role="status" data-testid="voice-error">
          <span>{notice}</span>
        </div>
      )}
      {voice.asides.map((aside) => (
        <div key={aside.id} className="composer-prompt-warning voice-notice" role="status" data-testid="voice-aside">
          <span>{lineWords(aside)}</span>
          {aside.words
            ? <button type="button" className="btn btn-sm" onClick={() => voice.asideKeep(aside.id)}>Add to draft</button>
            : <button type="button" className="btn btn-sm" onClick={() => voice.asideRetry(aside.id)}>Try again</button>}
          <NoticeClose onClose={() => voice.asideDismiss(aside.id)} />
        </div>
      ))}
    </>
  );
}

/** A line over the composer when voice mode has something to say about itself (an error, a silent mic, the voice it fell back to). */
export function voiceNotice(voice: VoiceConversation): string | null {
  return voice.state?.error ?? voice.micWarning ?? voice.engineNote ?? null;
}
