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
 *
 * What the person said is never dropped, since speech that is lost cannot be recovered. A take
 * that ends without becoming a message (an answer begins over soft words, a sound over an answer
 * is taken for a noise, a quiet minute, the conversation closes) is dropped only when nothing in
 * it was over the room. Otherwise it is heard aside (`hearAside`): its words wait over the
 * composer, never sent on their own, and one that cannot be heard keeps its recording and says so.
 * A take still being said is kept in the browser as far as it got, for a page that goes away.
 *
 * A dictation on this page has the same microphone: while one records, the conversation stands aside
 * (the machine's `dictating`), so what is said to a box is never a take, and it listens again when it ends.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLeanCallback } from './useLeanCallback';
import { useSetOnChange } from './useSetOnChange';
import { draftTranscribe, finalPassTimeoutMs, saveRecording, sttFailureMessage, transcribeAudio, warmupStt } from '../api/stt';
import { voiceAside, voiceCut, voiceStatus, warmUpVoice, type SpokenReply, type TtsEngineId, type VoiceStatus } from '../api/voice';
import { answerUnderWay, beginsAnswer, openVoice, reduceVoice, type VoiceEffect, type VoiceEvent, type VoiceState } from '../voice/conversation-machine';
import { reachesLastSound, someoneSpoke, voiceIn } from '../voice/someone-spoke';
import { CANCELLED_ROOM_LEAK, HELD_OFTEN_OPTIONS, HELD_TAKE_OPTIONS, LISTEN_OPTIONS, talkOverOptions, VoiceActivity } from '../voice/voice-activity';
import { VoiceMic } from '../voice/voice-mic';
import { StopWordOff } from '../voice/stop-word-off';
import { LiveWords } from '../voice/live-words';
import { HearAhead, type Heard } from '../voice/hear-ahead';
import type { Take } from '../voice/take-recorder';
import { TakeSound } from '../voice/take-sound';
import { HeldTake, tellTake, type AnswerAround } from '../voice/hold-numbers';
import { noteReadAloud } from '../voice/read-aloud-rows';
import { VoiceAnswer } from '../voice/voice-answer';
import { runningTexts, sentMessage, type SentMessage } from '../voice/running-texts';
import { AnswerDuck, DUCK_OPTIONS } from '../voice/answer-duck';
import { VoiceSpeaker, type Reading, type SpeakOutcome } from '../voice/voice-speaker';
import { takeUpUnheard, unheardTakes, VOICE_SURFACE, type Unheard } from '../voice/unheard-takes';
import { unsentLines, type UnsentLine, type UnsentLineText } from '../voice/unsent-lines';
import { blobToBase64 } from '../utils/blob-base64';
import { deadlineSignal } from '../utils/deadline-signal';
import { dictationMicOpen, holdCapture, holdLiveTake, onDictationChange } from '../utils/dictation-live';
import { watchMachineDictation } from '../voice/machine-dictation';
import { log } from '../utils/log';
import { newUserUuid } from '../utils/thread-tree';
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
/** Quiet this long after a loud sound that stopped the answer: is there a voice in it? Longer than the gap between two words. */
const NOISE_OVER_MS = 500;
/** The answer a noise held waits this long at most to go on for the engine's word that it was a "stop". */
const STOP_READ_MS = 500;
/**
 * A noise that keeps coming (someone typing) would hold a cancelled mic's answer again and again, each
 * time back at the start of the same sentence or clause. After this many holds close together (NOISE_FORGOTTEN_MS) in one answer whose take
 * held no words, the rest of that answer is heard with the stricter levels, which such a noise does not pass (a mic
 * that hears the speaker has those already: there a sound has to last longer, HELD_OFTEN_OPTIONS).
 */
const NOISE_HOLDS_MAX = 2;
/** Read on this long with nothing stopping it, the noises are over: a short "stop" is heard again as at the start. */
const NOISE_FORGOTTEN_MS = 20_000;
/** After this many through a mic that hears the speaker, the next one ends the reading: a room that loud, or an answer its own sound stops, would never let it end. */
const NOISE_HOLDS_END = 5;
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
/** A take that did not become a message could not be heard: it may hold words, and its recording is kept. */
const MAY_HOLD_WORDS_NOTE = 'This may have your words, not sent. Recording saved.';
/** Speech was heard and the engine found no words in it. */
const NO_WORDS_NOTE = 'No words found in what you said. Recording saved.';
/** The send was refused: the chat shows the message with its Retry (or sends it itself once the connection is back). */
const SEND_FAILED_NOTE = 'The message did not go out. It is kept in the chat.';
/** The send broke before the chat had the message. */
const SEND_BROKE_NOTE = 'The message did not go out. Its words are in the draft.';
const notSentNote = (words: string): string => `Heard, not sent: "${words}"`;
/**
 * A take being said is kept in the browser as far as it got this often at most, and less often as it grows (each
 * time holds all of it), though never less often than SO_FAR_AT_LEAST_MS. One nobody was heard talking in yet,
 * which only may hold words, starts later.
 */
const SO_FAR_EVERY_MS = 2_000;
const SO_FAR_SOFT_EVERY_MS = 5_000;
const SO_FAR_GROWTH = 0.25;
const SO_FAR_AT_LEAST_MS = 15_000;
/** Nothing of the running recording is kept yet. `ms`: how much of it the last part kept held; `since`: when something worth keeping began in it. */
const noneSoFar = (): { ms: number; nextAt: number; since: number | null } => ({ ms: 0, nextAt: 0, since: null });
/** How long the bar says that a sound under the answer was not read (longer than a slow engine takes over the next one, so the line stays while it keeps happening). */
const UNHEARD_SHOWN_MS = 8_000;
/** A sound this soon after the stop word cut the reading is the end of that word. */
const STOP_WORD_TAIL_MS = 800;
/** A take a sound over the answer opened is that sound's take while its speech begins this soon; words begun later are a reply of their own. */
const OVER_ANSWER_MS = 800;
/**
 * stop-word.ts `isStopPhrase` with the experiment `voice_stop_word` on; nothing with it off, or when it does not load.
 * `cut`: whatever the switch says, for a word so short that it was over when it cut the answer.
 */
const stopPhrase = (cut = false): Promise<((text: string) => boolean) | null> =>
  cut || experimentalOn('voice_stop_word') ? import('../voice/stop-word').then((m) => m.isStopPhrase, () => null) : Promise.resolve(null);
type SoundOf = Awaited<ReturnType<typeof someoneSpoke>>;
const saysTheAnswer = (text: string, cut: { said: string; coming: string }): Promise<boolean> =>
  import('../voice/answer-echo').then((m) => m.answersOwnWords(text, cut.said, cut.coming), () => false);
/** A recording that stood by while the engine read a take ends once the room was quiet this long after the session began to work (a gap between two words is shorter). */
const STANDBY_QUIET_MS = 1_000;
/** However the room sounds, it is not held longer than this: a take of its own opens when someone is heard talking. */
const STANDBY_AT_MOST_MS = 20_000;
const withoutWaitingNote = (note: string | null): string | null => (note === WAITING_NOTE || note === LOADING_NOTE ? null : note);
const withoutReadingNote = (note: string | null): string | null => (note === CUT_OFF_NOTE || note === NOT_READ_NOTE || note === NO_VOICE_NOTE ? null : withoutWaitingNote(note));

/** A take that did not become a message: its words, or the line that says its recording is kept (unsent-lines.ts). */
export type AsideTake = UnsentLine;

export interface VoiceConversation {
  /** Shown: opening the mic, or running. */
  open: boolean;
  state: VoiceState | null;
  /** Mic loudness 0..1, for the orb's ring. */
  level: number;
  /** Someone talks on while the take before is being sent or worked on: the recording that stands by holds their voice. */
  hearingMore: boolean;
  /** The session's CLI compacts its context now. */
  compacting: boolean;
  /** A short sound under the answer was not read just now (the stop word's listener: the engine refused it or was too slow): if it was "stop", nothing came of it. */
  unheard: boolean;
  /**
   * The stop word is asked for but cannot be heard now (stop-word-off.ts: the speech engine refuses its clips, no
   * listener came up or it ended itself, or the device's own voice reads the answer): saying "stop" does nothing.
   */
  stopWordOff: boolean;
  /** The voice answers are read with. */
  engine: TtsEngineId | null;
  /** One line when the voice changed on its own (the server voice failed). */
  engineNote: string | null;
  /** The line for when voice mode is not open: the mic could not open (permission, no device), or what was said as it closed is kept unheard. */
  micError: string | null;
  /** The open mic delivers no sound, or its device went away (mic-health.ts). */
  micWarning: string | null;
  /** What the person is saying now, drafted while they talk (shown in the composer); null between takes. */
  liveText: string | null;
  /** The piece of the answer being read aloud and how many of its characters were said; null when silent. */
  reading: Reading | null;
  /**
   * Where the reading stopped when the person cut it short (talked over it, tapped, said stop, stopped the
   * turn): the piece and how far it was said, as `reading` showed it at that moment. It stays through what
   * they say next, and goes when something is read again or they speak a second time. Null otherwise.
   */
  stoppedReading: Reading | null;
  start: () => void;
  stop: () => void;
  tap: () => void;
  /** Read the last answer again. */
  replay: () => void;
  /** The person stopped the session's turn from the bar: its answer is not read. */
  stoppedRun: () => void;
  /** The takes that did not become a message and have something to show, oldest first (a few at most). */
  asides: readonly AsideTake[];
  /** The words of that one go in the composer. */
  asideKeep: (id: number) => void;
  /** That one is heard once more. */
  asideRetry: (id: number) => void;
  /** That line goes away (the recording stays where it is kept). */
  asideDismiss: (id: number) => void;
}

type Box<T> = { readonly current: T };
/** Where the words of a take that did not become a message go: a line in its session, the composer (voice mode closed back to the keyboard), or a line wherever the person is now (they left the session). */
type TakeGoes = 'line' | 'box' | 'elsewhere';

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
  return `That was not transcribed, so it was not sent${where}: ${sttFailureMessage(err)}`;
}

function makeAnswer(session: Box<string>, state: Box<VoiceState | null>, gen: Box<number>, dispatch: (event: VoiceEvent) => void, began: () => void, lost: () => void): VoiceAnswer {
  return new VoiceAnswer({ sessionId: () => session.current, state: () => state.current, gen: () => gen.current, dispatch, began, lost, readAloud: (msgId) => noteReadAloud(session.current, msgId) });
}

export function useVoiceConversation(
  sessionId: string,
  /** `userUuid`: the uuid the message goes out under. */
  send: (text: string, userUuid?: string) => Promise<boolean>,
  /** Words of a take that was not sent on its own (a tap meant to pause on it): they go in the composer. */
  keep?: (text: string) => void,
): VoiceConversation {
  const [state, setState] = useState<VoiceState | null>(null);
  const [level, setLevel] = useState(0);
  const [hearingMore, setHearingMore] = useSetOnChange(false);
  const [compacting, setCompacting] = useSetOnChange(false);
  const [unheard, setUnheard] = useSetOnChange(false);
  const unheardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [stopWordOff, setStopWordOff] = useSetOnChange(false);
  /** What says that the stop word cannot be heard now; `stopWordOff` is what it says, for the bar. */
  const stopOffRef = useRef(new StopWordOff());
  /** The microphone the stop word is asked for beside (the experiment on, a mic the browser cancels); null when it is not. */
  const stopMicRef = useRef<VoiceMic | null>(null);
  /** That mic's listener: it is told where the speaker starts to sound after standing still (echo-delay.ts ANSWER_WAIT). */
  const stopListenerRef = useRef<{ answerBegins(at: number): void } | null>(null);
  const [engine, setEngine] = useState<TtsEngineId | null>(null);
  const [engineNote, setEngineNote] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [micWarning, setMicWarning] = useSetOnChange<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [liveText, setLiveText] = useState<string | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  // The page's lines (unsent-lines.ts) that are this session's, or no session's.
  const asides = useSyncExternalStore(unsentLines.subscribe, () => unsentLines.shownIn(sessionId));
  const [stoppedReading, setStoppedReading] = useState<Reading | null>(null);
  /**
   * The take that opened when the reading was cut short: speech in a later one takes `stoppedReading` away
   * (the words that cut it are said in this one). None (-1) when the stop word cut it: that word was the
   * person's say, so the next thing they say takes the line away, in whichever take.
   */
  const stoppedTakeRef = useRef(0);
  /** When the stop word cut the reading: a sound just after it is still that word, not the next thing they say. */
  const stopCutAtRef = useRef(0);
  /**
   * The take a sound over the answer opened (a talk-over, or the stop word), and when: its words may be the
   * stop itself (`onlyAsksToStop`). `between`: it opened between two pieces of the answer, where nothing was
   * being read to cut, so the session is told of the cut once the take turns out to be the stop.
   */
  const overAnswerRef = useRef({ take: 0, at: 0, between: false });
  /**
   * The take a sound over the answer opened and held it for, and what the answer was saying then, which the log's
   * numbers compare the take's words with (`heldNow`). Kept apart from `overAnswerRef`: speech that begins late in
   * the take clears that one, and the take's log rows still get their numbers. None for the stop word: it stopped the answer.
   */
  const heldForRef = useRef<{ take: number; around: AnswerAround } | null>(null);
  /** The take a talk-over cut the answer for (the machine's `talkedOver`): when, and what the answer had said and was about to say. */
  const talkedOverRef = useRef({ take: 0, at: 0, said: '', coming: '' });
  /** When loud time was last counted in the open take. */
  const loudAtRef = useRef(0);
  /** The take whose sound was asked for a voice at a quiet moment in it (`endIfNoise`), and the voice found. */
  const voiceInRef = useRef<{ take: number; voice: SoundOf | null }>({ take: 0, voice: null });
  /** `stoppedReading` holds a line now: the timer takes it away once, not at every sample. */
  const stoppedShownRef = useRef(false);
  /** The piece of the answer being read that was last seen with some of it said (since the reading began). */
  const lastReadRef = useRef<string | null>(null);

  const stateRef = useRef<VoiceState | null>(null);
  /** The rest of this answer will not be read: what is still queued of it does not take the note away. */
  const lostRef = useRef(false);
  /** The message sent last: what follows them in the transcript answers them. */
  const sentRef = useRef<SentMessage | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const micRef = useRef<VoiceMic | null>(null);
  const speakerRef = useRef<VoiceSpeaker | null>(null);
  const activityRef = useRef(new VoiceActivity(LISTEN_OPTIONS));
  /** Whether the open take may hold words: something in it was over the room (voice/take-sound.ts). */
  const takeSoundRef = useRef(new TakeSound());
  /** The same measure for the recording that stands by while the engine reads a take (take-recorder.ts `standby`). */
  const standbySoundRef = useRef(new TakeSound());
  const sendRef = useRef(send);
  sendRef.current = send;
  const keepRef = useRef(keep);
  keepRef.current = keep;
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
  /** When the answer last went on after a hold. */
  const wentOnAtRef = useRef(0);
  /** The answer the speaker holds was held for a dictation, not by a sound. */
  const heldForBoxRef = useRef(false);
  /**
   * Counts the answers, for the stop word's listener: a word still with the speech engine stops only the answer it was
   * said over. A new one begins with a message sent, with a turn the session starts itself, and where the machine
   * says so (`beginsAnswer`: read where none was under way, read right behind another, a replay). The pieces of one
   * answer are one answer.
   */
  const answerSeqRef = useRef(0);
  const newAnswer = () => {
    answerSeqRef.current++;
    // What the bar said of a sound that was not read was said of the answer before.
    setUnheard(false);
    if (unheardTimerRef.current) clearTimeout(unheardTimerRef.current);
    unheardTimerRef.current = null;
  };
  /** The rule that turns the answer down when the mic hears something (answer-duck.ts); it does nothing with the experiment off. */
  const duckRef = useRef<AnswerDuck | null>(null);
  /** The reading was stopped, but the turn may still say more that is read: a cut only once they say something or the turn ends with nothing more of it read. */
  const heldCutRef = useRef<{ sessionId: string; heard: string; unheard?: string | null } | null>(null);
  /** A cut report on its way to the server; null once it is there (or failed). */
  const cutReportRef = useRef<Promise<void> | null>(null);
  /** The answer beside a running step that is waited for (`answeredBeside`). */
  const besideRef = useRef<AbortController | null>(null);
  /** The message whose words beside the step they talked past before those began: the next answer covers it (`answeredBeside`). */
  const unsaidRef = useRef<string | null>(null);
  /** The words of an answer that waited to be read when they sent something new: they are not read any more, and the session is told so. */
  const unreadRef = useRef<string | null>(null);
  /** The words beside the step handed over last (`answeredBeside`). */
  const besideWordsRef = useRef<string | null>(null);
  /** The cut told since the last message went out. */
  const cutToldRef = useRef<{ heard: string; unheard?: string | null } | null>(null);
  const answerRef = useRef<VoiceAnswer | null>(null);
  /** Since when the room was quiet with a recording standing by and the session at work; null while someone may be talking. */
  const standbyQuietRef = useRef<number | null>(null);
  /** When the recording that stands by began. */
  const standbySinceRef = useRef(0);
  /** A take whose words were heard ahead of its end and are being sent now, its recording not kept yet; null otherwise. */
  const sentAheadRef = useRef<Unheard | null>(null);
  /** The take a talk-over opened: a sound set it off, so it may hold words whatever is heard in it afterwards. */
  const bySoundRef = useRef(0);
  /** The conversation (its `gen`) that closed back to the keyboard: the words of a take still being heard then go in the composer. */
  const boxGenRef = useRef(0);
  /** How long the take being said was when it was last kept so far, and when it is kept next. */
  const soFarRef = useRef(noneSoFar());
  const liveRef = useRef<LiveWords | null>(null);
  /** One round's clock, from the end of the person's words to the first sound of the answer (logged once per round). */
  const roundRef = useRef<{ at: number; marks: Record<string, number> } | null>(null);
  const mark = (name: string, extraMs = 0) => {
    const round = roundRef.current;
    if (round && round.marks[name] === undefined) round.marks[name] = Math.round(performance.now() - round.at + extraMs);
  };
  const live = () => (liveRef.current ??= new LiveWords((text) => {
    setLiveText((prev) => (prev === text ? prev : text));
  }));

  const aheadRef = useRef<HearAhead | null>(null);
  /** The take is transcribed while its pause is still being waited out (hear-ahead.ts). */
  const ahead = () => (aheadRef.current ??= new HearAhead({
    soFar: () => { live().giveWay(); return micRef.current?.takeSoFar() ?? Promise.resolve(null); },
    hear: hearTake,
    missed: (clip, audioMs) => log.info('voice', 'a take so far was not whole, its end is heard instead', { sessionId: sessionRef.current, format: clip.format, takeMs: Math.round(clip.ms), audioMs }),
    heard: (text) => {
      setLiveText((prev) => (prev === text ? prev : text));
    },
  }));

  // The soft cue while the turn works and nothing is said; any speech, a pause or a close stops it.
  // Softer on a mic the browser cancels the output from: at its usual loudness it costs the answer that
  // follows its talk-over. (Read from the refs: an effect may have dispatched again meanwhile.)
  /** What the answer said so far (the pieces before this one too: between two pieces the mic may still hear the last one), and what comes next in the piece being read. */
  const answerAround = () => {
    const now = speakerRef.current;
    const at = now?.reading();
    return { said: now?.heard() ?? '', coming: at ? at.text.slice(at.at) : '' };
  };
  const playCue = () => speakerRef.current?.waitingCue(stateRef.current?.phase === 'waiting', !!micRef.current?.echoCancelled);

  // One place every event goes through: reduce, keep, run the effects.
  const dispatch = useLeanCallback((event: VoiceEvent) => {
    const current = stateRef.current;
    if (!current) return;
    // Whether the open take may hold words, read before anything below starts the hearing afresh: speech was
    // heard in it, something in it was over the room, or a sound over an answer opened it.
    const mayHold = current.phase === 'listening' && (current.heard || takeHoldsSound() || bySoundRef.current === current.take);
    const step = reduceVoice(current, event);
    stateRef.current = step.state;
    setState(step.state);
    if (beginsAnswer(current, event, step.state)) newAnswer();
    if (event.type === 'barge-in' && step.state.take !== current.take) bySoundRef.current = step.state.take;
    // (Before the effects stop the voice and forget what it said.)
    // (Takes are counted from one again in the next conversation: what was found in one of this number is not this one's.)
    if (event.type === 'barge-in' && step.state.talkedOver) { talkedOverRef.current = { take: step.state.take, at: performance.now(), ...answerAround() }; voiceInRef.current = { take: 0, voice: null }; }
    // A sound over the answer (being read, or between two pieces of it) opened this take.
    const underAnswer = current.phase === 'speaking' || (current.phase === 'waiting' && !!current.turn && !!current.streamed);
    if ((event.type === 'barge-in' || event.type === 'stop-word') && underAnswer && step.state.take !== current.take) {
      overAnswerRef.current = { take: step.state.take, at: performance.now(), between: event.type === 'barge-in' && current.phase === 'waiting' };
      heldForRef.current = event.type === 'barge-in' ? { take: step.state.take, around: answerAround() } : null;
      // (The phrase list is on its way before the take's words are.)
      void stopPhrase();
    }
    // Speech that begins in it only later is not that sound: a reply of its own, whatever its words.
    else if (event.type === 'speech-start' && step.state.heard && !current.heard && overAnswerRef.current.take === step.state.take && performance.now() - overAnswerRef.current.at > OVER_ANSWER_MS) overAnswerRef.current = { take: 0, at: 0, between: false };
    // The person cut the reading short: where it stopped stays on screen (read here, before the effects stop the voice).
    // Not when nothing of the piece was said yet.
    // (A dictation that begins holds it: the line stands until the reading goes on.)
    const cutShort = event.type === 'barge-in' || event.type === 'tap' || event.type === 'stop-word' || event.type === 'run-stopped' || event.type === 'dictation';
    // The stop word cut the reading, or let go of an answer its own sound held: the word was the person's say.
    if (event.type === 'stop-word' && (current.phase === 'speaking' || current.hold)) { stoppedTakeRef.current = -1; stopCutAtRef.current = performance.now(); }
    if (current.phase === 'speaking' && step.state.phase !== 'speaking') {
      if (event.type !== 'stop-word') stoppedTakeRef.current = step.state.take;
      const stopped = cutShort ? whereReadingStopped() : null;
      stoppedShownRef.current = stopped !== null;
      setStoppedReading(stopped);
    }
    // The answer is over (not cut, not held for a sound): the next one begins with nothing of it read. A message sent and a replay do too.
    if (step.state.phase !== current.phase && step.state.phase === 'listening' && !step.state.hold && !cutShort) lastReadRef.current = null;
    // They speak again, after what they said when they cut it short: the line has done its work.
    if (event.type === 'speech-start' && step.state.heard && step.state.take !== stoppedTakeRef.current && performance.now() - stopCutAtRef.current > STOP_WORD_TAIL_MS) setStoppedReading(null);
    // The local voice's model leaves memory after ten quiet minutes: it wakes while they talk, for the first words back.
    // The engine that hears them leaves the same way, so it wakes too, before the first draft would load it.
    if (step.state.heard && !current.heard) { void warmUpVoice().catch(() => {}); warmupStt(); }
    // They speak: a line about a sound nobody was heard talking in has done its work.
    if (step.state.heard && !current.heard) unsentLines.spoke(sessionRef.current);
    if (step.state.phase !== current.phase) {
      // Leaving an answer: what the mic heard under it, the numbers the barge-in rules are tuned by, and
      // how many recordings began with a sound under it (each a recorder made: a count that climbs is a cost).
      // With the answer's dips on (a mic the browser cancels the output from): how many times it was turned down and for how long in all.
      // What the phase left and its event mean for the dips' budget is the rule's own decision (answer-duck.ts `left`).
      const dips = duckRef.current?.left({ phase: current.phase, event: event.type, cancelled: !!micRef.current?.echoCancelled, nowMs: performance.now() });
      const under = current.phase === 'speaking' ? { echo: activityRef.current.levels(), early: micRef.current?.earlyTakes ?? null, ...(dips ? { duck: dips } : {}) } : {};
      // A sound over it did this: what the loud stretch that counted as one was made of (hold-numbers.ts), so the
      // log tells a person from the answer's own echo afterwards. Numbers only. `take`: the one that sound opened, which
      // that take's own rows carry too; the output's latency as it is now (a headset may have been plugged in since the opening).
      const fired = event.type === 'barge-in' ? { take: step.state.take, fired: activityRef.current.fired(), outputLatencyMs: speakerRef.current?.outputLatencyMs ?? null } : {};
      log.info('voice', `${current.phase} -> ${step.state.phase}`, { sessionId: sessionRef.current, event: event.type, ...under, ...fired });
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
    if (step.state.phase === 'transcribing' && current.phase !== 'transcribing') { roundRef.current = { at: performance.now(), marks: {} }; }
    else if (event.type === 'transcribed') mark('transcribedMs');
    else if (event.type === 'piece' || event.type === 'reply') mark('answerMs');
    if (step.state.phase === 'paused' || step.state.phase === 'listening') roundRef.current = null;
    // A tap to say more while the voice waits for the rest of an answer it read part of: a cut too, once they do.
    if (event.type === 'tap' && current.phase === 'waiting' && current.streamed && step.state.listenFirst) reportCut(true);
    // The same for a stop word said while the voice waits for the rest of an answer it read part of.
    if (event.type === 'stop-word' && current.phase === 'waiting' && !!current.turn && !!current.streamed) reportCut();
    // The same word, heard by a take that opened there (`onlyAsksToStop`) instead of by the listener beside the mic.
    if (event.type === 'transcribed' && event.stop && step.state.take !== current.take && overAnswerRef.current.take === current.take && overAnswerRef.current.between) reportCut();
    // A tap can end a take in the middle of a word: that take is heard whole.
    if (event.type === 'tap') ahead().drop();
    // A dictation ended: what was said to its box is in no recording that begins from here on.
    if (current.dictating && !step.state.dictating) micRef.current?.forgetHeard();
    if (step.effects.some((effect) => effect.type === 'send')) {
      unsaidRef.current = answer().unsaidBeside() ?? unsaidRef.current;
      unreadRef.current = current.pending ?? null;
    }
    for (const effect of step.effects) runEffect(effect, mayHold, current.phase === 'listening' && current.heard, event.type === 'end-of-speech');
    // The turn ended with nothing more of it read, or left to read: it was cut there.
    if (event.type === 'reply' && !step.state.turn && !step.state.pending) tellHeldCut();
    // After the effects: a take the pause leaves is taken from the mic before it goes off.
    if (step.state.phase === 'paused' && current.phase !== 'paused') { leaveStandby(micRef.current); closeMic(); }
    playCue();
    // The live words stay while the take is heard and sent; they leave once it is out (or dropped).
    const after = stateRef.current;
    if (!after || (after.phase !== 'listening' && after.phase !== 'transcribing') || after.take !== current.take) live().clear();
    if (after?.phase !== 'listening' || after.take !== current.take) ahead().drop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * With the experiment `voice_stop_word`: a short "stop" said over the answer is listened for beside the mic
   * (stop-word-listener.ts) and cuts the answer (the machine's `stop-word`). It ends when the mic closes. Not listened
   * for when the answers are read by the device's own voice: that is not in what the page plays, so it cannot be
   * taken out of the mic. From the first line on the person may say "stop" and expect it heard, so whatever keeps
   * it from being heard is told to the bar (stop-word-off.ts).
   */
  const listenForStop = (mic: VoiceMic, gen: number) => {
    const ctx = ctxRef.current;
    const speaker = speakerRef.current;
    if (!ctx || !speaker || !mic.echoCancelled || !experimentalOn('voice_stop_word')) return;
    stopMicRef.current = mic;
    // The device's own voice reads every answer: the sampling below tells the bar while it does.
    if (!speaker.throughPage) return;
    const current = () => genRef.current === gen && micRef.current === mic;
    /** The listener hears the word, or cannot: told while this is still the conversation's microphone. */
    const hears = (word: boolean) => {
      if (!current()) return;
      stopOffRef.current.listener(!word);
      setStopWordOff(stopOffRef.current.off);
    };
    // Loaded only here: with the experiment off, none of the listener (its worker, its audio worklet) is fetched.
    void (async () => {
      const unprocessed = await mic.openUnprocessed(current);
      // No unprocessed stream of this microphone (the device gives only a processed one): the word is not heard.
      if (!unprocessed || !current()) { hears(false); return; }
      const { StopWordListener } = await import('../voice/stop-word-listener');
      const listener = await StopWordListener.open(ctx, unprocessed, speaker.output, {
        // Under an answer: being read through the page (the device's voice, taken as a fallback, is not subtracted),
        // held by a sound that stopped the voice, or waiting for its next piece.
        armed: () => {
          const s = stateRef.current;
          // (Never while a dictation records: a "stop" said to a box is the box's.)
          if (!current() || !s || s.dictating) return false;
          if (s.phase === 'speaking') return speakerRef.current?.outputLevel() !== null;
          return answerUnderWay(s);
        },
        answer: () => answerSeqRef.current,
        // Held by a sound that stopped the voice: the take that holds it names the hold (one take, one hold), and says whether speech began in it.
        hold: () => { const s = stateRef.current; return s?.hold ? { id: s.take, speech: s.heard } : null; },
        // What the answer itself says around where the voice is: a stop phrase in it is the speaker's, not the person's.
        // All that was said so far (the pieces before this one too: between two pieces nothing is being read, and
        // the mic may still hear the last one), and what comes next in the piece being read.
        answerText: answerAround,
        onStop: () => dispatch({ type: 'stop-word' }),
        // The listener ended itself (its worker failed): the second stream goes off again, and the word is not heard.
        onOff: () => {
          mic.closeUnprocessed();
          hears(false);
        },
        // The engine refuses the clips, or reads them again: the bar says that saying "stop" does nothing for as
        // long as that is so. Kept across answers: the listener tries the engine again by itself and tells when it hears.
        onReads: hears,
        // The engine did not read a sound under the answer (too slow, or it refused): the bar says so for a few seconds, so someone who
        // said "stop" and sees the answer go on knows to tap instead.
        onUnread: () => {
          if (!current()) return;
          setUnheard(true);
          if (unheardTimerRef.current) clearTimeout(unheardTimerRef.current);
          unheardTimerRef.current = setTimeout(() => setUnheard(false), UNHEARD_SHOWN_MS);
        },
        sessionId: () => sessionRef.current,
      });
      // No listener (a browser that cannot run one): the second stream has nothing to feed, and the word is not heard.
      if (listener) { mic.closesWith(listener); if (current()) stopListenerRef.current = listener; }
      else { mic.closeUnprocessed(); hears(false); }
    })().catch((err) => {
      mic.closeUnprocessed();
      hears(false);
      log.warn('voice', 'the stop word is not listened for', { sessionId: sessionRef.current, error: err instanceof Error ? err.message : String(err) });
    });
  };

  const closeMic = () => {
    micRef.current?.close();
    micRef.current = null;
    setLevel(0);
    setHearingMore(false);
    setUnheard(false);
    if (unheardTimerRef.current) clearTimeout(unheardTimerRef.current);
    unheardTimerRef.current = null;
    // The listener ended with the mic: the next mic's listener asks the engine afresh.
    stopListenerRef.current = null;
    stopMicRef.current = null;
    stopOffRef.current.clear();
    setStopWordOff(false);
  };

  /** The mic of the conversation `gen`, opened again after a pause; null when that conversation ended. */
  const reopenMic = (gen: number): Promise<VoiceMic | null> => {
    const ctx = ctxRef.current;
    if (!ctx) return Promise.resolve(null);
    if (micOpeningRef.current) return micOpeningRef.current;
    // Still this conversation, and not paused: asked just before the device is, so a tap that
    // pauses again before the listening look is drawn opens no microphone at all. (It may have moved
    // on from listening meanwhile, to a wait or an answer: a talk-over is heard there, so the mic stays.
    // A dictation that ended in between left it deaf under "Working on it", 2026-12-28.)
    const listening = () => genRef.current === gen && !!stateRef.current && stateRef.current.phase !== 'paused';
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

  /**
   * Where the answer's reading is now, for the line that stays when the person cuts it short. Between two
   * pieces, or in the first word of one, it is the piece before, read to its end. Null when nothing of the
   * answer was said yet.
   */
  const whereReadingStopped = (): Reading | null => {
    const now = speakerRef.current?.reading() ?? null;
    if (now && now.at > 0) return { text: now.text, at: now.at };
    const last = lastReadRef.current;
    return last ? { text: last, at: last.length } : null;
  };

  /**
   * Something in the open take was over the room, by either measure: take-sound.ts (8 dB over the room, which
   * finds a far softer voice in a quiet room) or the level near speech of voice-activity.ts (which finds a
   * voice in a room loud enough that 8 dB over it is more than that).
   */
  /**
   * A recording that stood by while the engine read the take before (take-recorder.ts `standby`) ends without
   * becoming a take: heard aside when something in it was over the room, dropped when nothing was.
   */
  /** A recording stands by while the engine reads the take before: someone who talks on meanwhile is in the next take. */
  const standBy = (mic: VoiceMic | null) => {
    mic?.standby();
    standbySoundRef.current.begin(takeSoundRef.current);
    standbyQuietRef.current = null;
    standbySinceRef.current = performance.now();
    soFarRef.current = noneSoFar();
  };

  const leaveStandby = (mic: VoiceMic | null, where: TakeGoes = 'line') => {
    if (!mic?.standingBy) return;
    standbyQuietRef.current = null;
    leaveTake(mic, standbySoundRef.current.sound, where);
  };

  /** Nobody talks in the recording that stands by any more, or nobody did for so long that it only holds the room. */
  const standbyIsOver = () => {
    const now = performance.now();
    return standbySoundRef.current.sound ? (standbySoundRef.current.stillMs(now) ?? 0) > STANDBY_QUIET_MS : now - standbySinceRef.current > TAKE_REFRESH_MS;
  };

  const takeHoldsSound = () => takeSoundRef.current.sound || activityRef.current.sound;

  /**
   * The open take, when a sound over the answer opened it: what the mic read in it up to now and what the answer
   * was saying then, for the numbers its log rows get (hold-numbers.ts `tellTake`). Read as the take ends.
   */
  const heldNow = (): HeldTake | undefined => {
    const by = heldForRef.current;
    return by && by.take === stateRef.current?.take ? new HeldTake(by.take, takeSoundRef.current.counts, by.around) : undefined;
  };

  /**
   * With the experiment `voice_stop_word`: the words of a take that a sound over the answer opened, when they
   * are nothing but a phrase that asks to stop (stop-word.ts), were the stop itself. The listener beside the
   * mic may have read the same word already, or reads it after the take was heard, or the mic has none (one
   * that hears the speaker): either way they are no message to the session. The machine cuts an answer the
   * take still holds, sends nothing and listens again (`transcribed` with `stop`).
   */
  const onlyAsksToStop = async (take: number, text: string, cut = false): Promise<boolean> => overAnswerRef.current.take === take && !!text.trim() && !!(await stopPhrase(cut))?.(text);

  /**
   * What the running recording holds so far is kept in the browser, for a page that goes away in the middle
   * of a sentence. `every` (null: nothing in it yet is worth keeping): no sooner than this long after
   * something worth keeping began in it, then as that grows. The quiet before it counts for neither: after a
   * minute of it the first part would hold none of their words, and the next would come a quarter of a minute later.
   */
  const keepSoFar = (mic: VoiceMic, now: number, every: number | null) => {
    if (every === null) return;
    const since = (soFarRef.current.since ??= now);
    if (now < soFarRef.current.nextAt || now - since < every) return;
    const part = mic.peekTake();
    if (!part || part.ms <= soFarRef.current.ms) return;
    unheardTakes.keepSoFar(part);
    soFarRef.current = { ms: part.ms, since, nextAt: now + Math.min(SO_FAR_AT_LEAST_MS, Math.max(every, (now - since) * SO_FAR_GROWTH)) };
  };

  /**
   * The recording that stands by is kept so far like an open take, once something in it was over the room:
   * they talked on while the engine read what they had just said, and the page went away before the next take
   * opened. (As often as a take speech was heard in: it lasts seconds, and it follows words of theirs.)
   */
  const keepStandbySoFar = (mic: VoiceMic, now: number) => {
    if (mic.standingBy && standbySoundRef.current.sound) keepSoFar(mic, now, SO_FAR_EVERY_MS);
  };

  /**
   * What came of a take that did not become a message is shown over the composer, voice mode open or not
   * (unsent-lines.ts). `sessionId`: the session it was said in; null when the person is no longer there (the
   * take was open when they left, or an earlier page left it), so it is told wherever they are.
   */
  const showAside = (take: Unheard, line: UnsentLineText, sessionId: string | null) => { unsentLines.add(take, line, sessionId); };

  /** Voice mode closed back to the keyboard: what came of a take that was open then goes in the composer, or the one line shown there says so. */
  const afterClose = (sessionId: string, text: string | null | undefined, note: string | null) => {
    if (sessionRef.current !== sessionId) return;
    const words = text?.trim();
    if (words) keepRef.current?.(words);
    else if (note) setMicError(note);
  };

  /**
   * A take that did not become a message is heard aside. Its words wait over the composer (`line`), or go in
   * it (`box`: the conversation closed back to the keyboard), and are never sent on their own.
   *
   * `spoke`: speech was heard in it. It is heard like any take, by the pass that keeps the recording
   * whatever comes of it, and no words found is said. Otherwise it only may hold words (a sound over the
   * room): it is heard by the pass that keeps nothing, so a cough or a minute of the room leaves no
   * recording, kept with its words when it has some, let go when it has none. Not heard at all, either
   * kind stays kept and the line says so. `reading`: the engine is on it already.
   *
   * `overAnswer` (what its words may still do): a loud sound over the answer opened it. With no words it leaves no
   * line, but its recording is kept to be heard again: a whisper is not told from a knock (until 2026-12-29 it was gone).
   *
   * `held`: a sound over the answer opened it (`heldNow`). Its log row says what the mic read while the answer was
   * held and what its words were, as numbers and true or false, never the words; a take that could not be read
   * says the first all the same.
   */
  const hearAside = (clip: Take, where: TakeGoes, spoke: boolean, sessionId: string, { overAnswer, reading, held }: { overAnswer?: (words: string) => Promise<boolean>; reading?: Promise<Heard | null>; held?: HeldTake } = {}) => {
    // The line's session: the one it was said in, or none when the person left it.
    const lineIn = where === 'line' ? sessionId : null;
    const kept = unheardTakes.add(clip);
    unheardTakes.endSoFar();
    const tell = (words: string, noWords: string | null) => {
      tellTake((row) => log.info('voice', 'a take that was not sent was heard aside', row), { sessionId, takeMs: Math.round(clip.ms), chars: words.length, where, spoke }, held, words);
      if (where === 'box') afterClose(sessionId, words, noWords);
      else if (words || noWords) showAside(kept, words ? { note: notSentNote(words), words } : { note: noWords!, words: null }, lineIn);
    };
    void (async () => {
      try {
        if (spoke) {
          const result = await unheardTakes.hear(kept);
          kept.recordingId ??= result.recordingId;
          tell((result.text ?? '').trim(), NO_WORDS_NOTE);
          return;
        }
        const heard = await unheardTakes.keepBack(kept, reading ?? hearTake(clip, new AbortController().signal));
        if (!heard) throw new Error('too long for the pass that keeps nothing');
        const words = heard.text.trim();
        if (words || overAnswer) void unheardTakes.during(kept, () => keepTake(clip, heard)).catch((err) => log.warn('voice', 'the recording of a take was not kept', { sessionId, error: err instanceof Error ? err.message : String(err) }));
        else unheardTakes.letGo(kept);
        if (!(words && await overAnswer?.(words))) tell(words, null);
      } catch (err) {
        tellTake((row) => log.warn('voice', 'a take that was not sent could not be heard aside: its recording is kept', row), { sessionId, takeMs: Math.round(clip.ms), error: err instanceof Error ? err.message : String(err) }, held, null);
        if (where === 'box') afterClose(sessionId, null, MAY_HOLD_WORDS_NOTE);
        else showAside(kept, { note: MAY_HOLD_WORDS_NOTE, words: null }, lineIn);
      }
    })();
  };

  /**
   * The open take ends without becoming a message (the machine's `leave-take`, a take started afresh
   * after a quiet minute, the conversation closing). `mayHoldWords`: something in it was over the room;
   * `spoke`: speech was heard in it.
   */
  const leaveTake = (mic: VoiceMic | null, mayHoldWords: boolean, where: TakeGoes = 'line', spoke = false, held?: HeldTake) => {
    if (!mic) return;
    // (A recorder the browser stopped by itself, the microphone gone, still hands over what it holds: not asked whether it runs.)
    if (!mayHoldWords) {
      mic.discardTake();
      unheardTakes.endSoFar();
      return;
    }
    // Read now: by the time the recorder hands the take over, another session may be shown.
    const sessionId = sessionRef.current;
    void mic.finishTake(activityRef.current.stillMs ?? 0).then((clip) => {
      if (clip) hearAside(clip, where, spoke, sessionId, { held });
      else unheardTakes.endSoFar();
    });
  };

  /**
   * A knock or a slammed door stopped the answer: once it is quiet, and no voice is in what the take holds, the take ends
   * there instead of after the pause that ends a sentence, so the answer goes on that much sooner. Asked once a take, and
   * again only when something was heard meanwhile; a voice in it stands for the whole take.
   */
  const endIfNoise = (mic: VoiceMic, s: VoiceState, now: number) => {
    const opened = talkedOverRef.current, loudAt = Math.max(opened.at, loudAtRef.current);
    if (!s.talkedOver || opened.take !== s.take || now - loudAt < NOISE_OVER_MS || voiceInRef.current.take === s.take) return;
    const asked = voiceInRef.current = { take: s.take, voice: null as SoundOf | null };
    const gen = genRef.current;
    void mic.takeSoFar().then(async (clip) => {
      const voice = clip && await someoneSpoke(clip, opened.at);
      if (voice?.spoke) { asked.voice = voice; return; }
      const is = stateRef.current;
      if (genRef.current !== gen || is?.phase !== 'listening' || is.take !== opened.take) return;
      if (Math.max(opened.at, loudAtRef.current) !== loudAt) { asked.take = 0; return; }
      // (Decoded up to that moment, or it waits for the pause: some browsers hand a take over a second behind.)
      if (voice && (voice.heardMs ?? 0) >= clip!.ms - NOISE_OVER_MS) dispatch({ type: is.heard ? 'end-of-speech' : 'take-quiet' });
    }, () => {});
  };

  const runEffect = (effect: VoiceEffect, mayHold = false, spoke = false, byPause = false) => {
    const mic = micRef.current;
    const gen = genRef.current;
    switch (effect.type) {
      case 'start-take':
        // The engine loads while they talk, not after (a cold local engine takes seconds).
        warmupStt();
        // A take that holds an answer listens with the levels that stopped it: the soft voice that did is still talking.
        activityRef.current.reset(stateRef.current?.hold && !stateRef.current.talkedOver ? HELD_TAKE_OPTIONS : LISTEN_OPTIONS);
        listenSinceRef.current = performance.now();
        // A recording that stood by while the engine read the take before is this take only for someone still talking
        // in it. What was said in it and ended would lie here with no pause to end it (a speech start is only
        // heard in a take), in front of the next words: it is heard aside now. A long one of the room alone goes.
        if (standbyIsOver()) leaveStandby(mic);
        // (A recording that stood by goes on as this take, and so does what is kept of it so far.)
        if (!mic?.standingBy) soFarRef.current = noneSoFar();
        takeSoundRef.current.begin();
        // A recording that stood by while the take before was read is this take: what was over the room in it counts for it.
        if (mic?.standingBy && standbySoundRef.current.sound) {
          bySoundRef.current = effect.take;
          // They may have just finished: with no more from them it is heard aside after seconds, not after the minute.
          if (!stateRef.current?.listenFirst) listenSinceRef.current -= TAKE_REFRESH_MS - LISTEN_FIRST_MS;
        }
        // A dictation records: this take is the box's, and nothing of it is recorded here (a take of its own opens when it ends).
        // A microphone closed by a pause opens all the same: when the dictation ends it is what hears them.
        if (stateRef.current?.dictating) {
          if (mic) mic.discardTake();
          else void reopenMic(gen);
          return;
        }
        if (mic) mic.startTake();
        else void reopenMic(gen).then((m) => {
          // Still this take: a tap or a pause in between started another one or none.
          if (m && genRef.current === gen && stateRef.current?.phase === 'listening' && stateRef.current.take === effect.take) {
            listenSinceRef.current = performance.now();
            m.startTake();
          }
        });
        return;
      case 'leave-take':
        // (`spoke`: speech was heard in it, which only a dictation that begins leaves unsent.)
        leaveTake(mic, mayHold, 'line', spoke, heldNow());
        return;
      case 'finish-take': {
        const take = effect.take;
        // A draft of this take still in the engine would be ahead of the take itself.
        live().giveWay();
        const claimed = ahead().claim(take);
        const sessionId = sessionRef.current;
        // A loud sound opened it: someone talking, or a noise, which its own sound says before any word is made of it.
        const opened = stateRef.current?.talkedOver && talkedOverRef.current.take === take ? talkedOverRef.current : null;
        // No speech start followed: a short sentence, a noise, or the answer itself.
        const cutBy = stateRef.current?.heard ? null : opened;
        const inIt = opened && voiceInRef.current.take === take ? voiceInRef.current.voice : null;
        const restMs = Math.max(0, performance.now() - loudAtRef.current);
        const quietMs = opened ? performance.now() - Math.max(opened.at, loudAtRef.current) : 0;
        // (Read now, as the take ends: the mic's counts go on with whatever is heard next.)
        const held = heldNow();
        // Nobody spoke: the answer the take holds goes on. One that is stopped again and again by nobody stays stopped, as a stop does.
        const nothingSaid = () => dispatch({ type: 'transcribed', take, text: '', ...(opened && stateRef.current?.hold && noiseHoldsRef.current >= NOISE_HOLDS_END ? { stop: true } : {}) });
        // The conversation closed while this take was heard: nothing is sent, and its recording is kept with its
        // words; closed back to the keyboard, those words go in the composer, and not heard is said there.
        // Closed another way (another session is shown): its words, or that it was not heard, wait over the composer.
        let kept: Unheard | null = null;
        const closed = (text: string | null | undefined, note: string | null = null) => {
          if (boxGenRef.current === gen) { afterClose(sessionId, text, note); return; }
          const words = text?.trim();
          if (kept && (words || note)) showAside(kept, words ? { note: notSentNote(words), words } : { note: note!, words: null }, null);
        };
        // The engine found no words in it: said over the composer, with the way to hear it again. After a tap
        // that meant to pause on a sound nobody was heard talking in, the line goes when they next speak.
        // So it does when it only may have been them (a voice in the sound that cut the answer, or little of one).
        // A noise with no voice in it is nobody's words, and no line; what may be a cough or a short sentence keeps
        // one line, the newest (until 2026-12-29 every cough and door left one, three together, and they stayed).
        const noWords = async (kept: Unheard, clip: Take, maybe: boolean) => {
          const s = stateRef.current;
          if (s?.phase !== 'transcribing' || s.take !== take) return;
          const passing = maybe || !!s.pauseIfEmpty;
          const voice = await voiceIn(clip, restMs);
          tellTake((row) => log.info('voice', 'no words were found in a take: how much voice was in it', row), { sessionId, takeMs: Math.round(clip.ms), voice }, held, '');
          // (One that goes when they next speak: they may be speaking already.)
          const goes = passing || voice === 'little', now = stateRef.current;
          if (voice === 'none' || (goes && now?.heard && now.take !== take)) return;
          showAside(kept, { note: NO_WORDS_NOTE, words: null, passing: goes, unclear: voice === 'unclear' }, sessionId);
        };
        void (async () => {
          try {
            const clip = await mic?.finishTake(byPause ? LISTEN_OPTIONS.endSilenceMs : activityRef.current.stillMs ?? 0);
            const voice = !clip || !opened ? null : inIt ?? await someoneSpoke(clip, opened.at);
            if (voice) log.info('voice', 'a loud sound opened this take: whether a voice was in it', { sessionId, takeMs: Math.round(clip!.ms), sinceMs: Math.round(performance.now() - opened!.at), speechStart: !cutBy, quietMs: Math.round(quietMs), ...voice });
            if (voice) held?.voiced(voice.voicedMs);
            // A speech start stands against a take that could not be decoded up to its last loud sound.
            const whole = voice && voice.voicedMs !== null && reachesLastSound(clip!.ms, voice.heardMs ?? 0, quietMs);
            const noVoice = !!voice && !voice.spoke && (whole || !!cutBy);
            // A "stop" said low and short has as little voice as a knock: the engine gets a moment to say so. It has read the
            // take ahead of its end, or reads it now (a hum in the room, or a clip that lacked its end, left nothing read ahead).
            const reading = noVoice ? (claimed ?? Promise.resolve(null)).catch(() => null).then((heard) => heard ?? hearTake(clip!, new AbortController().signal)) : undefined;
            const soon = reading ? await Promise.race([reading.catch(() => null), new Promise<null>((resolve) => setTimeout(resolve, STOP_READ_MS, null))]) : null;
            const saysStop = !!soon && await onlyAsksToStop(take, soon.text, true);
            if (clip && noVoice && !saysStop) {
              // Read aside all the same: a later "stop" still stops the answer that goes on.
              const over = answerSeqRef.current;
              const overAnswer = async (words: string) => {
                if (overAnswerRef.current.take !== take || !(await stopPhrase(true))?.(words)) return false;
                const is = stateRef.current;
                if (genRef.current !== gen || is?.take !== take || !(is.phase === 'speaking' || (is.phase === 'waiting' && is.turn && is.streamed)) || answerSeqRef.current !== over) return false;
                dispatch({ type: 'stop-word' });
                return true;
              };
              hearAside(clip, 'line', false, sessionId, { overAnswer, reading, held });
              if (genRef.current === gen) nothingSaid();
              return;
            }
            if (clip) kept = unheardTakes.add(clip);
            unheardTakes.endSoFar();
            if (genRef.current !== gen) {
              if (kept) void unheardTakes.hear(kept).then((result) => closed(result.text), () => closed(null, MAY_HOLD_WORDS_NOTE));
              return;
            }
            if (!clip || !kept) { dispatch({ type: 'transcribed', take, text: '' }); return; }
            const mine = kept;
            // The words of this take, to the machine: a message, unless they were the stop itself.
            const heardAs = async (text: string, ahead: boolean) => {
              const stop = await onlyAsksToStop(take, text, !!cutBy || saysStop);
              // What the mic heard of the answer itself, when that is what cut it: said there, never sent as theirs.
              const answers = cutBy && !stop && await saysTheAnswer(text, cutBy);
              if (answers && genRef.current === gen) {
                tellTake((row) => log.info('voice', 'the take that cut the answer holds the answer\'s own words: nothing is sent', row), { sessionId, chars: text.length }, held, text);
                showAside(mine, { note: notSentNote(text.trim()), words: text.trim() }, sessionId);
                nothingSaid();
                return;
              }
              if (genRef.current !== gen) { closed(stop ? null : text); return; }
              if (stop) {
                log.info('voice', 'the words of a take over the answer only ask to stop: the answer is cut, nothing is sent', { sessionId: sessionRef.current, chars: text.length });
                // (Its words go along: after a tap that meant to pause they wait in the composer, as any words do.)
                dispatch({ type: 'transcribed', take, text, stop: true });
                return;
              }
              if (!text.trim()) void noWords(mine, clip, !!cutBy);
              // The next thing they said after the stop word is on its way: the line of where the reading stopped has done its work.
              else if (stoppedTakeRef.current === -1) setStoppedReading(null);
              // Heard ahead, its words go out now and its recording is kept after: once the send is taken, a page that goes
              // away before the recording is kept must not say they were not sent (the `send` effect marks it).
              sentAheadRef.current = ahead && text.trim() ? mine : null;
              if (text.trim()) dispatch({ type: 'transcribed', take, text });
              else nothingSaid();
              sentAheadRef.current = null;
            };
            const hearWhole = () => unheardTakes.hear(mine);
            const keepHeard = (heard: Heard) => unheardTakes.during(mine, () => keepTake(clip, heard)).catch((err) => log.warn('voice', 'the recording of a take was not kept', { sessionId: sessionRef.current, error: err instanceof Error ? err.message : String(err) }));
            const early = saysStop ? soon : claimed ? await unheardTakes.keepBack(mine, claimed) : null;
            if (genRef.current !== gen) {
              if (early) { closed(early.text); void keepHeard(early); }
              else void hearWhole().then((result) => closed(result.text), () => closed(null, MAY_HOLD_WORDS_NOTE));
              return;
            }
            if (early) {
              if (roundRef.current) roundRef.current.marks.aheadEngineMs = early.ms;
              const told = heardAs(early.text, true);
              // Kept like any take: the pass that heard it keeps nothing.
              void keepHeard(early);
              await told;
              return;
            }
            const result = await hearWhole();
            if (genRef.current !== gen) { closed(result.text); return; }
            mine.recordingId ??= result.recordingId;
            await heardAs(result.text ?? '', false);
          } catch (err) {
            if (genRef.current !== gen) { closed(null, kept ? MAY_HOLD_WORDS_NOTE : null); return; }
            log.warn('voice', 'a take was not transcribed', { sessionId, take, kept: !!kept, error: err instanceof Error ? err.message : String(err) });
            const error = notHeard(err, kept);
            if (kept) showAside(kept, { note: error, words: null }, sessionId);
            dispatch({ type: 'transcribe-failed', take, error, kept: !!kept });
          }
        })();
        // The engine reads the take from here on. Someone who talks on meanwhile is recorded (the mic handed the
        // take over above, before the first wait): the next take begins with it. Not after a tap that meant to pause.
        if (!stateRef.current?.pauseIfEmpty) standBy(mic);
        return;
      }
      case 'send': {
        tellHeldCut();
        if (unsaidRef.current || unreadRef.current) unheardCut(unsaidRef.current ? besideWordsRef.current : unreadRef.current);
        unreadRef.current = null;
        cutToldRef.current = null;
        lastReadRef.current = null;
        speakerRef.current?.forget();
        // The local voice leaves memory after ten quiet minutes: it loads while the answer is thought out.
        // Its status names the local voice once the server has checked it: a conversation opened before that asks for it from the next answer on.
        void warmUpVoice().then((status) => { if (genRef.current === gen) speakerRef.current?.localVoiceNow(status); }, () => {});
        lostRef.current = false;
        setEngineNote(withoutReadingNote);
        const takeBack = answer().sent((turn) => speakerRef.current?.reopen(turn) ?? false);
        // What is read from here on answers these words: a stop word still with the speech engine was said over another answer.
        newAnswer();
        const userUuid = newUserUuid();
        sentRef.current = sentMessage(userUuid, Date.now(), sentRef.current);
        const sessionId = sessionRef.current;
        const sendNow = () => sendRef.current(effect.text, userUuid);
        // The take these words came from, when they were heard ahead of its recording being kept.
        const aheadOf = sentAheadRef.current;
        // Words over a held answer cut it in this same step: the cut is with the server before the message is.
        const cut = cutReportRef.current;
        const sending = cut
          ? Promise.race([cut, new Promise<void>((resolve) => setTimeout(resolve, CUT_REPORT_WAIT_MS))]).then(sendNow)
          : sendNow();
        const refused = (error: string) => { if (genRef.current === gen) dispatch({ type: 'send-failed', error, turn: takeBack() }); };
        void sending.then((ok) => {
          if (ok) mark('sentMs');
          if (ok && userUuid && genRef.current === gen && experimentalOn('voice_answer_beside')) void answeredBeside(effect.text, userUuid, gen);
          if (ok && aheadOf) unheardTakes.sent(aheadOf);
          if (!ok) refused(SEND_FAILED_NOTE);
        }, (err) => {
          // It broke before the chat had the message: the words go in the composer.
          log.warn('voice', 'a send broke: its words go in the composer', { sessionId, error: err instanceof Error ? err.message : String(err) });
          afterClose(sessionId, effect.text, null);
          refused(SEND_BROKE_NOTE);
        });
        return;
      }
      case 'speak':
        heldCutRef.current = null;
        say('speak', effect.text, gen);
        return;
      case 'enqueue':
        heldCutRef.current = null;
        say('enqueue', effect.text, gen);
        return;
      case 'hold-speaking': {
        // The sound that holds it began before it was reported (the loud time counted first), and the answer went on
        // under it meanwhile: the speaker looks for where the answer goes on from where the voice was when it began.
        // (Read before the take's effect resets the count.)
        const began = activityRef.current.loudSince;
        speakerRef.current?.hold(began === null ? 0 : performance.now() - began);
        heldForBoxRef.current = !!stateRef.current?.dictating;
        setEngineNote(withoutWaitingNote);
        return;
      }
      case 'resume-speaking': {
        const speaker = speakerRef.current;
        // The answer goes on: the mic is heard under it the way it is under a new answer, until noises have held it too often.
        // (A hold for a dictation was no noise: it is not counted as one.)
        const byNoise = !heldForBoxRef.current;
        heldForBoxRef.current = false;
        if (speaker?.resume()) {
          if (byNoise) noiseHoldsRef.current++;
          wentOnAtRef.current = performance.now();
          const often = noiseHoldsRef.current >= NOISE_HOLDS_MAX, cancelled = !!micRef.current?.echoCancelled;
          activityRef.current.reset(often && !cancelled ? HELD_OFTEN_OPTIONS : talkOverOptions(!often && cancelled));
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
        if (speaker && !speaker.idle) reportCut(effect.goesOn);
        speaker?.stop();
        // Nothing is waited for any more.
        setEngineNote(withoutWaitingNote);
        return;
      }
      case 'mute-turn':
        answer().mute();
        return;
      case 'mute-begun':
        answer().mute(true);
        return;
      case 'keep-words':
        log.info('voice', 'words of a take with no speech reported are kept in the composer', { sessionId: sessionRef.current, chars: effect.text.length });
        keepRef.current?.(effect.text);
        return;
    }
  };

  /** Say the words of a `speak` (now, instead of anything being said) or an `enqueue` (after it). */
  const say = (type: 'speak' | 'enqueue', text: string, gen: number) => {
    const reply = answer().wordsFor(text);
    const speaker = speakerRef.current;
    if (!reply || !speaker) { if (type === 'speak' || speaker?.idle) dispatch({ type: 'speech-done' }); return; }
    if (type === 'speak' || speaker.idle) {
      noiseHoldsRef.current = 0;
      activityRef.current.reset(talkOverOptions(!!micRef.current?.echoCancelled));
    }
    watchDrain(type === 'speak' ? speaker.say(reply) : speaker.enqueue(reply), speaker, gen);
  };

  /** The person cut the reading short: the session learns what they heard of it (with its next message). `goesOn`: not told yet (heldCutRef). */
  const reportCut = (goesOn = false, unheard: string | null = null) => {
    const heard = speakerRef.current?.heard() ?? '';
    // (Cut before its first sound: the words it was about to read.)
    heldCutRef.current = { sessionId: sessionRef.current, heard, unheard: unheard ?? (heard ? null : stateRef.current?.lastSpoken) };
    if (!goesOn) tellHeldCut();
  };
  /** Words the session was told are being read, or an answer of it, were not begun: it learns which. (It takes the place of a cut told since the last message, which may be of another answer, and says what that said too.) */
  const unheardCut = (unheard: string | null) => {
    const told = cutToldRef.current;
    if (!told) { reportCut(false, unheard); return; }
    if (!unheard) return;
    // (The voice has let go of the cut answer by now: how far it was heard is in what was told.)
    const heard = speakerRef.current?.heard() || told.heard;
    heldCutRef.current = { sessionId: sessionRef.current, heard, unheard: told.unheard && told.unheard !== unheard ? `${told.unheard} ${unheard}` : unheard };
    tellHeldCut();
  };
  const tellHeldCut = () => {
    if (!heldCutRef.current) return;
    const { sessionId, heard, unheard } = heldCutRef.current;
    heldCutRef.current = null;
    cutToldRef.current = { heard, unheard };
    log.info('voice', 'the reading was cut short', { sessionId, heardChars: heard.length, unheardChars: unheard?.length ?? 0 });
    const report = voiceCut(sessionId, heard, unheard).then(() => {}, (err) => log.warn('voice', 'the cut was not recorded', { sessionId, error: err instanceof Error ? err.message : String(err) }));
    cutReportRef.current = report;
    void report.then(() => { if (cutReportRef.current === report) cutReportRef.current = null; });
  };

  /**
   * The message waits for a step the session runs: the session answers beside that step meanwhile, and its words are
   * read now (an experiment, src/core/sessions/voice-aside.ts). A newer message, or the end of the conversation, ends the wait.
   */
  const answeredBeside = async (text: string, userUuid: string, gen: number) => {
    besideRef.current?.abort();
    const wait = new AbortController();
    besideRef.current = wait;
    const sessionId = sessionRef.current;
    const unsaid = unsaidRef.current;
    unsaidRef.current = null;
    try {
      const words = await voiceAside(sessionId, text, userUuid, wait.signal, unsaid);
      if (!words || wait.signal.aborted || genRef.current !== gen) return;
      // The session was told its words are being read: when they are not, it is told that too.
      besideWordsRef.current = words;
      if (!answer().sayBeside(words, userUuid)) void voiceCut(sessionId, '', words).catch(() => {});
    } catch (err) {
      if (!wait.signal.aborted) log.warn('voice', 'no answer beside the step', { sessionId, error: err instanceof Error ? err.message : String(err) });
    }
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
  const answer = (): VoiceAnswer => (answerRef.current ??= makeAnswer(sessionRef, stateRef, genRef, dispatch, () => { speakerRef.current?.forget(); newAnswer(); }, () => { lostRef.current = true; setEngineNote(CUT_OFF_NOTE); }));

  /**
   * The conversation ends. `toKeyboard`: the person went back to the keyboard in this session (the
   * bar's key), so what they were saying goes in the composer; otherwise the session or the page
   * is going away, and it is only kept with the recordings.
   */
  const close = useLeanCallback((toKeyboard: boolean) => {
    besideRef.current?.abort();
    const s = stateRef.current;
    const speaker = speakerRef.current;
    // In the middle of the answer: the session learns what was heard of it, as after any other cut.
    if (s && speaker && !speaker.idle && (s.phase === 'speaking' || s.hold)) reportCut();
    else if (heldCutRef.current) tellHeldCut();
    else if (s && answer().unsaidBeside()) unheardCut(besideWordsRef.current);
    cutToldRef.current = null;
    unsaidRef.current = null;
    // In the middle of a take: what was said is not dropped. One already being heard goes on to its words.
    if (s?.phase === 'listening') leaveTake(micRef.current, s.heard || takeHoldsSound() || bySoundRef.current === s.take, toKeyboard ? 'box' : 'elsewhere', s.heard);
    // (Only a conversation that was open ends a take here: the keeper is the page's one, and another panel's take may be going on.)
    // (A recording that stands by lets go of what was kept of it so far itself: once it is kept whole, when it is heard aside.)
    else if (micRef.current?.standingBy) leaveStandby(micRef.current, toKeyboard ? 'box' : 'elsewhere');
    else if (s) unheardTakes.endSoFar();
    boxGenRef.current = toKeyboard ? genRef.current : 0;
    genRef.current++;
    bySoundRef.current = 0;
    overAnswerRef.current = { take: 0, at: 0, between: false };
    heldForRef.current = null;
    setStoppedReading(null);
    lastReadRef.current = null;
    live().clear();
    aheadRef.current?.close();
    speakerRef.current?.stop();
    speakerRef.current = null;
    duckRef.current = null;
    const takesEnded = micRef.current?.takesEnded;
    micRef.current?.close();
    micRef.current = null;
    micOpeningRef.current = null;
    drainRef.current = null;
    answerRef.current?.reset();
    // (A take cut off in a word is still getting its last sound through the page's audio, take-recorder.ts.)
    const ctx = ctxRef.current;
    void Promise.resolve(takesEnded).then(() => ctx?.close()).catch(() => {});
    ctxRef.current = null;
    stateRef.current = null;
    setState(null);
    setOpening(false);
    setLevel(0);
    setHearingMore(false);
    setUnheard(false);
    if (unheardTimerRef.current) clearTimeout(unheardTimerRef.current);
    unheardTimerRef.current = null;
    stopListenerRef.current = null;
    stopMicRef.current = null;
    stopOffRef.current.clear();
    setStopWordOff(false);
    setMicWarning(null);
    setReading(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const stop = useLeanCallback(() => close(true), [close]);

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
      }, status?.byLanguage ?? {}, (inSeconds, begins) => {
        // The speaker starts to sound after standing still (not a later piece of the same run): the stop word's listener looks for the echo's delay anew there.
        if (genRef.current === gen && begins) stopListenerRef.current?.answerBegins(ctx.currentTime + inSeconds);
        // The first sound of the answer: how long the round took, step by step (read these lines to tune it).
        const round = roundRef.current;
        if (genRef.current !== gen || !round || round.marks.answerMs === undefined) return;
        mark('soundMs', inSeconds * 1000);
        roundRef.current = null;
        log.info('voice', 'round timings', { sessionId: sessionRef.current, engine: speakerRef.current?.currentEngine ?? tts, ...round.marks });
      }, {
        speed: status?.speed,
        sessionId: () => sessionRef.current,
        onCutOff: ({ text, begun }) => {
          if (genRef.current !== gen) return;
          setEngineNote(begun ? CUT_OFF_NOTE : NOT_READ_NOTE);
          // The session is told where the person stopped hearing; an answer nobody began to read was not cut short.
          if (begun) reportCut();
        },
        onWaiting: (loading) => {
          if (genRef.current === gen) setEngineNote(loading ? LOADING_NOTE : WAITING_NOTE);
        },
        onNoVoice: () => { if (genRef.current === gen) setEngineNote(NO_VOICE_NOTE); },
        // Something is read again: the note was about what came before it.
        onRead: (_read, text) => {
          if (genRef.current !== gen) return;
          answer().reads(text);
          if (!lostRef.current) setEngineNote(withoutReadingNote);
        },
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
      duckRef.current = new AnswerDuck(DUCK_OPTIONS, dips, (depth, holdMs) => speaker.duck(depth, holdMs));
      micRef.current = mic;
      listenForStop(mic, gen);
      // A new conversation may be in another room or on other devices: what the last one measured of the speaker is not kept.
      activityRef.current.forgetRoom(mic.echoCancelled ? CANCELLED_ROOM_LEAK : null);
      const step = openVoice();
      stateRef.current = step.state;
      setState(step.state);
      setOpening(false);
      log.info('voice', 'voice conversation opened', { sessionId: sessionRef.current, engine: tts, mic: mic.processing, outputLatencyMs: speaker.outputLatencyMs });
      for (const effect of step.effects) runEffect(effect);
      // Opened while a dictation records: it stands aside from its first sample.
      if (dictationMicOpen()) dispatch({ type: 'dictation', on: true });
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

  /**
   * What an earlier page left (it reloaded or closed in the middle of a sentence, or before a take was heard):
   * heard here, and its words wait over the composer of the panel that took it up. One with no words in it is
   * left with the recordings and not mentioned: what was kept so far may be a sound only.
   */
  const tellLeftBehind = () => {
    for (const take of unheardTakes.leftByEarlierPage()) {
      void unheardTakes.hear(take).then(
        (result) => {
          const words = (result.text ?? '').trim();
          log.info('voice', 'a take an earlier page left was heard', { sessionId: sessionRef.current, recordingId: take.recordingId, chars: words.length });
          if (words) showAside(take, { note: notSentNote(words), words }, null);
        },
        () => showAside(take, { note: MAY_HOLD_WORDS_NOTE, words: null }, null),
      );
    }
  };

  const asideKeep = useLeanCallback((id: number) => {
    const words = unsentLines.all().find((l) => l.id === id)?.words;
    if (!words) return;
    keepRef.current?.(words);
    unsentLines.remove(id);
  }, []);

  const asideRetry = useLeanCallback((id: number) => {
    const take = unsentLines.takeOf(id);
    // One press at a time: a second one before the server has the recording would upload it again.
    const done = take && unsentLines.hearing(id);
    if (!take || !done) return;
    void unheardTakes.hear(take).then(
      (result) => {
        const words = (result.text ?? '').trim();
        take.recordingId ??= result.recordingId;
        unsentLines.reword(id, words ? { note: notSentNote(words), words } : { note: NO_WORDS_NOTE, words: null });
      },
      (err) => unsentLines.reword(id, { note: notHeard(err, take), words: null }),
    ).finally(done);
  }, []);

  const asideDismiss = useLeanCallback((id: number) => unsentLines.remove(id), []);

  // A dictation's microphone opened or closed on this page (utils/dictation-live.ts): the machine stands aside, or listens again.
  const dictationTold = useLeanCallback(() => {
    const on = dictationMicOpen();
    // A recording that stood by is of before the dictation: it ends here, heard aside if anything was said in it.
    if (on && stateRef.current && !stateRef.current.dictating) leaveStandby(micRef.current);
    const was = !!stateRef.current?.dictating;
    dispatch({ type: 'dictation', on });
    // It ended while the engine still reads the take before: the recording stands by again, so what they say on to the voice is in the next take.
    const now = stateRef.current;
    if (!on && was && now?.phase === 'transcribing' && !now.pauseIfEmpty) standBy(micRef.current);
  }, [dispatch]);
  useEffect(() => onDictationChange(dictationTold), [dictationTold]);
  // A dictation elsewhere on this machine (the Mac's dictation key, another window) holds the same signal while the conversation is open.
  const conversing = state !== null;
  useEffect(() => (conversing ? watchMachineDictation() : undefined), [conversing]);

  // A take that picked up sound is never dropped by a tap (conversation-machine.ts).
  const tap = useLeanCallback(() => dispatch({ type: 'tap', sound: takeHoldsSound() }), [dispatch]);

  const stoppedRun = useLeanCallback(() => {
    besideRef.current?.abort();
    answer().runStopped();
    dispatch({ type: 'run-stopped' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  const replay = useLeanCallback(() => {
    const last = answer().last();
    if (!last) return;
    speakerRef.current?.reopen(last.turn);
    lastReadRef.current = null;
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
      // Something is read again (the answer goes on after a noise, a new one): the line is its own now.
      if (at && stoppedShownRef.current) { stoppedShownRef.current = false; setStoppedReading(null); }
      if (at && at.at > 0) lastReadRef.current = at.text;
      if (!mic || !s) return;
      // A dictation records: what the microphone hears is the box's, so none of it is measured, heard or kept here.
      if (s.dictating) { setLevel(0); setHearingMore(false); return; }
      const { rms, warning } = mic.sample();
      setMicWarning(warning);
      setLevel((prev) => prev * 0.6 + Math.min(1, rms * 4) * 0.4);
      // Someone talks on while the engine reads the take before, or just after: the recording that stands by has their voice.
      const more = (s.phase === 'transcribing' || s.phase === 'waiting') && mic.standingBy && standbySoundRef.current.sound;
      setHearingMore(more);
      const now = performance.now();
      if (s.phase === 'listening') {
        takeSoundRef.current.push(rms);
        const ev = activityRef.current.push(rms, now);
        loudAtRef.current = Math.max(loudAtRef.current, activityRef.current.loudAt ?? 0);
        const stillMs = activityRef.current.stillMs;
        // Quiet: what is said is all there, so the engine is left to the pass that hears it whole.
        if (stillMs === null || stillMs < DRAFTS_REST_MS) live().tick(mic, s, now);
        // Before the pause is told: a sound in this very sample drops what was heard ahead of it.
        if (s.heard || s.talkedOver) ahead().tick(s.take, stillMs);
        // They are talking, or may be (something was over the room): what the take holds so far is kept in the
        // browser, for a page that goes away in the middle of a sentence.
        endIfNoise(mic, s, now);
        keepSoFar(mic, now, s.heard ? SO_FAR_EVERY_MS : takeHoldsSound() || bySoundRef.current === s.take ? SO_FAR_SOFT_EVERY_MS : null);
        // (Speech begins: what was said so far is kept at the next sample, not when a soft sound before it had set.)
        if (ev === 'speech-start') { soFarRef.current.nextAt = 0; dispatch({ type: 'speech-start' }); }
        else if (ev === 'end-of-speech') dispatch({ type: 'end-of-speech' });
        else if (!s.heard && !activityRef.current.rising) {
          // Silence never pauses the conversation. A take they asked for and said nothing into gives way
          // again (sooner when it holds an answer: a noise set it off); a take that only waits is started
          // afresh now and then, so it never holds minutes of a room.
          const quietMs = now - listenSinceRef.current;
          if (s.listenFirst && quietMs > (s.hold && !s.talkedOver ? HOLD_QUIET_MS : LISTEN_FIRST_MS)) dispatch({ type: 'take-quiet' });
          // The take a talk-over opened holds what they said: the pause that ends any sentence ends it.
          else if (s.talkedOver && now - Math.max(listenSinceRef.current, loudAtRef.current) >= LISTEN_OPTIONS.endSilenceMs) dispatch({ type: 'take-quiet' });
          else if (quietMs > TAKE_REFRESH_MS) {
            // The minute that ends here is heard aside when anything in it was over the room.
            leaveTake(mic, takeHoldsSound() || bySoundRef.current === s.take);
            // The same take number goes on with a new recording: the sound that opened the old one is not in it.
            if (bySoundRef.current === s.take) bySoundRef.current = 0;
            if (overAnswerRef.current.take === s.take) overAnswerRef.current = { take: 0, at: 0, between: false };
            if (heldForRef.current?.take === s.take) heldForRef.current = null;
            takeSoundRef.current.begin();
            soFarRef.current = noneSoFar();
            mic.startTake();
            activityRef.current.reset(LISTEN_OPTIONS);
            listenSinceRef.current = now;
          }
        }
      } else if (s.phase === 'transcribing') {
        // The engine reads the take; what the mic picks up meanwhile is measured for the recording that stands by.
        if (mic.standingBy) { standbySoundRef.current.push(rms); keepStandbySoFar(mic, now); }
      } else if (s.phase === 'speaking' || s.phase === 'waiting') {
        // Talking over the answer, or while the session works on it, is heard the same way.
        const echo = speakerRef.current ? speakerRef.current.outputLevel() : 0;
        if (s.phase === 'speaking' && noiseHoldsRef.current && now - wentOnAtRef.current > NOISE_FORGOTTEN_MS && !activityRef.current.rising) {
          noiseHoldsRef.current = 0;
          activityRef.current.reset(talkOverOptions(!!mic.echoCancelled));
        }
        // With the stop word asked for: under the device's own voice (the server's failed, or there is none) it
        // cannot be heard, and the bar says so for as long as that voice reads.
        if (s.phase === 'speaking' && stopMicRef.current === mic) {
          stopOffRef.current.voice(echo);
          setStopWordOff(stopOffRef.current.off);
        }
        // The answer is held for the take to decide. Through a mic the browser cancels the output from a soft,
        // short sound sets it off, and a speech start tells a person. A mic that hears the speaker needs a long
        // loud stretch (`cut`): a short sentence is nearly over by then, and a slammed door is one too, so there
        // the sound itself is asked for a voice (someone-spoke.ts).
        // The mic hears it, so the take that opens then holds the sound from where it began (voice-mic.ts).
        // (While the answer is turned down, and just after, the sample teaches nothing of what the room leaks.)
        const talkOver = mic.hearTalkOver(activityRef.current, rms, now, echo, speakerRef.current?.dipped() ?? false);
        // A recording stood by while the engine read the take before. A talk-over opens a take with it (below);
        // while loud time is counted toward one it waits. Else it ends here: heard aside when something in it
        // was over the room (they said more and stopped), dropped when nothing was.
        if (mic.standingBy && !talkOver) {
          // Someone who talks on pauses between two words: while the session only works (nothing of its own is
          // said yet) the recording waits out a short quiet, so a sentence is not split where the engine was done.
          // (What is said in that quiet counts for it; a room that is never quiet does not hold it for the whole wait.)
          if (s.phase === 'waiting') standbySoundRef.current.push(rms);
          if (activityRef.current.rising) standbyQuietRef.current = null;
          else if (now - standbySinceRef.current > STANDBY_AT_MOST_MS) leaveStandby(mic);
          else if (s.phase === 'waiting' && now - (standbyQuietRef.current ??= now) < STANDBY_QUIET_MS) { /* still within the quiet */ }
          else leaveStandby(mic);
          // (Only one that still stands by after that.)
          keepStandbySoFar(mic, now);
        }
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
    answer().onDelta(data);
  });
  useEvent('config:changed', (data) => {
    const tts = (data as { config?: { tts?: { speed?: unknown } } } | null)?.config?.tts;
    if (tts) speakerRef.current?.setSpeed(typeof tts.speed === 'number' ? tts.speed : 1);
  });
  // The round's clock: when the session had their words.
  useEvent('session:messages-delivered', (data) => {
    if (stateRef.current?.phase === 'waiting' && (data as { sessionId?: string }).sessionId === sessionRef.current) mark('deliveredMs');
  });
  useEvent('session:tool-use', (data) => answer().onToolUse(data));
  // The call only begins: the sentence before it is said now, not once the whole call is written (1 to 3 s later).
  useEvent('session:tool-starting', (data) => answer().onToolUse(data));
  useEvent('session:result', (data) => {
    if ((data as { sessionId?: string }).sessionId === sessionRef.current) setCompacting(false);
    answer().onResult(data);
  });
  useEvent('session:reply-sent-back', (data) => answer().onSentBack(data));
  // The CLI compacts: the keys say so while the person waits. (Its row in the chat ends the same way.)
  useEvent('session:system-event', (data) => {
    const ev = data as { sessionId?: string; variant?: string; progress?: boolean };
    if (ev.sessionId === sessionRef.current && ev.variant === 'compact') setCompacting(ev.progress === true);
  });
  // The socket was down (usually a restart of the server): the answer goes on without what it missed left out.
  useEvent('_ws:reconnected', (data) => {
    // A take said while it was away goes to its recordings now, voice mode open or not.
    void unheardTakes.save();
    void unheardTakes.takeUp().then(tellLeftBehind);
    // A page back in front asks every store to read again (`resync`): nothing was dropped for that.
    if ((data as { resync?: unknown } | null)?.resync) return;
    // (Its end may be among what was missed.)
    setCompacting(false);
    if (!stateRef.current) return;
    void answer().reconnected(() => runningTexts(sessionRef.current, sentRef.current));
  });
  // A turn that ended while the server was away may never announce it: the session goes idle instead.
  useEvent('session:status-changed', (data) => {
    const ev = data as { sessionId?: string; process_status?: string };
    if (!stateRef.current || ev.sessionId !== sessionRef.current || !ev.process_status || ev.process_status === 'running') return;
    void answer().idle(() => runningTexts(sessionRef.current, sentRef.current));
  });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void takeUpUnheard()?.then(tellLeftBehind); }, []);
  // A page with words in the air is not reloaded or recycled under the person (utils/unsaved-work.ts).
  const holdsWords = state?.phase === 'transcribing' || (state?.phase === 'listening' && state.heard);
  useEffect(() => (holdsWords ? holdLiveTake() : undefined), [holdsWords]);
  // Open with nothing said, it loses nothing to a reload he asks for; a page never moves itself under it (utils/self-move.ts).
  const voiceOpen = state !== null || opening;
  useEffect(() => (voiceOpen ? holdCapture() : undefined), [voiceOpen]);

  // Another session, or the page going away: the conversation ends.
  useEffect(() => {
    sessionRef.current = sessionId;
    return () => close(false);
  }, [sessionId, close]);
  useEffect(() => { setCompacting(false); }, [sessionId, setCompacting]);

  return { open: state !== null || opening, state, level, hearingMore, compacting, unheard, stopWordOff, engine, engineNote, micError, micWarning, liveText, reading, stoppedReading, start, stop, tap, replay, stoppedRun, asides, asideKeep, asideRetry, asideDismiss };
}
