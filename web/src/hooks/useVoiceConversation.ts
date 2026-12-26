/**
 * Voice conversation with one session: talk, a pause sends it, the answer is
 * read aloud, talking again stops it (the experimental `voice_conversation` flag).
 *
 * The decisions live in voice/conversation-machine.ts; this hook owns the
 * browser parts and runs the machine's effects: the mic and its voice activity
 * (voice/voice-mic.ts, voice/voice-activity.ts), the final transcription through
 * the same route dictation uses (/api/stt/transcribe; voice/hear-ahead.ts begins it while the
 * pause is still being waited out), the send (with the
 * `voice-reply` hint, so the session answers with a short spoken part first), the
 * answer read as it streams (voice/voice-answer.ts, fed the session's stream here),
 * and the speaker (voice/voice-speaker.ts, which asks /api/v1/voice for the speech
 * and plays the waiting cue while the turn works). It shows how far the voice has
 * read (`reading`), and when the person cuts the reading short it tells the server
 * what they heard (api/voice.ts voiceCut), so the session knows with its next message.
 * A sound heard over the answer holds it (the speaker keeps it); the take that follows
 * says whether it was words (a cut) or a noise (the answer goes on, from the start of the
 * sentence or clause it was in). Through a mic the
 * browser cancels the output from, that take's recording begins with the sound itself
 * (voice/take-recorder.ts), so the first words of someone who goes on talking are in it.
 * With the experiment `voice_answer_dip`, the answer read through such a mic turns itself
 * down for a moment when the mic hears the beginning of something (voice/answer-duck.ts).
 */

import { useEffect, useRef, useState } from 'react';
import { useLeanCallback } from './useLeanCallback';
import { draftTranscribe, finalPassTimeoutMs, saveRecording, sttFailureMessage, transcribeAudio, warmupStt } from '../api/stt';
import { voiceCut, voiceStatus, warmUpVoice, type SpokenReply, type TtsEngineId, type VoiceStatus } from '../api/voice';
import { canHearAgain, openVoice, reduceVoice, type VoiceEffect, type VoiceEvent, type VoiceState } from '../voice/conversation-machine';
import { CANCELLED_ROOM_LEAK, HELD_TAKE_OPTIONS, LISTEN_OPTIONS, talkOverOptions, VoiceActivity } from '../voice/voice-activity';
import { VoiceMic } from '../voice/voice-mic';
import { LiveWords } from '../voice/live-words';
import { HearAhead, type Heard } from '../voice/hear-ahead';
import type { Take } from '../voice/take-recorder';
import { VoiceAnswer } from '../voice/voice-answer';
import { runningTexts, sentWords, type SentWords } from '../voice/running-texts';
import { QuickAck } from '../voice/quick-ack';
import { AnswerDuck, DUCK_OPTIONS } from '../voice/answer-duck';
import { VoiceSpeaker, type Reading, type SpeakOutcome } from '../voice/voice-speaker';
import { takeUpUnheard, unheardTakes, VOICE_SURFACE, type Unheard } from '../voice/unheard-takes';
import { blobToBase64 } from '../utils/blob-base64';
import { deadlineSignal } from '../utils/deadline-signal';
import { holdLiveTake } from '../utils/dictation-live';
import { log } from '../utils/log';
import { useEvent } from './useWebSocket';
import { experimentalOn } from './useExperimental';

/** How often the mic's loudness is read. setInterval, not rAF: rAF stops in a background tab. */
const SAMPLE_MS = 50;
/** Listening with nothing said this long: the take starts afresh (the mic stays on; only the person pauses it). */
const TAKE_REFRESH_MS = 60_000;
/** A take the person asked for by talking or tapping while an answer came, with nothing said this long: the answer may be read again. */
const LISTEN_FIRST_MS = 6_000;
/**
 * The same for a take opened by a sound over the answer, which holds that answer: with no speech
 * start this long, it was a noise and the answer goes on. Someone who talked over the answer is
 * still talking when the take opens (the rules give them a second, CUT_TALK_MS in voice-activity.ts),
 * and a speech start needs 150 ms of it; half a second on top covers a breath between two words and
 * a timer that ran late. Loud time still being counted holds it open past this (`rising`).
 */
const HOLD_QUIET_MS = 1_500;
/**
 * A noise that keeps coming (someone typing) would hold a cancelled mic's answer again and again, each
 * time back at the start of the same sentence or clause. After this many holds in a row in one answer whose take
 * held no words, the rest of that answer is heard with the stricter levels, which such a noise does not pass.
 */
const NOISE_HOLDS_MAX = 2;
/** A send waits this long at most for a cut reported just before it, so the session reads the cut with that message. */
const CUT_REPORT_WAIT_MS = 2_000;
/** No live draft starts once it has been still this long: one in the engine would be ahead of the take's own hearing. */
const DRAFTS_REST_MS = 100;
/** A take larger than this is heard whole at its end only (the draft route takes 5 MB of base64). */
const AHEAD_MAX_BYTES = 3_500_000;
/** The local voice cannot go on with an answer it began: no other voice does. */
const CUT_OFF_NOTE = 'The voice stopped answering. The rest of the answer is on screen.';
/** The server is away (a restart): the answer goes on once it is back, or CUT_OFF_NOTE follows. */
const WAITING_NOTE = 'The voice broke off. It goes on when the server answers.';
/** Not a word was read: the voice never came. */
const NOT_READ_NOTE = 'The voice did not start. The answer is on screen.';
/** The first words wait for the local voice; NOT_READ_NOTE follows when it does not come. */
const LOADING_NOTE = 'The voice is still loading. The answer is on screen.';
const NO_VOICE_NOTE = 'This device has no voice of its own for this language. The answer is on screen.';
const withoutWaitingNote = (note: string | null): string | null => (note === WAITING_NOTE || note === LOADING_NOTE ? null : note);
const withoutReadingNote = (note: string | null): string | null => (note === CUT_OFF_NOTE || note === NOT_READ_NOTE || note === NO_VOICE_NOTE ? null : withoutWaitingNote(note));

export interface VoiceSendOptions {
  /** Voice mode says a short first sentence itself (quick-ack.ts): the session writes none. */
  acked: boolean;
  /** The server took the message, under this id. */
  onAccepted: (messageId: string) => void;
}

export interface VoiceConversation {
  /** Shown: opening the mic, or running. */
  open: boolean;
  state: VoiceState | null;
  /** Mic loudness 0..1, for the orb's ring. */
  level: number;
  /** The voice answers are read with. */
  engine: TtsEngineId | null;
  /** One line when the voice changed on its own (the server voice failed). */
  engineNote: string | null;
  /** The mic could not open (permission, no device). */
  micError: string | null;
  /** The open mic delivers no sound, or its device went away (mic-health.ts). */
  micWarning: string | null;
  /** What the person is saying now, drafted while they talk (shown in the composer); null between takes. */
  liveText: string | null;
  /** The piece of the answer being read aloud and how many of its characters were said; null when silent. */
  reading: Reading | null;
  start: () => void;
  stop: () => void;
  tap: () => void;
  /** Read the last answer again. */
  replay: () => void;
  /** The last take was not transcribed and its recording is kept: hear it again. Null when there is none. */
  hearAgain: (() => void) | null;
  /** The person stopped the session's turn from the bar: its answer is not read. */
  stoppedRun: () => void;
}

type Box<T> = { readonly current: T };

const KEEP_AGAIN_MS = 10_000;

/** The words of a take heard ahead of its end, by the pass that hears a finished one. */
async function hearTake(clip: Take, signal: AbortSignal): Promise<Heard | null> {
  if (clip.blob.size > AHEAD_MAX_BYTES) return null;
  const deadline = deadlineSignal(finalPassTimeoutMs(clip.blob.size));
  const heard = await draftTranscribe(await blobToBase64(clip.blob, 'take audio'), clip.format, undefined, AbortSignal.any([signal, deadline]), true);
  return { text: heard.text ?? '', ms: heard.durationMs, audioMs: heard.audioMs };
}

async function keepTake(clip: Take, heard: Heard): Promise<void> {
  const audio = await blobToBase64(clip.blob, 'take audio');
  const save = () => saveRecording(audio, clip.format, heard.text, undefined, undefined, { surface: VOICE_SURFACE, durationMs: heard.ms });
  // Once more a little later: a restart of the server takes seconds.
  await save().catch(() => new Promise((resolve) => setTimeout(resolve, KEEP_AGAIN_MS)).then(save));
}

/** The line over the composer for a take that was not transcribed. */
function notHeard(err: unknown, take: Unheard | null): string {
  const where = !take ? '' : take.recordingId ? ', and the recording is kept'
    : take.inBrowser ? ', and the recording is kept in this browser until Walnut answers'
      : ', and the recording is kept while this page stays open, until Walnut answers';
  return `That was not transcribed${where}: ${sttFailureMessage(err)}`;
}

function makeAnswer(session: Box<string>, state: Box<VoiceState | null>, gen: Box<number>, dispatch: (event: VoiceEvent) => void, began: () => void, lost: () => void): VoiceAnswer {
  return new VoiceAnswer({ sessionId: () => session.current, state: () => state.current, gen: () => gen.current, dispatch, began, lost });
}

function makeAck(session: Box<string>, able: boolean, mark: (name: string) => void, say: (reply: SpokenReply, until: number) => boolean, settled: () => void): QuickAck {
  return new QuickAck({ sessionId: () => session.current, say, mark, settled }, able);
}

export function useVoiceConversation(
  sessionId: string,
  send: (text: string, opts: VoiceSendOptions) => Promise<boolean>,
  /** Words of a take that was not sent on its own (a tap meant to pause on it): they go in the composer. */
  keep?: (text: string) => void,
  /** The session is in the middle of a turn: it gets to what is said after its current step. */
  busy = false,
): VoiceConversation {
  const [state, setState] = useState<VoiceState | null>(null);
  const [level, setLevel] = useState(0);
  const [engine, setEngine] = useState<TtsEngineId | null>(null);
  const [engineNote, setEngineNote] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [micWarning, setMicWarning] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [liveText, setLiveText] = useState<string | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);

  const stateRef = useRef<VoiceState | null>(null);
  /** The rest of this answer will not be read: what is still queued of it does not take the note away. */
  const lostRef = useRef(false);
  /** The words sent last: what follows them in the transcript answers them. */
  const sentRef = useRef<SentWords | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const micRef = useRef<VoiceMic | null>(null);
  const speakerRef = useRef<VoiceSpeaker | null>(null);
  const activityRef = useRef(new VoiceActivity(LISTEN_OPTIONS));
  const sendRef = useRef(send);
  sendRef.current = send;
  const keepRef = useRef(keep);
  keepRef.current = keep;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const listenSinceRef = useRef(0);
  const sessionRef = useRef(sessionId);
  /** Bumps on every open and close: anything an older conversation started finds it changed and drops its result. */
  const genRef = useRef(0);
  /** The mic is off while paused, so the browser's recording mark goes out too; a tap opens it again. */
  const micOpeningRef = useRef<Promise<VoiceMic | null> | null>(null);
  /** The speaker's queue this conversation listens to, so its end is reported once. */
  const drainRef = useRef<Promise<SpeakOutcome> | null>(null);
  /** Holds of the answer being read whose take held no words (see NOISE_HOLDS_MAX); a new answer starts at none. */
  const noiseHoldsRef = useRef(0);
  /** Counts the messages sent (every piece read until the next one is the same answer): the stop word's listener tells two answers apart by it. */
  const answerSeqRef = useRef(0);
  /** The rule that turns the answer down when the mic hears something (answer-duck.ts); it does nothing with the experiment off. */
  const duckRef = useRef<AnswerDuck | null>(null);
  /** A cut report on its way to the server; null once it is there (or failed). */
  const cutReportRef = useRef<Promise<void> | null>(null);
  const answerRef = useRef<VoiceAnswer | null>(null);
  /** The take the line "not transcribed" is about, heard again on request. */
  const unheardRef = useRef<Unheard | null>(null);
  const liveRef = useRef<LiveWords | null>(null);
  const ackRef = useRef<QuickAck | null>(null);
  /** The acknowledgement of this round: its words, and whether its sound began. */
  const ackSaidRef = useRef<{ text: string; sounded: boolean; until: number } | null>(null);
  /** One round's clock, from the end of the person's words to the first sound of the answer (logged once per round). */
  const roundRef = useRef<{ at: number; marks: Record<string, number> } | null>(null);
  const mark = (name: string, extraMs = 0) => {
    const round = roundRef.current;
    if (round && round.marks[name] === undefined) round.marks[name] = Math.round(performance.now() - round.at + extraMs);
  };
  /** The words drafted of the take so far; a draft can come back after the pause that ended it. */
  const draftRef = useRef<string | null>(null);
  const live = () => (liveRef.current ??= new LiveWords((text) => {
    draftRef.current = text;
    prepareAck();
    setLiveText((prev) => (prev === text ? prev : text));
  }));
  /** The take is over and its drafted words are here: the acknowledgement is asked for while it is transcribed (quick-ack.ts). */
  const prepareAck = (settled = false) => {
    const s = stateRef.current;
    // The same for words heard ahead of the pause's end: the take is as good as over (a wrong guess is asked for again).
    if (draftRef.current && (s?.phase === 'transcribing' || (settled && s?.phase === 'listening')) && !s.pauseIfEmpty) ackRef.current?.prepare(draftRef.current, answer().last()?.text ?? null, busyRef.current);
  };

  const aheadRef = useRef<HearAhead | null>(null);
  /** The take is transcribed while its pause is still being waited out (hear-ahead.ts). */
  const ahead = () => (aheadRef.current ??= new HearAhead({
    soFar: () => { live().giveWay(); return micRef.current?.takeSoFar() ?? Promise.resolve(null); },
    hear: hearTake,
    missed: (clip, audioMs) => log.info('voice', 'a take so far was not whole, its end is heard instead', { sessionId: sessionRef.current, format: clip.format, takeMs: Math.round(clip.ms), audioMs }),
    heard: (text) => {
      draftRef.current = text;
      setLiveText((prev) => (prev === text ? prev : text));
      prepareAck(true);
    },
  }));

  // The soft cue while the turn works and nothing is said; any speech, a pause or a close stops it.
  // Not while an acknowledgement is likely to come soon (it would break into the cue): the cue's first
  // wait starts once that is said, given up or slow. Softer on a mic the browser cancels the output from:
  // at its usual loudness it costs the answer that follows its talk-over. (Read from the refs: an
  // effect may have dispatched again meanwhile.)
  const playCue = () => speakerRef.current?.waitingCue(stateRef.current?.phase === 'waiting' && !ackRef.current?.pending, !!micRef.current?.echoCancelled);

  // One place every event goes through: reduce, keep, run the effects.
  const dispatch = useLeanCallback((event: VoiceEvent) => {
    const current = stateRef.current;
    if (!current) return;
    const step = reduceVoice(current, event);
    stateRef.current = step.state;
    setState(step.state);
    // The local voice's model leaves memory after ten quiet minutes: it wakes while they talk, for the first words back.
    // The engine that hears them leaves the same way, so it wakes too, before the first draft would load it.
    if (step.state.heard && !current.heard) { void warmUpVoice().catch(() => {}); warmupStt(); }
    if (step.state.phase !== current.phase) {
      // Leaving an answer: what the mic heard under it, the numbers the barge-in rules are tuned by, and
      // how many recordings began with a sound under it (each a recorder made: a count that climbs is a cost).
      // With the answer's dips on (a mic the browser cancels the output from): how many times it was turned down and for how long in all.
      // What the phase left and its event mean for the dips' budget is the rule's own decision (answer-duck.ts `left`).
      const dips = duckRef.current?.left({ phase: current.phase, event: event.type, cancelled: !!micRef.current?.echoCancelled, nowMs: performance.now() });
      const under = current.phase === 'speaking' ? { echo: activityRef.current.levels(), early: micRef.current?.earlyTakes ?? null, ...(dips ? { duck: dips } : {}) } : {};
      log.info('voice', `${current.phase} -> ${step.state.phase}`, { sessionId: sessionRef.current, event: event.type, ...under });
      // Before the effects reset it: what was read to its end says what the room leaks, an answer the mic cut may have been
      // a voice (the take after it says: a hold that turns out to be a noise has no speech start in it, and the answer's
      // measure when it goes on is taken for the room's). A streamed answer says so once per stretch read out (it waits
      // for more in between); an answer that follows another with no take between is one stretch with it.
      if (current.phase === 'speaking') activityRef.current.answerOver(event.type === 'speech-done' ? 'read' : event.type === 'barge-in' ? 'cut' : 'stopped');
      // While the session works the mic is heard the way it is under an answer; the only output then is the
      // waiting cue, which says nothing about what the room leaks of a voice (the options with `cue`).
      if (step.state.phase === 'waiting') activityRef.current.reset(talkOverOptions(!!micRef.current?.echoCancelled, true));
    }
    // The round's clock starts when the person's words end (a pause, or a tap), and is read when the answer sounds.
    if (step.state.phase === 'transcribing' && current.phase !== 'transcribing') { roundRef.current = { at: performance.now(), marks: {} }; prepareAck(); }
    else if (event.type === 'transcribed') mark('transcribedMs');
    else if (event.type === 'piece' || event.type === 'reply') mark('answerMs');
    if (step.state.phase === 'paused' || step.state.phase === 'listening') roundRef.current = null;
    if (step.state.phase === 'paused' && current.phase !== 'paused') closeMic();
    // A tap to say more while the voice waits for the rest of an answer it read part of: the rest
    // is never read (the turn's pieces are held back from now on), so that is a cut too.
    if (event.type === 'tap' && current.phase === 'waiting' && current.streamed && step.state.listenFirst) reportCut();
    // The same for a stop word said while the voice waits for the rest of an answer it read part of.
    if (event.type === 'stop-word' && current.phase === 'waiting' && !!current.turn && !!current.streamed) reportCut();
    // A tap can end a take in the middle of a word: that take is heard whole.
    if (event.type === 'tap') ahead().drop();
    for (const effect of step.effects) runEffect(effect);
    // The acknowledgement is over, sounded or not (a voice that failed): the next sound is the answer's.
    if (current.acking && !stateRef.current?.acking && ackSaidRef.current) ackSaidRef.current.sounded = true;
    playCue();
    // The live words stay while the take is heard and sent; they leave once it is out (or dropped).
    const after = stateRef.current;
    if (!after || (after.phase !== 'listening' && after.phase !== 'transcribing') || after.take !== current.take) live().clear();
    if (after?.phase !== 'listening' || after.take !== current.take) ahead().drop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * With the experiment `voice_stop_word`: a short "stop" said over the answer is listened for beside the mic
   * (stop-word-listener.ts) and cuts the answer (the machine's `stop-word`). It ends when the mic closes. Not asked for
   * when the answers are read by the device's own voice: that is not in what the page plays, so it cannot be
   * taken out of the mic.
   */
  const listenForStop = (mic: VoiceMic, gen: number) => {
    const ctx = ctxRef.current;
    const speaker = speakerRef.current;
    if (!ctx || !speaker || !speaker.throughPage || !mic.echoCancelled || !experimentalOn('voice_stop_word')) return;
    const current = () => genRef.current === gen && micRef.current === mic;
    // Loaded only here: with the experiment off, none of the listener (its worker, its audio worklet) is fetched.
    void (async () => {
      const unprocessed = await mic.openUnprocessed(current);
      if (!unprocessed || !current()) return;
      const { StopWordListener } = await import('../voice/stop-word-listener');
      const listener = await StopWordListener.open(ctx, unprocessed, speaker.output, {
        // Under an answer: being read through the page (the device's voice, taken as a fallback, is not subtracted),
        // held by a sound that stopped the voice, or waiting for its next piece.
        armed: () => {
          const s = stateRef.current;
          if (!current() || !s) return false;
          if (s.phase === 'speaking') return speakerRef.current?.outputLevel() !== null;
          return ((s.phase === 'listening' || s.phase === 'transcribing') && !!s.hold) || (s.phase === 'waiting' && !!s.turn && !!s.streamed);
        },
        answer: () => answerSeqRef.current,
        // What the answer itself says around where the voice is: a stop phrase in it is the speaker's, not the person's.
        // All that was said so far (the pieces before this one too: between two pieces nothing is being read, and
        // the mic may still hear the last one), and what comes next in the piece being read.
        answerText: () => {
          const now = speakerRef.current;
          const at = now?.reading();
          return { said: now?.heard() ?? '', coming: at ? at.text.slice(at.at) : '' };
        },
        onStop: () => dispatch({ type: 'stop-word' }),
        // The engine cannot read the clips (none of the user's own): the second stream goes off again.
        onOff: () => mic.closeUnprocessed(),
        sessionId: () => sessionRef.current,
      });
      // No listener (a browser that cannot run one): the second stream has nothing to feed.
      if (listener) mic.closesWith(listener);
      else mic.closeUnprocessed();
    })().catch((err) => {
      mic.closeUnprocessed();
      log.warn('voice', 'the stop word is not listened for', { sessionId: sessionRef.current, error: err instanceof Error ? err.message : String(err) });
    });
  };

  const closeMic = () => {
    micRef.current?.close();
    micRef.current = null;
    setLevel(0);
  };

  /** The mic of the conversation `gen`, opened again after a pause; null when that conversation ended. */
  const reopenMic = (gen: number): Promise<VoiceMic | null> => {
    const ctx = ctxRef.current;
    if (!ctx) return Promise.resolve(null);
    if (micOpeningRef.current) return micOpeningRef.current;
    // Still this conversation, and still listening: asked just before the device is, so a tap that
    // pauses again before the listening look is drawn opens no microphone at all.
    const listening = () => genRef.current === gen && stateRef.current?.phase === 'listening';
    const opening: Promise<VoiceMic | null> = VoiceMic.open(ctx, listening).then((mic) => {
      if (micOpeningRef.current === opening) micOpeningRef.current = null;
      if (!mic) return null;
      // Closed, or paused again while the browser opened it: the mic stays off.
      if (!listening()) { mic.close(); return null; }
      micRef.current = mic;
      listenForStop(mic, gen);
      return mic;
    }, (err) => {
      if (micOpeningRef.current === opening) micOpeningRef.current = null;
      if (genRef.current === gen) dispatch({ type: 'mic-failed', error: `The microphone did not open: ${err instanceof Error ? err.message : String(err)}` });
      return null;
    });
    micOpeningRef.current = opening;
    return micOpeningRef.current;
  };

  const runEffect = (effect: VoiceEffect) => {
    const mic = micRef.current;
    const gen = genRef.current;
    switch (effect.type) {
      case 'start-take':
        // The engine loads while they talk, not after (a cold local engine takes seconds).
        warmupStt();
        // A take that holds an answer listens with the levels that stopped it: the soft voice that did is still talking.
        activityRef.current.reset(stateRef.current?.hold ? HELD_TAKE_OPTIONS : LISTEN_OPTIONS);
        listenSinceRef.current = performance.now();
        if (mic) mic.startTake();
        else void reopenMic(gen).then((m) => {
          // Still this take: a tap or a pause in between started another one or none.
          if (m && genRef.current === gen && stateRef.current?.phase === 'listening' && stateRef.current.take === effect.take) {
            listenSinceRef.current = performance.now();
            m.startTake();
          }
        });
        return;
      case 'discard-take':
        mic?.discardTake();
        return;
      case 'finish-take': {
        const take = effect.take;
        const claimed = ahead().claim(take);
        void (async () => {
          let kept: Unheard | null = null;
          try {
            const clip = await mic?.finishTake();
            if (clip) kept = unheardTakes.add(clip);
            // Closed meanwhile: nothing is sent, and what was said goes to the recordings.
            if (genRef.current !== gen) return;
            if (!clip || !kept) { dispatch({ type: 'transcribed', take, text: '' }); return; }
            const mine = kept;
            const hearWhole = () => unheardTakes.hear(mine);
            const early = claimed ? await unheardTakes.keepBack(mine, claimed) : null;
            if (genRef.current !== gen) {
              // Its hearing had begun: kept with its words.
              if (claimed) void hearWhole().catch(() => {});
              return;
            }
            if (early) {
              if (roundRef.current) roundRef.current.marks.aheadEngineMs = early.ms;
              dispatch({ type: 'transcribed', take, text: early.text });
              // Kept like any take: the pass that heard it keeps nothing.
              void unheardTakes.during(mine, () => keepTake(clip, early)).catch((err) => log.warn('voice', 'the recording of a take was not kept', { sessionId: sessionRef.current, error: err instanceof Error ? err.message : String(err) }));
              return;
            }
            const result = await hearWhole();
            if (genRef.current !== gen) return;
            dispatch({ type: 'transcribed', take, text: result.text ?? '' });
          } catch (err) {
            if (genRef.current !== gen) return;
            unheardRef.current = kept;
            dispatch({ type: 'transcribe-failed', take, error: notHeard(err, kept), kept: !!kept });
          }
        })();
        return;
      }
      case 'hear-again': {
        const kept = unheardRef.current;
        if (!kept) return;
        void unheardTakes.hear(kept).then(
          (result) => { if (genRef.current === gen) dispatch({ type: 'transcribed', take: effect.take, text: result.text ?? '' }); },
          (err) => { if (genRef.current === gen) dispatch({ type: 'transcribe-failed', take: effect.take, error: notHeard(err, kept), kept: true }); },
        );
        return;
      }
      case 'send': {
        speakerRef.current?.forget();
        // The local voice leaves memory after ten quiet minutes: it loads while the answer is thought out.
        // Its status names the local voice once the server has checked it: a conversation opened before that asks for it from the next answer on.
        void warmUpVoice().then((status) => { if (genRef.current === gen) speakerRef.current?.localVoiceNow(status); }, () => {});
        lostRef.current = false;
        sentRef.current = sentWords(effect.text, Date.now(), sentRef.current);
        setEngineNote(withoutReadingNote);
        answer().sent((turn) => speakerRef.current?.reopen(turn) ?? false);
        // What is read from here on answers these words: a stop word still with the speech engine was said over another answer.
        answerSeqRef.current++;
        ackSaidRef.current = null;
        const ack = ackRef.current;
        // `acked` also when it turns out too late for one: the session's own first sentence would come later still.
        const opts: VoiceSendOptions = { acked: !!ack?.on, onAccepted: (id) => acked?.accepted(id) };
        const sendNow = () => sendRef.current(effect.text, opts);
        // Beside the send, not before it: the work does not wait for the sentence.
        const acked = ack?.begin(effect.text, answer().last()?.text ?? null, busyRef.current, roundRef.current?.at);
        // Words over a held answer cut it in this same step: the cut is with the server before the message is.
        const cut = cutReportRef.current;
        const sending = cut
          ? Promise.race([cut, new Promise<void>((resolve) => setTimeout(resolve, CUT_REPORT_WAIT_MS))]).then(sendNow)
          : sendNow();
        void sending.then((ok) => {
          if (ok) mark('sentMs');
          if (!ok) acked?.failed();
          if (!ok && genRef.current === gen) dispatch({ type: 'send-failed', error: 'The message did not go out. Tap and say it again.' });
        }, (err) => { acked?.failed(); if (genRef.current === gen) dispatch({ type: 'send-failed', error: err instanceof Error ? err.message : String(err) }); });
        return;
      }
      case 'speak':
        say('speak', effect.text, gen);
        return;
      case 'enqueue':
        say('enqueue', effect.text, gen, effect.over);
        return;
      case 'hold-speaking': {
        // The sound that holds it began before it was reported (the loud time counted first), and the answer went on
        // under it meanwhile: the speaker looks for where the answer goes on from where the voice was when it began.
        // (Read before the take's effect resets the count.)
        const began = activityRef.current.loudSince;
        speakerRef.current?.hold(began === null ? 0 : performance.now() - began);
        setEngineNote(withoutWaitingNote);
        return;
      }
      case 'resume-speaking': {
        const speaker = speakerRef.current;
        // An acknowledgement a noise held for so long is over: only what came meanwhile is said.
        if (effect.ack && ackSaidRef.current && performance.now() >= ackSaidRef.current.until) {
          speaker?.stop();
          ackSaidRef.current = null;
        }
        // The answer goes on: the mic is heard under it the way it is under a new answer, until noises have held it too often.
        if (speaker?.resume()) {
          activityRef.current.reset(talkOverOptions(++noiseHoldsRef.current < NOISE_HOLDS_MAX && !!micRef.current?.echoCancelled));
          // A noise held it: the dips just before that hold were nobody's beginning, and count against their budget again.
          duckRef.current?.wentOn();
        }
        if (effect.more) say('enqueue', effect.more, gen);
        // Nothing was held after all and nothing waited: the answer is over.
        else if (!speaker || speaker.idle) dispatch({ type: 'speech-done' });
        return;
      }
      case 'stop-speaking': {
        const speaker = speakerRef.current;
        if (speaker && !speaker.idle && !effect.ack) reportCut();
        speaker?.stop();
        // Nothing is waited for any more.
        setEngineNote(withoutWaitingNote);
        if (effect.ack) ackSaidRef.current = null;
        return;
      }
      case 'mute-turn':
        answer().mute();
        return;
      case 'keep-words':
        log.info('voice', 'words of a take with no speech reported are kept in the composer', { sessionId: sessionRef.current, chars: effect.text.length });
        keepRef.current?.(effect.text);
        return;
    }
  };

  /** Say the words of a `speak` (now, instead of anything being said) or an `enqueue` (after it). */
  const say = (type: 'speak' | 'enqueue', text: string, gen: number, over = false) => {
    const reply = answer().wordsFor(text);
    const speaker = speakerRef.current;
    if (!reply || !speaker) { if (type === 'speak' || speaker?.idle) dispatch({ type: 'speech-done' }); return; }
    if (type === 'speak' || speaker.idle) {
      noiseHoldsRef.current = 0;
      activityRef.current.reset(talkOverOptions(!!micRef.current?.echoCancelled));
    }
    // The answer is here before the acknowledgement made a sound: the answer is said instead of it.
    const instead = over && ackSaidRef.current?.sounded === false;
    if (instead) ackSaidRef.current = null;
    watchDrain(type === 'speak' || instead ? speaker.say(reply) : speaker.enqueue(reply), speaker, gen);
  };

  /** The person cut the reading short: the session learns what they heard of it (with its next message). */
  const reportCut = () => {
    const sessionId = sessionRef.current;
    let heard = speakerRef.current?.heard() ?? '';
    // The session did not write the acknowledgement: what they heard of its answer starts after it.
    const ack = ackSaidRef.current?.text;
    if (ack && ack.startsWith(heard)) heard = '';
    else if (ack && heard.startsWith(ack)) heard = heard.slice(ack.length).trimStart();
    log.info('voice', 'the reading was cut short', { sessionId, heardChars: heard.length });
    const report = voiceCut(sessionId, heard).then(() => {}, (err) => log.warn('voice', 'the cut was not recorded', { sessionId, error: err instanceof Error ? err.message : String(err) }));
    cutReportRef.current = report;
    void report.then(() => { if (cutReportRef.current === report) cutReportRef.current = null; });
  };

  /** The speaker's queue ran out: report it once (a piece added while it played joins the same queue). */
  const watchDrain = (drain: Promise<SpeakOutcome>, speaker: VoiceSpeaker, gen: number) => {
    if (drain === drainRef.current) return;
    drainRef.current = drain;
    void drain.then(
      (outcome) => { if (outcome === 'done' && genRef.current === gen && speaker.idle) dispatch({ type: 'speech-done' }); },
      (err) => { if (genRef.current === gen) dispatch({ type: 'speak-failed', error: `Could not read the answer: ${err instanceof Error ? err.message : String(err)}` }); },
    );
  };

  /** The answer reader, made once (over refs, at module level: it holds no render). */
  const answer = (): VoiceAnswer => (answerRef.current ??= makeAnswer(sessionRef, stateRef, genRef, dispatch, () => speakerRef.current?.forget(), () => { lostRef.current = true; setEngineNote(CUT_OFF_NOTE); }));

  const stop = useLeanCallback(() => {
    genRef.current++;
    live().clear();
    aheadRef.current?.close();
    speakerRef.current?.stop();
    speakerRef.current = null;
    duckRef.current = null;
    micRef.current?.close();
    micRef.current = null;
    micOpeningRef.current = null;
    drainRef.current = null;
    answerRef.current?.reset();
    ackRef.current?.drop('voice mode closed');
    ackRef.current = null;
    ackSaidRef.current = null;
    void ctxRef.current?.close().catch(() => {});
    ctxRef.current = null;
    stateRef.current = null;
    setState(null);
    setOpening(false);
    setLevel(0);
    setMicWarning(null);
    setReading(null);
  }, []);

  const start = useLeanCallback(() => {
    if (stateRef.current || ctxRef.current) return;
    const gen = ++genRef.current;
    setOpening(true);
    setMicError(null);
    setEngineNote(null);
    // Made inside the click, so the browser lets it play the answers.
    const ctx = new AudioContext();
    ctxRef.current = ctx;
    warmupStt();
    // Each await may outlive this open (Keyboard, then Talk again while the browser
    // asks for the mic): nothing is kept, and nothing is closed, unless it is still this one.
    const current = () => genRef.current === gen && ctxRef.current === ctx;
    void (async () => {
      // The warm-up answers with the status and loads the local voice meanwhile (an older server has only the status).
      let status: VoiceStatus | null = null;
      try { status = await warmUpVoice(); } catch {
        try { status = await voiceStatus(); } catch { /* the device's own voice */ }
      }
      if (!current()) return;
      const tts: TtsEngineId = status?.engine ?? 'device';
      setEngine(tts);
      // Read once, as the conversation opens: the speaker's path is built with or without the answer's own gain.
      const dips = experimentalOn('voice_answer_dip');
      const speaker = new VoiceSpeaker(ctx, tts, (next, why) => {
        if (genRef.current !== gen) return;
        setEngine(next);
        setEngineNote(`Using this device's voice: ${why}`);
      }, status?.byLanguage ?? {}, (inSeconds) => {
        const said = ackSaidRef.current;
        if (genRef.current === gen && said && !said.sounded) {
          said.sounded = true;
          mark('ackSoundMs', inSeconds * 1000);
          log.info('voice', 'quick acknowledgement', { sessionId: sessionRef.current, chars: said.text.length, ...(roundRef.current?.marks ?? {}) });
          return;
        }
        // The first sound of the answer: how long the round took, step by step (read these lines to tune it).
        const round = roundRef.current;
        if (genRef.current !== gen || !round || round.marks.answerMs === undefined) return;
        mark('soundMs', inSeconds * 1000);
        roundRef.current = null;
        log.info('voice', 'round timings', { sessionId: sessionRef.current, engine: speakerRef.current?.currentEngine ?? tts, ...round.marks });
      }, {
        sessionId: () => sessionRef.current,
        onCutOff: ({ text, begun }) => {
          if (genRef.current !== gen) return;
          // Only the acknowledgement stayed unsaid: no answer was cut.
          if (stateRef.current?.acking || text === ackSaidRef.current?.text) { ackSaidRef.current = null; return; }
          setEngineNote(begun ? CUT_OFF_NOTE : NOT_READ_NOTE);
          // The session is told where the person stopped hearing; an answer nobody began to read was not cut short.
          if (begun) reportCut();
        },
        onWaiting: (loading) => {
          if (genRef.current !== gen) return;
          if (!stateRef.current?.acking) { setEngineNote(loading ? LOADING_NOTE : WAITING_NOTE); return; }
          // An acknowledgement whose voice still loads is no use once its time is over: back to the wait for the answer.
          const ack = ackSaidRef.current;
          if (!ack || ack.sounded || performance.now() < ack.until) return;
          ackSaidRef.current = null;
          speakerRef.current?.stop();
          dispatch({ type: 'speech-done' });
        },
        onNoVoice: () => { if (genRef.current === gen && !stateRef.current?.acking) setEngineNote(NO_VOICE_NOTE); },
        // Something is read again: the note was about what came before it.
        onRead: () => { if (genRef.current === gen && !lostRef.current) setEngineNote(withoutReadingNote); },
        ...(dips ? { duck: true } : {}),
      });
      let mic: VoiceMic | null;
      try {
        // After a frame, like a press: the warm-up above is answered by this machine, so it may be
        // over before the Talk press's first frame, with the opening look not drawn yet. So the
        // microphone opens a frame or two after the warm-up answers; Keyboard pressed in those frames
        // opens none, and a refusal's message comes that much later.
        mic = await VoiceMic.open(ctx, current);
      } catch (err) {
        if (!current()) return;
        setMicError(err instanceof Error && err.name === 'NotAllowedError'
          ? 'Walnut may not use the microphone. Allow it in the browser, then try again.'
          : `The microphone did not open: ${err instanceof Error ? err.message : String(err)}`);
        stop();
        return;
      }
      if (!mic || !current()) { mic?.close(); return; }
      speakerRef.current = speaker;
      ackRef.current = makeAck(sessionRef, status?.ack === true, mark, (reply, until) => {
        if (genRef.current !== gen || stateRef.current?.phase !== 'waiting' || stateRef.current.streamed) return false;
        answer().aside(reply);
        ackSaidRef.current = { text: reply.text, sounded: false, until };
        dispatch({ type: 'ack', spoken: reply.text });
        return true;
      }, playCue);
      duckRef.current = new AnswerDuck(DUCK_OPTIONS, dips, (depth, holdMs) => speaker.duck(depth, holdMs));
      micRef.current = mic;
      listenForStop(mic, gen);
      // A new conversation may be in another room or on other devices: what the last one measured of the speaker is not kept.
      activityRef.current.forgetRoom(mic.echoCancelled ? CANCELLED_ROOM_LEAK : null);
      const step = openVoice();
      stateRef.current = step.state;
      setState(step.state);
      setOpening(false);
      log.info('voice', 'voice conversation opened', { sessionId: sessionRef.current, engine: tts, mic: mic.processing });
      for (const effect of step.effects) runEffect(effect);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop]);

  // Headphones plugged in or out, another speaker or mic: how much of the output reaches the mic is another number now.
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.addEventListener) return;
    const changed = () => {
      activityRef.current.forgetRoom(micRef.current?.echoCancelled ? CANCELLED_ROOM_LEAK : null);
      if (stateRef.current) log.info('voice', 'audio devices changed: what the room leaked is forgotten', { sessionId: sessionRef.current });
    };
    devices.addEventListener('devicechange', changed);
    return () => devices.removeEventListener('devicechange', changed);
  }, []);

  // A take that picked up sound is never dropped by a tap (conversation-machine.ts).
  const tap = useLeanCallback(() => dispatch({ type: 'tap', sound: activityRef.current.sound }), [dispatch]);

  const stoppedRun = useLeanCallback(() => {
    answer().runStopped();
    dispatch({ type: 'run-stopped' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  const hearAgain = useLeanCallback(() => dispatch({ type: 'hear-again' }), [dispatch]);

  const replay = useLeanCallback(() => {
    const last = answer().last();
    if (!last) return;
    speakerRef.current?.reopen(last.turn);
    dispatch({ type: 'replay', spoken: last.text });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  // The mic's loudness drives voice activity while listening and barge-in while speaking.
  useEffect(() => {
    if (!state) return;
    const timer = setInterval(() => {
      const mic = micRef.current;
      const s = stateRef.current;
      // How far the voice has read, for the line over the composer (the same object while nothing moved).
      // Between two pieces the last one stays, read to its end, so the line does not blink.
      const speaking = s?.phase === 'speaking';
      const at = speaking ? speakerRef.current?.reading() ?? null : null;
      setReading((prev) => {
        const next = at ?? (speaking && prev ? { text: prev.text, at: prev.text.length } : null);
        return prev?.text === next?.text && prev?.at === next?.at ? prev : next;
      });
      if (!mic || !s) return;
      const { rms, warning } = mic.sample();
      setMicWarning((prev) => (prev === warning ? prev : warning));
      setLevel((prev) => prev * 0.6 + Math.min(1, rms * 4) * 0.4);
      const now = performance.now();
      if (s.phase === 'listening') {
        const ev = activityRef.current.push(rms, now);
        const stillMs = activityRef.current.stillMs;
        // Quiet: what is said is all there, so the engine is left to the pass that hears it whole.
        if (stillMs === null || stillMs < DRAFTS_REST_MS) live().tick(mic, s, now);
        // Before the pause is told: a sound in this very sample drops what was heard ahead of it.
        if (s.heard) ahead().tick(s.take, stillMs);
        if (ev === 'speech-start') dispatch({ type: 'speech-start' });
        else if (ev === 'end-of-speech') dispatch({ type: 'end-of-speech' });
        else if (!s.heard && !activityRef.current.rising) {
          // Silence never pauses the conversation. A take they asked for and said nothing into gives way
          // again (sooner when it holds an answer: a noise set it off); a take that only waits is started
          // afresh now and then, so it never holds minutes of a room.
          const quietMs = now - listenSinceRef.current;
          if (s.listenFirst && quietMs > (s.hold ? HOLD_QUIET_MS : LISTEN_FIRST_MS)) dispatch({ type: 'take-quiet' });
          else if (quietMs > TAKE_REFRESH_MS) {
            mic.startTake();
            activityRef.current.reset(LISTEN_OPTIONS);
            listenSinceRef.current = now;
          }
        }
      } else if (s.phase === 'speaking' || s.phase === 'waiting') {
        // Talking over the answer, or while the session works on it, is heard the same way.
        const echo = speakerRef.current ? speakerRef.current.outputLevel() : 0;
        // Only a mic the browser cancels the output from holds the answer for the take to decide: there a
        // soft, short sound sets it off. A mic that hears the speaker needs a long loud stretch, so a short
        // "stop" is over when it does and would be taken for a noise: there the answer is cut at once.
        // The mic hears it, so the take that opens then holds the sound from where it began (voice-mic.ts).
        // (While the answer is turned down, and just after, the sample teaches nothing of what the room leaks.)
        const talkOver = mic.hearTalkOver(activityRef.current, rms, now, echo, speakerRef.current?.dipped() ?? false);
        // The waiting cue gives way to what may be someone: an echo of its own then ends before it counts as speech.
        if (s.phase === 'waiting' && activityRef.current.rising) speakerRef.current?.hushCue();
        if (talkOver) dispatch({ type: 'barge-in', ...(micRef.current?.echoCancelled ? {} : { cut: true }) });
        // The beginning of something under an answer, through a mic the browser cancels the output from: the
        // answer turns down for a moment, so a person is let through and the talk-over above holds it. Whether
        // this sample is one for that is the rule's whole decision (answer-duck.ts `sample`), not this timer's.
        duckRef.current?.sample({ phase: s.phase, cancelled: mic.echoCancelled, talkOver, loudMs: activityRef.current.loudTime, nowMs: now });
      }
    }, SAMPLE_MS);
    return () => clearInterval(timer);
    // Runs while the conversation is open; the phase is read from the ref.
  }, [state !== null, dispatch]); // eslint-disable-line react-hooks/exhaustive-deps

  // The session's answer, read as it streams; what to say comes from the server (the same words on every client).
  useEvent('session:text-delta', (data) => {
    const ev = data as { sessionId?: string; delta?: string; parentToolUseId?: string };
    if (ev.sessionId === sessionRef.current && ev.delta && !ev.parentToolUseId) ackRef.current?.textBegan();
    answer().onDelta(data);
  });
  useEvent('session:messages-delivered', (data) => ackRef.current?.onDelivered(data));
  useEvent('session:tool-use', (data) => answer().onToolUse(data));
  useEvent('session:result', (data) => {
    if ((data as { sessionId?: string }).sessionId === sessionRef.current) ackRef.current?.textBegan();
    answer().onResult(data);
  });
  useEvent('session:reply-sent-back', (data) => answer().onSentBack(data));
  // The socket was down (usually a restart of the server): the answer goes on without what it missed left out.
  useEvent('_ws:reconnected', (data) => {
    // A take said while it was away goes to its recordings now, voice mode open or not.
    void unheardTakes.save();
    void unheardTakes.takeUp();
    // A page back in front asks every store to read again (`resync`): nothing was dropped for that.
    if (!stateRef.current || (data as { resync?: unknown } | null)?.resync) return;
    void answer().reconnected(() => runningTexts(sessionRef.current, sentRef.current));
  });
  // A turn that ended while the server was away may never announce it: the session goes idle instead.
  useEvent('session:status-changed', (data) => {
    const ev = data as { sessionId?: string; process_status?: string };
    if (!stateRef.current || ev.sessionId !== sessionRef.current || !ev.process_status || ev.process_status === 'running') return;
    void answer().idle(() => runningTexts(sessionRef.current, sentRef.current));
  });

  useEffect(() => { takeUpUnheard(); }, []);
  // A page with words in the air is not reloaded or recycled under the person (utils/unsaved-work.ts).
  const holdsWords = state?.phase === 'transcribing' || (state?.phase === 'listening' && state.heard);
  useEffect(() => (holdsWords ? holdLiveTake() : undefined), [holdsWords]);

  // Another session, or the page going away: the conversation ends.
  useEffect(() => {
    sessionRef.current = sessionId;
    return () => stop();
  }, [sessionId, stop]);

  return { open: state !== null || opening, state, level, engine, engineNote, micError, micWarning, liveText, reading, start, stop, tap, replay, hearAgain: state && canHearAgain(state) ? hearAgain : null, stoppedRun };
}
