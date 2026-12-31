/**
 * Voice mode's speaker: says a reply piece by piece, and the pieces of an answer
 * still streaming as they come (`enqueue`).
 *
 * With a server voice (ElevenLabs), each piece's speech is fetched from
 * /api/v1/voice/speak, the next one while the current one plays, so the voice
 * starts after the first short piece instead of after the whole answer. Played
 * through Web Audio (the context voice mode opened on the person's click, so the
 * browser lets it sound). When the server has no voice, or ElevenLabs fails, the rest is
 * said with the device's own voice (device-voice.ts: only one made on this device). While
 * voice mode waits for words it plays the waiting cue (waiting-cue.ts) through the
 * same output.
 *
 * A piece the local voice streams (a PcmFeed, `audio/L16`) plays as it arrives:
 * each run of samples becomes a buffer scheduled right after the one before, so
 * the first sound comes as soon as the first chunk is made; the piece is done
 * when the stream ended and its last buffer finished.
 *
 * One answer, one voice. The server picks the engine for each piece on its own
 * (the local voice still loading at the first sentence, ready at the second), so
 * every piece carries the turn it is of (`SpokenReply.turn`, voice-answer.ts) and
 * the speaker keeps each turn's voice: the first piece of a turn is asked for
 * unpinned, what the server says read it is the turn's voice, and every later
 * piece of that turn names it. Another voice answering means the turn's could not
 * read that piece: the turn moves to that one and never back. A piece the device
 * says (the server failed it, or has no voice for it) gives the rest of the turn
 * to the device. An answer of the local voice is the exception, from its first piece on
 * (`local()`): when that voice cannot read it, no other one does. It is asked for again for as long as a restart of the server
 * takes (broken-piece.ts), and a piece whose stream broke off part way goes on, once, from
 * the last sentence or clause that surely began; when that fails too the reading ends
 * there and the screen says so. The next turn starts unpinned again, and Replay is read by the
 * voice its turn ended with.
 *
 * It also knows how far it has read (`reading()`, `heard()`): the pieces said to
 * their end, and how much of the one playing. Voice mode shows that over the
 * composer, and when the person cuts the reading short it tells the session what
 * they heard. The place inside a piece is the share of its sound that has played
 * (the device's own voice reports the word it is at), and it is never ahead of
 * the voice: it counts only sound that played (a stream waiting for its next
 * chunk does not move it), stops at the start of the word it falls in, and never
 * goes back within a piece.
 *
 * A talk-over holds the answer (`hold()`): the sound stops at once, and the piece
 * that was being read and the ones queued behind it are kept, with the place it
 * had reached. `resume()` goes on with that piece from the start of the sentence
 * or clause it was in (a noise set the hold off: what came before is not said
 * twice), then the rest; `stop()` drops it (the person said something). What goes
 * on is asked for as a piece of its own, in the turn's voice like every piece, and
 * the part before it stays said once for `reading()` and `heard()`. The sentence
 * or clause is the one the voice was in when the noise began, as heard (see
 * RESUME_BEHIND_S), and only where the place is exact: a piece whose length is
 * still an estimate goes on from its start. The audio context is never suspended
 * for it: the mic's analyser runs on the same one.
 *
 * With `duck` (the experiment `voice_answer_dip`, answer-duck.ts) every piece the
 * server reads, decoded bytes and streamed runs alike, goes through one gain before
 * the output is measured, so the answer can be turned down for a moment (`duck()`)
 * and what the detector compares the mic with is the level actually played. The
 * waiting cue is not an answer and does not go through it; the device's own voice
 * has no gain of ours, so nothing is done to it. Anything that starts after a
 * silence (a new answer, a resumed one) starts at the full level. Without `duck`
 * no gain exists and the path is as it always was.
 */

import { speakPiece, SpeakError, type ReadBy, type SpokenPiece, type SpokenReply, type TtsEngineId, type VoiceStatus } from '../api/voice';
import { log } from '../utils/log';
import { analyserRms } from './voice-mic';
import { estimatedSeconds } from './stream-reader';
import { joinSpoken } from './conversation-machine';
import { charsSaid, clauseStart, saidBy, saidUpTo, type Reading, type SaidAt } from './read-position';

export type { Reading } from './read-position';
import { CANCELLED_CUE_PEAK, CUE_PEAK, WaitingCue } from './waiting-cue';
import { deviceUtterance } from './device-voice';
import { PcmFeed } from './pcm-feed';
import { DuckGain } from './answer-duck';
import { askUntilAnswered, goesOnFrom, WAITS, type Waits } from './broken-piece';

/** How long after a dip the output's level is still no measure of the room (see `dipped()`). */
const DIP_TRAIL_S = 0.5;
/**
 * Where a held piece goes on from is looked for behind the place the voice is taken to be at when
 * the hold comes. Three parts, each for one thing (`rest()` adds them up):
 *
 * 1. The time since the noise began (`hold(noiseMs)`, from the hook). The hold comes after the
 *    noise: a talk-over takes 250 ms of loud time on a mic the browser cancels the output from
 *    (voice-activity.ts), and 460 to 530 ms were measured from a noise's beginning to the answer
 *    stopping. The words said in that time were under the noise, so they are read again.
 * 2. The output's latency (`ctx.outputLatency`, 0.1 to 0.3 s on a wireless headset; 0 where the
 *    browser reports none). The context's clock is that far ahead of what is heard.
 * 3. This much sound, for the error of the place itself. It is worked out from the share of the
 *    sound played, every word one beat (read-position.ts), and it runs ahead of the voice where a
 *    clause ends: measured 2026-12-22 on the speech of the sound-card harness (a piece of 227
 *    characters, 12.7 s), the place passed each of its four marks 0.4 to 0.55 s before the voice
 *    had said the last word in front of it (in a second piece it was within 0.2 s). All of the
 *    half second goes to that, which is why the two parts above are not taken out of it. A place
 *    the device's own voice reported is no estimate and gets none of this part.
 *
 * Going on from the next clause instead would leave words out that were never heard. The price is
 * one more clause said twice when the noise began within this much of a clause's start.
 */
const RESUME_BEHIND_S = 0.5;

export type SpeakOutcome = 'done' | 'stopped';

/**
 * A language's own cloud voice that cannot read a piece now (`tts_unavailable`)
 * has the rest of that turn said on the device and is asked again for the next turn; this many such turns in a row, or
 * any other failure, and the language is said on the device for the rest of the
 * conversation.
 */
const OWN_VOICE_MAX_MISSES = 3;
/** Turns whose voice is kept: far more than Replay and a turn refilling its queue across tool calls need. */
const TURNS_KEPT = 32;

/** What reads a turn: a server engine and its voice, or the device for the rest of it. */
interface TurnVoice {
  engine: TtsEngineId;
  /** '' for the device, and when the server named none. */
  voice: string;
  /** The voices this turn left (`voiceName`): it never goes back to one. */
  left: string[];
  /** The local voice stopped part way: nothing more of this turn is read (`endTurn`). */
  ended?: boolean;
  /** It ended before a word of it was read: the voice never came. */
  unread?: boolean;
}

const voiceName = (v: { engine: string; voice: string }): string => `${v.engine}/${v.voice}`;

/** One piece read aloud, by what: for the log, and for the tests of "one answer, one voice". */
export interface PieceRead {
  turn: number;
  /** null: a server voice that did not say which (an older server). */
  engine: TtsEngineId | null;
  voice: string;
  chars: number;
}

export interface SpeakerOptions {
  /** The session being read, for the log. */
  sessionId?: () => string;
  /** Every piece as its reading starts, and its words (never logged). */
  onRead?: (read: PieceRead, text: string) => void;
  /** The local voice stopped part way through an answer: the rest is not read (the caller says so on screen). */
  onCutOff?: (cut: { text: string; begun: boolean }) => void;
  /** The answer waits (it goes on, or `onCutOff` follows): the caller says why it is silent. `loading`: nothing of it was read yet. */
  onWaiting?: (loading: boolean) => void;
  /** This device has no voice of its own for a piece: it stays unread. */
  onNoVoice?: () => void;
  /** The answer goes through a gain of its own, so `duck()` can turn it down for a moment (answer-duck.ts). */
  duck?: boolean;
  /** How fast the device's own voice reads (the server's voice comes at its speed). */
  speed?: number;
  /** How long a piece is waited for (broken-piece.ts); a test makes it short. */
  waits?: Waits;
}
/**
 * How far ahead of now the first buffer of a streamed piece (or one after a gap)
 * is scheduled: room for the next chunk to come before this one runs out. A
 * buffer that came after the one before had ended (an underrun) doubles it, up
 * to STREAM_MAX_LEAD_S, for the rest of the conversation.
 */
const STREAM_LEAD_S = 0.2;
const STREAM_MAX_LEAD_S = 1.0;
/** A stream still running that already outlasts its estimate is taken to have this much more to come. */
const STREAM_MORE = 1.25;
/** How long past a piece's end its end event may take before the audio clock is asked. */
const END_GRACE_MS = 1_500;

/** The voice is silent this long for a piece the server does not answer: the screen says why. */
const WAITING_AFTER_MS = 800;
/** An answer whose first words take this long has a voice that still loads (they take 0.3 to 3 s otherwise). */
const LOADING_AFTER_MS = 4_000;

/** Pieces kept as said, for `heard()`: the session is told only the last words anyway. */
const SAID_KEPT = 12;

interface Playing {
  /** The words whose sound this is: the piece, or the rest of one that goes on after a hold. */
  text: string;
  /** The part of the piece said before the hold it goes on after ('' for a piece read from its start). */
  before: string;
  /** When its sound starts (context time), once known. */
  startedAt: number | null;
  /** How long its sound lasts: exact once known, an estimate from its words before. */
  seconds: number;
  /**
   * `seconds` is its real length: all of its sound was decoded, or its stream ended as it should.
   * Until then the length is an estimate (0.4 s a word), and the place worked out from it can be
   * more than a second ahead of the voice: good enough for `reading()`, not for leaving words out.
   */
  exact: boolean;
  /** The speed it is heard at. */
  speed: number;
  /** Where the sound scheduled so far ends (context time); null while none is. */
  until: number | null;
  /** Silence inside it so far: a stream that fell behind starts its next run later. */
  gap: number;
  /** The character of `text` the device's own voice is at, when it says so; fixed at the place a hold came. */
  chars: number | null;
  /** Every place the device's own voice reported and when (context time), oldest first: where it was a moment ago. */
  marks: SaidAt[];
  /** The furthest place in `text` reported, so it never goes back. */
  reached: number;
}

interface Queued {
  text: string;
  language: string;
  /** The turn it is of: all of a turn is read with one voice. */
  turn: number;
  /** The piece said before it, for a voice that keeps its tone across pieces. */
  previous?: string;
  /** It is the rest of a piece that was held: the part of that piece said before the hold (the piece is `before + text`). */
  before?: string;
  /** Its stream broke off once: this is what is left of it (or all of it, held since). It is not asked for a third time. */
  broke?: true;
  /** How much of the whole piece (`before + text`) the voice had said by then. */
  reached?: number;
  /** The server did not answer for it yet: it is asked again. */
  missed?: true;
  audio?: Promise<SpokenPiece>;
}

export class VoiceSpeaker {
  private run = 0;
  private abort: AbortController | null = null;
  /** Every buffer playing or scheduled (one for a whole piece, a run of them for a stream). */
  private sources = new Set<AudioBufferSourceNode>();
  /** The streamed piece being played, so stop() ends its reading too. */
  private feed: PcmFeed | null = null;
  private wake: (() => void) | null = null;
  /** Pieces not yet said, in order. */
  private queue: Queued[] = [];
  /** The last piece queued, for the next one's `previousText`. */
  private lastText: string | undefined;
  /** Resolves when the queue runs out ('done') or on stop() ('stopped'); null while idle. */
  private drain: { promise: Promise<SpeakOutcome>; resolve: (outcome: SpeakOutcome) => void } | null = null;
  /** The engine for the rest of this conversation: a server voice that failed is not tried again. */
  private engine: TtsEngineId;
  /** Everything played goes through it, so barge-in can tell the leak from the person. */
  private readonly out: AnalyserNode;
  private readonly outBuf: Float32Array<ArrayBuffer>;
  /** Where a piece's sound goes: the answer's own gain with `duck`, else `out` itself. */
  private readonly answerOut: AudioNode;
  /** The answer's level (see `duck()`); null without `duck`: no gain is in the path. */
  private readonly level: DuckGain | null;
  private readonly cue: WaitingCue;
  private deviceSpeaking = false;
  /** Nothing of the page's own audio has sounded since the queue last began to be read (`pump`): the next piece that does begins a sound. */
  private stoodStill = true;
  /** See SpeakerOptions.speed. */
  private speed: number;
  /** A language another server voice reads (`zh: 'qwen'`, the local voice), while it works. */
  private byLanguage: Record<string, TtsEngineId>;
  /** Misses in a row of each language's own voice (see OWN_VOICE_MAX_MISSES). */
  private ownMisses = new Map<string, number>();
  /** The lead a streamed piece starts with now (see STREAM_LEAD_S). */
  private streamLead = STREAM_LEAD_S;
  /**
   * The next piece may be fetched: the current one's audio is here and, when it
   * streams, its stream has ended. The local voice makes one piece at a time and
   * faster than it plays, so a fetch started earlier only waits in its line.
   */
  private prefetchOpen = true;
  /** Pieces said to their end since the last `forget()` or `stop()`. */
  private said: string[] = [];
  /** The piece being said now. */
  private playing: Playing | null = null;
  /**
   * The voice of each turn, oldest first. Kept across idle and stop(): a turn's
   * queue runs out during a tool call and fills again, and Replay comes after both.
   */
  private voices = new Map<number, TurnVoice>();
  /** Ids (below zero) for replies that name no turn: each is a turn of its own. */
  private ownTurn = 0;
  /** The piece the pump is on (its audio on its way, or sounding), so `hold()` can keep it. */
  private current: Queued | null = null;
  /** What is left of the piece being read, whose stream broke off (`askRest`). */
  private leftOver: Queued | null = null;
  /** The answer `hold()` keeps: the piece that was being read, then the ones queued behind it. */
  private held: Queued[] | null = null;
  /** A held answer that went on and has not sounded yet: what its log line says, and when it went on (`wentOnSounds`). */
  private wentOn: { from: number; at: number; of: number; askedAt: number } | null = null;

  constructor(
  private readonly ctx: AudioContext,
  engine: TtsEngineId,
  private readonly onEngineChange?: (engine: TtsEngineId, why: string) => void,
  byLanguage: Record<string, TtsEngineId> = {},
  /**
   * A piece's sound starts, `inSeconds` from now (a streamed piece is scheduled a moment ahead). `begins`: it is the
   * first the page plays since the speaker last stood still (a new answer, one going on after a gap or a hold), and
   * not one of the device's own voice, which the page does not play.
   */
  private readonly onSound?: (inSeconds: number, begins: boolean) => void,
  private readonly opts: SpeakerOptions = {},
) {
  this.engine = engine;
  this.speed = opts.speed ?? 1;
  this.byLanguage = { ...byLanguage };
  this.out = ctx.createAnalyser();
  this.out.fftSize = 2048;
  this.out.connect(ctx.destination);
  this.outBuf = new Float32Array(new ArrayBuffer(this.out.fftSize * 4));
  if (opts.duck) {
    // Before `out`, so the output's level is measured as played, turned down or not.
    const gain = ctx.createGain();
    gain.connect(this.out);
    this.answerOut = gain;
    this.level = new DuckGain(gain.gain);
  } else {
    this.answerOut = this.out;
    this.level = null;
  }
  this.cue = new WaitingCue(ctx, this.out);
}

  /**
   * The answer down to `depth` of its level for `holdMs`, then back up by itself (ramps, on the
   * audio clock). Answers false, and does nothing, when no sound of the answer goes through the
   * gain: without `duck`, in a gap between pieces, and under the device's own voice.
   */
  duck(depth: number, holdMs: number): boolean {
    if (!this.level || this.deviceSpeaking || !this.sources.size) return false;
    this.level.down(depth, holdMs / 1000, this.ctx.currentTime);
    return true;
  }

  /**
   * The answer is turned down now, or was in the last half second: what the output's level reads
   * then says nothing of what the room leaks (the detector's measure of the output trails a dip
   * by about that long, voice-activity.ts). Always false without `duck`.
   */
  dipped(): boolean {
    return this.level?.lowWithin(this.ctx.currentTime, DIP_TRAIL_S) ?? false;
  }

  /** The node everything this speaker plays through the page goes through (the device's own voice does not). */
  get output(): AudioNode {
    return this.out;
  }

  /** The output's loudness now: 0 when silent, null while the device's voice speaks (not measurable). */
  outputLevel(): number | null {
    if (this.deviceSpeaking) return null;
    if (!this.sources.size && !this.cue.playing) return 0;
    return analyserRms(this.out, this.outBuf);
  }

  get currentEngine(): TtsEngineId {
    return this.engine;
  }

  /** A server voice reads some language here: its sound is in what the page plays (the device's own voice is not). */
  get throughPage(): boolean {
    return this.engine !== 'device' || Object.values(this.byLanguage).some((id) => id !== 'device');
  }

  /**
   * What the server says of the local voice now, for the next answers: named, it reads them; turned
   * off, it is not waited for. Merely not named is neither (a restart names none for a moment).
   */
  localVoiceNow(status: Pick<VoiceStatus, 'engines' | 'byLanguage' | 'speed'>): void {
    this.speed = status.speed ?? this.speed;
    const state = status.engines?.find((e) => e.id === 'qwen')?.state;
    if (state === 'off' || state === 'not-chosen') {
      for (const [lang, id] of Object.entries(this.byLanguage)) if (id === 'qwen') delete this.byLanguage[lang];
    }
    for (const [lang, id] of Object.entries(status.byLanguage ?? {})) if (id === 'qwen') this.byLanguage[lang] = id;
  }

  /** The settings' speed changed: the next sentence is read at it, so one the local voice already made at the old speed is asked for again. */
  setSpeed(speed: number): void {
    if (speed === this.speed) return;
    this.speed = speed;
    const next = this.queue[0];
    if (!next?.audio || next.broke || !this.abort || !this.local(next)) return;
    void next.audio.then(({ audio }) => { if (audio instanceof PcmFeed) audio.cancel(); }, () => {});
    delete next.audio;
    this.prefetch(this.abort.signal);
  }

  /** The language key `byLanguage` is read with ('zh' for 'zh-CN'). */
  private static lang(language: string): string {
    return language.toLowerCase().split('-')[0] ?? '';
  }

  /** The server reads this piece: the conversation's server voice, or a voice of its own language. */
  private served(item: Queued): boolean {
    // The device said a piece of this turn: it says the rest of it.
    if (this.voices.get(item.turn)?.engine === 'device') return false;
    if (this.engine !== 'device') return true;
    const own = this.byLanguage[VoiceSpeaker.lang(item.language)];
    return !!own && own !== 'device';
  }

  /**
   * The local voice reads this piece, or nothing does: it reads the turn, or it is the language's
   * voice and nothing of the turn was read yet. While it loads the answer waits for it. (Beside
   * ElevenLabs, which the user chose, the server has that one read what the local voice cannot begin.)
   */
  private local(item: Queued): boolean {
    const voice = this.voices.get(item.turn);
    return voice ? voice.engine === 'qwen' : this.engine === 'device' && this.byLanguage[VoiceSpeaker.lang(item.language)] === 'qwen';
  }

  /** Nothing is being said or waits to be (a held answer waits). */
  get idle(): boolean {
    return this.drain === null;
  }

  /**
   * The piece being said now and how far into it the voice is; null when nothing sounds. A piece
   * that goes on after a hold is the whole piece here, the part before the hold said already.
   */
  reading(): Reading | null {
    const p = this.playing;
    // A piece whose sound has not started (its audio is on its way) is not being said yet; one that goes on after a hold or a break is, up to where it was.
    if (!p || (p.startedAt === null && !p.before && !p.reached)) return null;
    p.reached = Math.max(p.reached, this.place(p));
    return { text: p.before + p.text, at: p.before.length + p.reached };
  }

  /**
   * How many characters of the sound playing were said: now, or `agoS` seconds ago on the clock,
   * and for a place worked out from the clock `behindS` of sound before that (see RESUME_BEHIND_S).
   */
  private place(p: Playing, agoS = 0, behindS = 0): number {
    if (p.startedAt === null) return 0;
    const then = this.ctx.currentTime - agoS;
    // The device's voice said where it is: that, or the last place it had said by then.
    if (p.chars !== null) return Math.min(p.text.length, agoS > 0 && p.marks.length ? saidBy(p.marks, then) : p.chars);
    if (p.seconds <= 0) return 0;
    // Only sound that played counts: not the wait for a stream's next chunk, nor the gaps before it.
    const played = Math.min(then, p.until ?? then) - p.startedAt - p.gap - behindS;
    const share = Math.max(0, Math.min(1, played / p.seconds));
    return saidUpTo(p.text, charsSaid(p.text, share));
  }

  /** How far the context's clock is ahead of what is heard, in seconds: 0 where the browser reports none. */
  private outputLatency(): number {
    const latency: unknown = this.ctx.outputLatency;
    return typeof latency === 'number' && Number.isFinite(latency) && latency > 0 ? latency : 0;
  }

  /** The same in ms, for a log row; null where the browser reports none. */
  get outputLatencyMs(): number | null {
    const latency = this.outputLatency();
    return latency > 0 ? Math.round(latency * 1000) : null;
  }

  /** What was said since the last `forget()` or `stop()`: the whole pieces, and the one playing up to where it is. */
  heard(): string {
    const now = this.reading();
    const part = now ? now.text.slice(0, now.at).trimEnd() : '';
    const parts = part ? [...this.said, part] : this.said;
    return parts.length ? parts.reduce(joinSpoken) : '';
  }

  /** A new message went out: what was said before it is another answer's. */
  forget(): void {
    this.said = [];
  }

  /** The waiting cue on or off; any speech turns it off. `cancelled`: the mic's browser cancels the output, so the cue is softer (waiting-cue.ts). */
  waitingCue(on: boolean, cancelled = false): void {
    if (on && this.idle) this.cue.start(cancelled ? CANCELLED_CUE_PEAK : CUE_PEAK);
    else this.cue.stop();
  }

  /** The mic hears something over the waiting cue: the swell sounding gives way, and the next one, where the voicing has one, still comes (waiting-cue.ts). */
  hushCue(): void {
    this.cue.hush();
  }

  /** Say `reply` now, instead of anything being said; resolves when it is done or `stop()` was called. */
  say(reply: SpokenReply): Promise<SpeakOutcome> {
    this.stop();
    return this.enqueue(reply);
  }

  /**
   * Say `reply` after what is being said (now, when nothing is). Returns the promise
   * of the whole queue: the same one for every piece added while it plays.
   */
  enqueue(reply: SpokenReply): Promise<SpeakOutcome> {
    this.cue.stop();
    const turn = reply.turn ?? --this.ownTurn;
    for (const text of reply.chunks.length ? reply.chunks : [reply.text]) {
      this.queue.push({ text, language: reply.language, turn, ...(this.lastText ? { previous: this.lastText } : {}) });
      this.lastText = text;
    }
    if (this.drain) {
      // One is playing or on its way: the next piece's audio starts as soon as it may, so it adds no silence.
      if (this.abort) this.prefetch(this.abort.signal);
      return this.drain.promise;
    }
    let resolve!: (outcome: SpeakOutcome) => void;
    const promise = new Promise<SpeakOutcome>((r) => { resolve = r; });
    const drain = { promise, resolve };
    this.drain = drain;
    const abort = new AbortController();
    this.abort = abort;
    // The answer before may have ended while it was down: this one starts at the full level.
    this.level?.full(this.ctx.currentTime);
    void this.pump(this.run, drain, abort.signal);
    return promise;
  }

  /** Starts the next piece's audio, once the current one allows it (prefetchOpen). */
  private prefetch(signal: AbortSignal): void {
    const next = this.queue[0];
    if (this.prefetchOpen && next && !signal.aborted) this.fetch(next, this.queue[1], signal);
  }

  /** Starts the audio of a queued piece, once (the server voice only). */
  private fetch(item: Queued, next: Queued | undefined, signal: AbortSignal): void {
    if (!this.served(item) || item.audio) return;
    // A turn's first piece goes unpinned (the server picks); every later one names what read it.
    // Never two unpinned pieces of one turn: a piece is fetched only once the one before it answered.
    const voice = this.voices.get(item.turn);
    const ask = (withinMs = 0) => speakPiece({
      text: item.text,
      language: item.language,
      ...(item.previous ? { previousText: item.previous } : {}),
      ...(next ? { nextText: next.text } : {}),
      ...(voice && voice.engine !== 'device' ? { engine: voice.engine, ...(voice.voice ? { voice: voice.voice } : {}) } : {}),
    }, signal, ...(withinMs > 0 ? [withinMs] : []));
    // An answer of the local voice waits for it (loading, a restart of the server): no other voice may read it.
    item.audio = item.broke || this.local(item) ? askUntilAnswered(ask, signal, { broke: item.broke, waits: this.opts.waits ?? WAITS, onMiss: () => { item.missed = true; } }) : ask();
    item.audio.catch(() => {});
  }

  private async pump(run: number, drain: NonNullable<VoiceSpeaker['drain']>, signal: AbortSignal): Promise<void> {
    this.stoodStill = true;
    for (let i = 0; run === this.run; i++) {
      const item = this.queue.shift();
      if (!item) break;
      if (this.voices.get(item.turn)?.ended) continue;
      this.current = item;
      this.playing = { text: item.text, before: item.before ?? '', startedAt: null, seconds: estimatedSeconds(item.text), exact: false, speed: 1, until: null, gap: 0, chars: null, marks: [], reached: Math.max(0, (item.reached ?? 0) - (item.before?.length ?? 0)) };
      this.prefetchOpen = !this.served(item);
      if (this.served(item)) {
        const ownVoice = this.engine === 'device';
        this.fetch(item, this.queue[0], signal);
        const loading = this.local(item) && (this.voices.get(item.turn)?.unread ?? !this.voices.has(item.turn));
        const since = performance.now();
        const waiting = setInterval(() => {
          if (run === this.run && (loading ? performance.now() - since >= LOADING_AFTER_MS : item.broke || item.missed)) this.opts.onWaiting?.(loading);
        }, WAITING_AFTER_MS);
        try {
          const { audio, readBy, speed = 1 } = await item.audio!.finally(() => clearInterval(waiting));
          if (run !== this.run) return;
          if (this.playing) { this.playing.seconds /= speed; this.playing.speed = speed; }
          // Before the next piece is fetched: it names this turn's voice.
          if (this.holds(item, readBy)) {
            // The next piece's audio comes while this one plays: after its stream ended, for a streamed one.
            if (audio instanceof PcmFeed) {
              void audio.done.then(() => {
                if (run !== this.run) return;
                // The rest of a piece that broke off comes before the piece after it.
                // Broken off twice: the turn ends, and nothing more of it is asked for.
                if (audio.failed) { if (!item.broke) this.askRest(item, audio, signal); return; }
                this.prefetchOpen = true;
                this.prefetch(signal);
              });
            } else {
              this.prefetchOpen = true;
              this.prefetch(signal);
            }
            if (ownVoice) this.ownMisses.delete(VoiceSpeaker.lang(item.language));
            // Noted once its sound is certain: a feed has its first audio, bytes must decode first.
            const read = () => this.pieceRead(item, readBy?.engine ?? null, readBy?.voice ?? '');
            if (audio instanceof PcmFeed) read();
            const whole = audio instanceof PcmFeed ? await this.playFeed(audio, run) : (await this.playBytes(audio, run, read), true);
            if (run !== this.run) return;
            if (whole) { this.pieceSaid(run, item, true); continue; }
            const at = this.reading()?.at ?? 0;
            const rest = this.leftOver;
            this.leftOver = null;
            // Itself, not a copy: its request is out already and marks it (`missed`).
            if (rest) { rest.reached = at; this.queue.unshift(rest); continue; }
            this.endTurn({ ...item, reached: at }, new Error('it broke off twice'));
            this.prefetchOpen = true;
            continue;
          }
          if (audio instanceof PcmFeed) audio.cancel();
          // Another voice answered for the local one (an older server): not played either.
          if (this.voices.get(item.turn)?.engine === 'qwen') {
            this.endTurn(item, new Error(`${readBy ? voiceName(readBy) : 'another voice'} answered for it`));
            this.prefetchOpen = true;
            continue;
          }
          // Read by a voice this turn already left: not played, the device says it and the rest.
          this.toDevice(item.turn);
          this.prefetchOpen = true;
        } catch (err) {
          if (run !== this.run || signal.aborted) return;
          if (item.broke || this.local(item)) {
            this.endTurn(item, err);
            this.prefetchOpen = true;
            continue;
          }
          // First: a piece fetched from here on is the device's.
          this.toDevice(item.turn);
          this.prefetchOpen = true;
          const why = err instanceof Error ? err.message : String(err);
          log.warn('voice', 'server voice failed: the device speaks instead', { error: why, piece: i });
          if (ownVoice) this.ownVoiceMissed(VoiceSpeaker.lang(item.language), err);
          else if (!(err instanceof SpeakError) || err.fallback) {
            this.engine = 'device';
            this.onEngineChange?.('device', why);
          }
        }
      }
      this.toDevice(item.turn);
      this.pieceSaid(run, item, await this.sayOnDevice(item, run));
    }
    if (run !== this.run || this.drain !== drain) return;
    // An answer that went on and ran out with no sound at all (a device with no voice): its line is still written.
    this.wentOnSounds(null);
    this.current = null;
    this.drain = null;
    this.abort = null;
    drain.resolve('done');
  }

  /**
   * The voice that answered a piece is its turn's from now on. Another one than
   * the turn's means the turn's could not read this piece: the turn moves to it,
   * said once in the log. False, and the piece is not played: a voice the turn
   * already left answered (the device says the rest: no turn goes A, B, A), or
   * another one than the local voice the turn began with (the turn ends there).
   */
  private holds(item: Queued, readBy: ReadBy | null): boolean {
    if (!readBy) return true;
    const now = this.voices.get(item.turn);
    if (!now) {
      this.keepVoice(item.turn, { ...readBy, left: [] });
      return true;
    }
    if (now.engine === 'device') return false;
    // A voice the server did not name (an older one) is no other voice.
    if (now.engine === readBy.engine && (!now.voice || !readBy.voice || now.voice === readBy.voice)) {
      now.voice ||= readBy.voice;
      delete now.unread;
      return true;
    }
    if (now.engine === 'qwen') return false;
    const from = voiceName(now);
    const to = voiceName(readBy);
    if (now.left.includes(to)) {
      log.warn('voice', 'a voice this turn left answered again: the device says the rest of the turn', { turn: item.turn, from, to });
      return false;
    }
    log.warn('voice', 'the turn\'s voice could not read a piece: the voice that did reads the rest of the turn', { turn: item.turn, from, to });
    this.keepVoice(item.turn, { ...readBy, left: [...now.left, from] });
    return true;
  }

  /**
   * The local voice cannot read this turn, or the rest of it (it was waited for, `askUntilAnswered`): the
   * reading ends here. A stranger's voice finishing the answer is worse than the rest on screen.
   * The next turn asks for the local voice again.
   */
  private endTurn({ turn, text, before = '', reached = 0 }: Queued, err: unknown): void {
    log.warn('voice', 'the local voice did not answer: the rest of the turn is not read', { turn, error: err instanceof Error ? err.message : String(err) });
    // Only the local voice streams: a server that did not name it was read by it all the same.
    const kept = this.voices.get(turn);
    this.keepVoice(turn, { ...(kept ?? { engine: 'qwen', voice: '', left: [], ...(reached || before ? {} : { unread: true }) }), ended: true });
    this.playing = null;
    // A piece that went on after a hold, or broke off: its start was heard.
    const heard = (before + text).slice(0, Math.max(before.length, reached)).trimEnd();
    if (heard) this.said.push(heard);
    this.opts.onCutOff?.({ text: before + text, begun: !this.voices.get(turn)?.unread });
  }

  /**
   * A turn the local voice broke off is asked for again: Replay (the whole of it), and a message
   * sent while the turn still runs (what comes next answers the new words, in the same turn).
   * True when it had broken off.
   */
  reopen(turn: number | undefined): boolean {
    const voice = turn === undefined ? undefined : this.voices.get(turn);
    if (!voice?.ended) return false;
    voice.ended = false;
    return true;
  }

  /**
   * The stream of the piece being read broke off part way: what is left of it is asked for at once,
   * while the sound that came still plays, and is read next. A hold before then keeps the whole
   * piece (`rest()`: its place is not exact), marked, so it too waits for the server.
   */
  private askRest(item: Queued, feed: PcmFeed, signal: AbortSignal): void {
    const from = goesOnFrom(item.text, feed.seconds, feed.pauses);
    const before = (item.before ?? '') + item.text.slice(0, from);
    const { audio: _, ...piece } = item;
    const rest: Queued = { ...piece, broke: true, ...(from ? { text: item.text.slice(from), before, previous: before.trimEnd() } : {}) };
    item.broke = true;
    this.leftOver = rest;
    log.warn('voice', 'the streamed piece broke off part way: it is asked for again from there', {
      error: String(feed.failed), turn: item.turn, chars: item.text.length, from, soundS: Math.round(feed.seconds * 10) / 10, pauses: feed.pauses,
    });
    this.fetch(rest, this.queue[0], signal);
  }

  /** The device says the rest of this turn. */
  private toDevice(turn: number): void {
    if (this.voices.get(turn)?.engine !== 'device') this.keepVoice(turn, { engine: 'device', voice: '', left: [] });
  }

  private keepVoice(turn: number, voice: TurnVoice): void {
    this.voices.delete(turn);
    this.voices.set(turn, voice);
    while (this.voices.size > TURNS_KEPT) this.voices.delete(this.voices.keys().next().value!);
  }

  /** A piece's reading starts: one log line each, so real use shows a voice that changed. No words. */
  private pieceRead(item: Queued, engine: TtsEngineId | null, voice: string): void {
    const read: PieceRead = { turn: item.turn, engine, voice, chars: item.text.length };
    const sessionId = this.opts.sessionId?.();
    log.info('voice', 'piece read', { ...(sessionId ? { sessionId } : {}), ...read });
    this.opts.onRead?.(read, item.text);
  }

  /**
   * A piece ended without being stopped. `whole`: it played to its end, so all of it was heard;
   * otherwise it broke off (a stream cut part way, a device voice that gave up or never spoke) and
   * only what was reached counts. The rest of a held piece ends the whole piece: the part said
   * before the hold is in it once.
   */
  private pieceSaid(run: number, item: Queued, whole: boolean): void {
    if (run !== this.run) return;
    const text = (item.before ?? '') + item.text;
    const heard = whole ? text : text.slice(0, this.reading()?.at ?? 0).trimEnd();
    this.playing = null;
    if (!heard) return;
    this.said.push(heard);
    if (this.said.length > SAID_KEPT) this.said.shift();
  }

  /** The language's own voice could not read a piece: kept after a passing miss, dropped otherwise. */
  private ownVoiceMissed(lang: string, err: unknown): void {
    const misses = (this.ownMisses.get(lang) ?? 0) + 1;
    if (err instanceof SpeakError && err.code === 'tts_unavailable' && misses < OWN_VOICE_MAX_MISSES) {
      this.ownMisses.set(lang, misses);
      return;
    }
    log.warn('voice', 'the language\'s own voice keeps failing: the device says it from now on', { language: lang, misses });
    delete this.byLanguage[lang];
    this.ownMisses.delete(lang);
  }

  stop(): void {
    this.silence();
    this.queue = [];
    this.held = null;
    this.lastText = undefined;
    this.playing = null;
    this.said = [];
    this.cue.stop();
    const drain = this.drain;
    this.drain = null;
    drain?.resolve('stopped');
  }

  /**
   * The sound stops at once and the answer is kept: the piece being read (its place stays where
   * it was, for `reading()` and `heard()`) and the ones queued behind it. The queue's promise
   * stays open: `resume()` goes on with it, `stop()` ends it. Answers whether anything is held.
   * `noiseMs`: how long ago the sound that holds it began (the answer went on under it since), so
   * the piece goes on from where the voice was then; 0 when that is not known.
   */
  hold(noiseMs = 0): boolean {
    if (this.held) return true;
    if (!this.drain) return false;
    // Where the piece being read goes on from, and where the voice is now, before its clock is lost: the place is fixed there.
    const pieces = this.current ? [this.rest(this.current, noiseMs), ...this.queue] : this.queue;
    const p = this.playing;
    const at = this.reading()?.at;
    if (p && at !== undefined) p.chars = at - p.before.length;
    // Audio already fetched is not kept: a decoded piece cannot be decoded again, and a stream cannot be rewound.
    this.held = pieces.map((piece, i) => ({ text: piece.text, language: piece.language, turn: piece.turn, ...(piece.previous ? { previous: piece.previous } : {}), ...(piece.before ? { before: piece.before } : {}), ...(piece.broke ? { broke: true as const, ...(i === 0 && at ? { reached: at } : {}) } : {}) }));
    this.queue = [];
    this.silence();
    return true;
  }

  /**
   * What is left to say of the piece being read, as a piece of its own: from the start of the
   * sentence or clause the voice was in (read-position.ts `clauseStart`) when the noise began
   * `noiseMs` ago, as heard, looked for a little behind the place it is taken to have been at
   * (RESUME_BEHIND_S says what each part is for). The piece as it is, read from its start, when
   * its sound has not started, when no sentence or clause ended in what was said of it, and when
   * its place is not exact.
   */
  private rest(item: Queued, noiseMs: number): Queued {
    const p = this.playing;
    if (!p || p.startedAt === null) return item;
    // A length still estimated (a stream not ended, or one that broke off; the device's voice naming no word)
    // puts the place more than a second ahead of the voice at times: no clause is safe to go on from.
    if (!p.exact && p.chars === null) return item;
    const before = item.before ?? '';
    const whole = before + item.text;
    const agoS = (Number.isFinite(noiseMs) ? Math.max(0, noiseMs) / 1000 : 0) + this.outputLatency();
    // Never before where this sound began: that place is known, not estimated.
    const from = Math.max(before.length, clauseStart(whole, before.length + this.place(p, agoS, RESUME_BEHIND_S / Math.min(1, p.speed))));
    if (from === before.length) return item;
    const said = whole.slice(0, from);
    // The words just before it are what the voice keeps its tone from.
    return { ...item, text: whole.slice(from), before: said, previous: said.trimEnd() };
  }

  /**
   * The held answer goes on: the piece that was being read from the start of the sentence or
   * clause it was held in (`hold()` worked out where), the rest, then anything queued meanwhile.
   * Answers false, and does nothing, when nothing is held.
   */
  resume(): boolean {
    const held = this.held;
    const drain = this.drain;
    this.held = null;
    if (!held || !drain) return false;
    // Its log line is written at its first sound (`wentOnSounds`), to say how long that took.
    const first = held[0];
    if (first) {
      const from = first.before?.length ?? 0;
      this.wentOn = { from, at: this.reading()?.at ?? from, of: from + first.text.length, askedAt: performance.now() };
    }
    this.playing = null;
    this.queue = [...held, ...this.queue];
    const abort = new AbortController();
    this.abort = abort;
    void this.pump(this.run, drain, abort.signal);
    return true;
  }

  /**
   * One line for each held answer that went on, numbers only: of the piece's characters, how many
   * were said when it was held (`at`) and which one it goes on from (`from`), so `at - from` of
   * them are said twice; and `soundMs`, from going on to the first sound after it. What goes on is
   * asked for anew (other words than the piece's, so nothing the server kept answers it), and this
   * is what that costs. `soundMs` null: stopped or held again before anything sounded.
   */
  private wentOnSounds(inSeconds: number | null): void {
    const on = this.wentOn;
    if (!on) return;
    this.wentOn = null;
    const sessionId = this.opts.sessionId?.();
    const soundMs = inSeconds === null ? null : Math.round(performance.now() - on.askedAt + inSeconds * 1000);
    log.info('voice', 'the held answer goes on', { ...(sessionId ? { sessionId } : {}), from: on.from, at: on.at, of: on.of, soundMs });
  }

  /** A piece's sound starts, `inSeconds` from now; `played`: through the page's own audio, not by the device's voice. */
  private sounds(inSeconds: number, played = true): void {
    this.wentOnSounds(inSeconds);
    this.onSound?.(inSeconds, played && this.stoodStill);
    if (played) this.stoodStill = false;
  }

  /** Every sound and every fetch of this run ends; what is queued, held or was said is left to the caller. */
  private silence(): void {
    this.wentOnSounds(null);
    this.run++;
    this.abort?.abort();
    this.abort = null;
    this.current = null;
    this.leftOver = null;
    this.prefetchOpen = true;
    for (const source of this.sources) {
      try { source.stop(); } catch { /* already stopped */ }
    }
    this.sources.clear();
    // Nothing sounds now, so no step is heard: whatever plays next (a resumed answer, a new one) is at the full level.
    this.level?.full(this.ctx.currentTime);
    this.feed?.cancel();
    this.feed = null;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.deviceSpeaking = false;
    this.wake?.();
    this.wake = null;
  }

  private async playBytes(bytes: ArrayBuffer, run: number, decoded: () => void): Promise<void> {
    const buffer = await this.ctx.decodeAudioData(bytes);
    if (run !== this.run) return;
    decoded();
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    // Stopped or replaced while the context woke: this piece must not start beside the next answer.
    if (run !== this.run) return;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.answerOut);
    this.sources.add(source);
    const now = this.ctx.currentTime;
    if (this.playing) { this.playing.startedAt = now; this.playing.seconds = buffer.duration; this.playing.exact = true; this.playing.until = now + buffer.duration; }
    const ended = this.ended(source, now + buffer.duration);
    source.start();
    this.sounds(0);
    await ended;
  }

  /**
   * Resolves once `source`, the piece's last sound, has ended (`until` on the audio clock), or `stop()` wakes it.
   * A browser that never reports the end is waited out by the audio clock, never by the wall clock: a busy
   * page's audio can run seconds late, and a next piece started then would sound over this one. A clock that
   * stands still plays nothing: the piece is dropped, its sounds stopped so they never come back over a later one.
   */
  private ended(source: AudioBufferSourceNode, until: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const done = () => { clearTimeout(timer); this.sources.delete(source); if (this.wake === done) this.wake = null; resolve(); };
      const wait = (stood = false) => {
        const seen = this.ctx.currentTime;
        timer = setTimeout(() => {
          const now = this.ctx.currentTime;
          // Looked at twice before it counts as standing still: a stall of a second or two is not the end.
          if (now < until && (now > seen || !stood)) { wait(now === seen); return; }
          for (const left of this.sources) {
            try { left.stop(); } catch { /* already stopped */ }
          }
          this.sources.clear();
          done();
        }, Math.max(0, until - seen) * 1000 + END_GRACE_MS);
      };
      this.wake = done;
      source.onended = done;
      wait();
    });
  }

  /** A streamed piece: each run of samples scheduled back to back as it arrives, through `out`. */
  /** Answers whether the piece played whole (false: its stream broke off part way). */
  private async playFeed(feed: PcmFeed, run: number): Promise<boolean> {
    this.feed = feed;
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    let at = 0;
    let last: AudioBufferSourceNode | null = null;
    for await (const samples of feed.samples()) {
      if (run !== this.run) return false;
      const buffer = this.ctx.createBuffer(samples.length, samples[0]!.length, feed.format.rate);
      samples.forEach((channel, c) => buffer.getChannelData(c).set(channel));
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.answerOut);
      source.onended = () => { this.sources.delete(source); };
      this.sources.add(source);
      // Right after the buffer before it; after a gap (the stream fell behind), a moment from now,
      // and a longer moment from then on.
      const now = this.ctx.currentTime;
      if (last && at < now) this.streamLead = Math.min(STREAM_MAX_LEAD_S, this.streamLead * 2);
      const start = Math.max(now + this.streamLead, at);
      const playing = this.playing;
      if (playing && playing.startedAt === null) { playing.startedAt = start; this.sounds(Math.max(0, start - now)); }
      else if (playing && last) playing.gap += start - at;
      at = start;
      source.start(at);
      at += buffer.duration;
      // Until the stream ends its length is not known: the estimate from its words, or more than the
      // sound so far when that is longer (more is still to come, so the place stays behind the voice).
      if (playing && playing.startedAt !== null) {
        playing.until = at;
        playing.seconds = Math.max(playing.seconds, (at - playing.startedAt - playing.gap) * STREAM_MORE);
      }
      last = source;
    }
    if (this.feed === feed) this.feed = null;
    if (run !== this.run) return false;
    // The stream ended: the piece lasts exactly the sound that came. One that broke off keeps its
    // estimate: the sound that came is only part of the piece.
    if (!feed.failed && this.playing && this.playing.startedAt !== null && at > this.playing.startedAt) {
      this.playing.seconds = at - this.playing.startedAt - this.playing.gap;
      this.playing.exact = true;
    }
    const final = last;
    if (!final || !this.sources.has(final)) return !feed.failed;
    await this.ended(final, at);
    return !feed.failed;
  }

  /** Answers whether it said the piece to its end (false: no voice here, it gave up, or it never reported an end). */
  private async sayOnDevice(item: Queued, run: number): Promise<boolean> {
    const { text, language } = item;
    if (this.playing) this.playing.seconds = estimatedSeconds(text) / this.speed;
    const made = deviceUtterance(text, language, this.speed);
    const utterance = made instanceof Promise ? await made : made;
    if (run !== this.run) return false;
    if (!utterance) {
      log.warn('voice', 'no voice on this device for a piece: it is not read', { turn: item.turn, language });
      this.opts.onNoVoice?.();
      return false;
    }
    return new Promise<boolean>((resolve) => {
      this.pieceRead(item, 'device', utterance.voice?.name ?? '');
      const end = (whole: boolean) => { clearTimeout(watchdog); this.deviceSpeaking = false; if (this.wake === done) this.wake = null; resolve(whole); };
      const done = () => end(false);
      // Chrome drops long utterances without an end event, and a muted test page never speaks.
      const watchdog = setTimeout(done, (estimatedSeconds(text) / this.speed) * 1600 + 2000);
      this.wake = done;
      utterance.onend = () => end(true);
      utterance.onerror = done;
      // The device says which word it is at; a voice that does not is placed by the time passed.
      // (The word it names is the one it starts: what was said ends before it.)
      utterance.onboundary = (e) => {
        if (this.playing?.text !== text || run !== this.run) return;
        this.playing.chars = e.charIndex;
        this.playing.marks.push([this.ctx.currentTime, e.charIndex]);
      };
      // Its clock starts when it starts to speak, not when it is asked to.
      utterance.onstart = () => {
        if (run !== this.run) return;
        if (this.playing?.text === text) { this.playing.startedAt = this.ctx.currentTime; this.playing.until = null; }
        this.sounds(0, false);
      };
      this.deviceSpeaking = true;
      speechSynthesis.speak(utterance);
    });
  }
}
