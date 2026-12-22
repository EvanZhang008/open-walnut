/**
 * Voice mode's speaker: says a reply piece by piece, and the pieces of an answer
 * still streaming as they come (`enqueue`).
 *
 * With a server voice (ElevenLabs), each piece's speech is fetched from
 * /api/v1/voice/speak, the next one while the current one plays, so the voice
 * starts after the first short piece instead of after the whole answer. Played
 * through Web Audio (the context voice mode opened on the person's click, so the
 * browser lets it sound). When the server has no voice, or it fails, the rest is
 * said with the device's own voice (speechSynthesis), never left silent. While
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
 * to the device. The next turn starts unpinned again, and Replay is read by the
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
 * the part before it stays said once for `reading()` and `heard()`. The audio
 * context is never suspended for it: the mic's analyser runs on the same one.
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

import { speakPiece, SpeakError, type ReadBy, type SpokenPiece, type SpokenReply, type TtsEngineId } from '../api/voice';
import { log } from '../utils/log';
import { analyserRms } from './voice-mic';
import { estimatedSeconds } from './stream-reader';
import { joinSpoken } from './conversation-machine';
import { charsSaid, clauseStart, saidUpTo, type Reading } from './read-position';

export type { Reading } from './read-position';
import { CANCELLED_CUE_PEAK, CUE_PEAK, WaitingCue } from './waiting-cue';
import { PcmFeed } from './pcm-feed';
import { DuckGain } from './answer-duck';

/** How long after a dip the output's level is still no measure of the room (see `dipped()`). */
const DIP_TRAIL_S = 0.5;
/**
 * Where a held piece goes on from is looked for this much sound before the place the voice is
 * taken to be at. The place is worked out from the share of the sound played, every word one beat
 * (read-position.ts), and it runs ahead of the voice where a clause ends: measured 2026-12-22 on
 * the speech of the sound-card harness (a piece of 227 characters, 12.7 s), the place passed each
 * of its four marks 0.4 to 0.55 s before the voice had said the last word in front of it (in a
 * second piece it was within 0.2 s). Going on from the next clause then would leave those words
 * out. The price is one more clause said twice when the hold came within half a second of a
 * clause's start.
 */
const RESUME_BEHIND_S = 0.5;

export type SpeakOutcome = 'done' | 'stopped';

/**
 * A language's own voice that cannot read a piece now (`tts_unavailable`: the
 * local voice loading, or too slow once) has the rest of that turn said on the
 * device and is asked again for the next turn; this many such turns in a row, or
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
  /** Every piece as its reading starts. */
  onRead?: (read: PieceRead) => void;
  /** The answer goes through a gain of its own, so `duck()` can turn it down for a moment (answer-duck.ts). */
  duck?: boolean;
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
  /** Where the sound scheduled so far ends (context time); null while none is. */
  until: number | null;
  /** Silence inside it so far: a stream that fell behind starts its next run later. */
  gap: number;
  /** The character of `text` the device's own voice is at, when it says so; fixed at the place a hold came. */
  chars: number | null;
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
  /** A language another server voice reads (`zh: 'qwen'`, the local Chinese voice), while it works. */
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
  /** The answer `hold()` keeps: the piece that was being read, then the ones queued behind it. */
  private held: Queued[] | null = null;

  constructor(
  private readonly ctx: AudioContext,
  engine: TtsEngineId,
  private readonly onEngineChange?: (engine: TtsEngineId, why: string) => void,
  byLanguage: Record<string, TtsEngineId> = {},
  /** A piece's sound starts, `inSeconds` from now (a streamed piece is scheduled a moment ahead). */
  private readonly onSound?: (inSeconds: number) => void,
  private readonly opts: SpeakerOptions = {},
) {
  this.engine = engine;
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

  /** The output's loudness now: 0 when silent, null while the device's voice speaks (not measurable). */
  outputLevel(): number | null {
    if (this.deviceSpeaking) return null;
    if (!this.sources.size && !this.cue.playing) return 0;
    return analyserRms(this.out, this.outBuf);
  }

  get currentEngine(): TtsEngineId {
    return this.engine;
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
    // A piece whose sound has not started (its audio is on its way) is not being said yet; one that goes on after a hold is, up to where it goes on from.
    if (!p || (p.startedAt === null && !p.before)) return null;
    p.reached = Math.max(p.reached, this.place(p));
    return { text: p.before + p.text, at: p.before.length + p.reached };
  }

  /** How many characters of the sound playing were said, or had been `behindS` of sound ago. */
  private place(p: Playing, behindS = 0): number {
    if (p.startedAt === null) return 0;
    if (p.chars !== null) return Math.min(p.text.length, p.chars);
    if (p.seconds <= 0) return 0;
    // Only sound that played counts: not the wait for a stream's next chunk, nor the gaps before it.
    const played = Math.min(this.ctx.currentTime, p.until ?? this.ctx.currentTime) - p.startedAt - p.gap - behindS;
    const share = Math.max(0, Math.min(1, played / p.seconds));
    return saidUpTo(p.text, charsSaid(p.text, share));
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
    item.audio = speakPiece({
      text: item.text,
      language: item.language,
      ...(item.previous ? { previousText: item.previous } : {}),
      ...(next ? { nextText: next.text } : {}),
      ...(voice && voice.engine !== 'device' ? { engine: voice.engine, ...(voice.voice ? { voice: voice.voice } : {}) } : {}),
    }, signal);
    item.audio.catch(() => {});
  }

  private async pump(run: number, drain: NonNullable<VoiceSpeaker['drain']>, signal: AbortSignal): Promise<void> {
    for (let i = 0; run === this.run; i++) {
      const item = this.queue.shift();
      if (!item) break;
      this.current = item;
      this.playing = { text: item.text, before: item.before ?? '', startedAt: null, seconds: estimatedSeconds(item.text), until: null, gap: 0, chars: null, reached: 0 };
      this.prefetchOpen = !this.served(item);
      if (this.served(item)) {
        const ownVoice = this.engine === 'device';
        this.fetch(item, this.queue[0], signal);
        try {
          const { audio, readBy } = await item.audio!;
          if (run !== this.run) return;
          // Before the next piece is fetched: it names this turn's voice.
          if (this.holds(item, readBy)) {
            // The next piece's audio comes while this one plays: after its stream ended, for a streamed one.
            if (audio instanceof PcmFeed) {
              void audio.done.then(() => {
                if (run !== this.run) return;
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
            const whole = audio instanceof PcmFeed ? await this.playFeed(audio, run, i) : (await this.playBytes(audio, run, read), true);
            this.pieceSaid(run, item, whole);
            continue;
          }
          // Read by a voice this turn already left: not played, the device says it and the rest.
          if (audio instanceof PcmFeed) audio.cancel();
          this.toDevice(item.turn);
          this.prefetchOpen = true;
        } catch (err) {
          if (run !== this.run || signal.aborted) return;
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
    this.current = null;
    this.drain = null;
    this.abort = null;
    drain.resolve('done');
  }

  /**
   * The voice that answered a piece is its turn's from now on. Another one than
   * the turn's means the turn's could not read this piece: the turn moves to it,
   * said once in the log. False: a voice the turn already left answered (so the
   * piece is not played and the device says the rest: no turn goes A, B, A).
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
      return true;
    }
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
    this.opts.onRead?.(read);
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
   */
  hold(): boolean {
    if (this.held) return true;
    if (!this.drain) return false;
    // Where the piece being read goes on from, and where the voice is now, before its clock is lost: the place is fixed there.
    const pieces = this.current ? [this.rest(this.current), ...this.queue] : this.queue;
    const p = this.playing;
    const at = this.reading()?.at;
    if (p && at !== undefined) p.chars = at - p.before.length;
    // Audio already fetched is not kept: a decoded piece cannot be decoded again, and a stream cannot be rewound.
    this.held = pieces.map((piece) => ({ text: piece.text, language: piece.language, turn: piece.turn, ...(piece.previous ? { previous: piece.previous } : {}), ...(piece.before ? { before: piece.before } : {}) }));
    this.queue = [];
    this.silence();
    return true;
  }

  /**
   * What is left to say of the piece being read, as a piece of its own: from the start of the
   * sentence or clause the voice is in (read-position.ts `clauseStart`), looked for a little
   * behind the place it is taken to be at (RESUME_BEHIND_S). The piece as it is when its sound has
   * not started, or no sentence or clause ended in what was said of it: it is read from its start.
   */
  private rest(item: Queued): Queued {
    const p = this.playing;
    if (!p || p.startedAt === null) return item;
    const before = item.before ?? '';
    const whole = before + item.text;
    // Never before where this sound began: that place is known, not estimated.
    const from = Math.max(before.length, clauseStart(whole, before.length + this.place(p, RESUME_BEHIND_S)));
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
    // One line for each, numbers only: of the piece's characters, how many were said when it was held (`at`)
    // and which one it goes on from, so `at - from` of them are said twice.
    const first = held[0];
    if (first) {
      const sessionId = this.opts.sessionId?.();
      const from = first.before?.length ?? 0;
      log.info('voice', 'the held answer goes on', { ...(sessionId ? { sessionId } : {}), from, at: this.reading()?.at ?? from, of: from + first.text.length });
    }
    this.playing = null;
    this.queue = [...held, ...this.queue];
    const abort = new AbortController();
    this.abort = abort;
    void this.pump(this.run, drain, abort.signal);
    return true;
  }

  /** Every sound and every fetch of this run ends; what is queued, held or was said is left to the caller. */
  private silence(): void {
    this.run++;
    this.abort?.abort();
    this.abort = null;
    this.current = null;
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
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.answerOut);
    this.sources.add(source);
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(watchdog); if (this.wake === done) this.wake = null; resolve(); };
      const watchdog = setTimeout(done, buffer.duration * 1000 + 1500);
      this.wake = done;
      source.onended = done;
      if (this.playing) { this.playing.startedAt = this.ctx.currentTime; this.playing.seconds = buffer.duration; this.playing.until = this.ctx.currentTime + buffer.duration; }
      source.start();
      this.onSound?.(0);
    });
    this.sources.delete(source);
  }

  /** A streamed piece: each run of samples scheduled back to back as it arrives, through `out`. */
  /** Answers whether the piece played whole (false: its stream broke off part way). */
  private async playFeed(feed: PcmFeed, run: number, piece: number): Promise<boolean> {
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
      if (playing && playing.startedAt === null) { playing.startedAt = start; this.onSound?.(Math.max(0, start - now)); }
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
    if (!feed.failed && this.playing && this.playing.startedAt !== null && at > this.playing.startedAt) this.playing.seconds = at - this.playing.startedAt - this.playing.gap;
    if (feed.failed) log.warn('voice', 'the streamed piece broke off part way: it ends there', { error: String(feed.failed), piece });
    const final = last;
    if (!final || !this.sources.has(final)) return !feed.failed;
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(watchdog); if (this.wake === done) this.wake = null; resolve(); };
      const watchdog = setTimeout(done, Math.max(0, at - this.ctx.currentTime) * 1000 + 1500);
      this.wake = done;
      final.onended = () => { this.sources.delete(final); done(); };
    });
    return !feed.failed;
  }

  /** Answers whether it said the piece to its end (false: no voice here, it gave up, or it never reported an end). */
  private sayOnDevice(item: Queued, run: number): Promise<boolean> {
    if (typeof speechSynthesis === 'undefined' || run !== this.run) return Promise.resolve(false);
    const { text, language } = item;
    return new Promise<boolean>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = language;
      const voice = pickVoice(language);
      if (voice) utterance.voice = voice;
      this.pieceRead(item, 'device', voice?.name ?? '');
      const end = (whole: boolean) => { clearTimeout(watchdog); this.deviceSpeaking = false; if (this.wake === done) this.wake = null; resolve(whole); };
      const done = () => end(false);
      // Chrome drops long utterances without an end event, and a muted test page never speaks.
      const watchdog = setTimeout(done, estimatedSeconds(text) * 1600 + 2000);
      this.wake = done;
      utterance.onend = () => end(true);
      utterance.onerror = done;
      // The device says which word it is at; a voice that does not is placed by the time passed.
      // (The word it names is the one it starts: what was said ends before it.)
      utterance.onboundary = (e) => { if (this.playing?.text === text && run === this.run) this.playing.chars = e.charIndex; };
      // Its clock starts when it starts to speak, not when it is asked to.
      utterance.onstart = () => {
        if (run !== this.run) return;
        if (this.playing?.text === text) { this.playing.startedAt = this.ctx.currentTime; this.playing.until = null; }
        this.onSound?.(0);
      };
      this.deviceSpeaking = true;
      speechSynthesis.speak(utterance);
    });
  }
}

/** The best installed voice for a language: a local "Premium"/"Enhanced" one first. */
function pickVoice(language: string): SpeechSynthesisVoice | null {
  const voices = speechSynthesis.getVoices();
  const base = language.split('-')[0]!.toLowerCase();
  const matching = voices.filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(base));
  if (!matching.length) return null;
  const score = (v: SpeechSynthesisVoice) =>
    (/premium/i.test(v.name) ? 4 : /enhanced/i.test(v.name) ? 2 : 0)
    + (v.lang.toLowerCase().replace('_', '-') === language.toLowerCase() ? 1 : 0)
    + (v.localService ? 1 : 0);
  return [...matching].sort((a, b) => score(b) - score(a))[0] ?? null;
}
