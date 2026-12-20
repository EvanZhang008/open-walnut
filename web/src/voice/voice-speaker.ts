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
 * It also knows how far it has read (`reading()`, `heard()`): the pieces said to
 * their end, and how much of the one playing. Voice mode shows that over the
 * composer, and when the person cuts the reading short it tells the session what
 * they heard. The place inside a piece is the share of its sound that has played
 * (the device's own voice reports the word it is at), and it is never ahead of
 * the voice: it counts only sound that played (a stream waiting for its next
 * chunk does not move it), stops at the start of the word it falls in, and never
 * goes back within a piece.
 */

import { speakPiece, SpeakError, type SpokenReply, type TtsEngineId } from '../api/voice';
import { log } from '../utils/log';
import { analyserRms } from './voice-mic';
import { estimatedSeconds } from './stream-reader';
import { joinSpoken } from './conversation-machine';
import { WaitingCue } from './waiting-cue';
import { PcmFeed } from './pcm-feed';

export type SpeakOutcome = 'done' | 'stopped';

/**
 * A language's own voice that cannot read a piece now (`tts_unavailable`: the
 * local voice loading, or too slow once) has that piece said on the device and
 * is asked again for the next; this many such misses in a row, or any other
 * failure, and the language is said on the device for the rest of the conversation.
 */
const OWN_VOICE_MAX_MISSES = 3;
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

/** The piece being said and how many of its characters were said so far. */
export interface Reading {
  text: string;
  at: number;
}

/** Pieces kept as said, for `heard()`: the session is told only the last words anyway. */
const SAID_KEPT = 12;

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
/** A character of a word written with spaces around it (not Chinese or Japanese). */
const inWord = (ch: string) => /[\p{L}\p{N}'\u2019]/u.test(ch) && !CJK.test(ch);

/**
 * `at` moved back to the start of the word it falls strictly inside, so a word half said does not
 * count as said (Chinese and Japanese are counted by the character: left as is). A place at a
 * word's edge stays: unlike utils/dictation-landing.ts wordStart, which is about a caret and
 * gives the start of the word that ends there.
 */
export function saidUpTo(text: string, at: number): number {
  let i = Math.max(0, Math.min(text.length, at));
  while (i > 0 && i < text.length && inWord(text[i - 1]!) && inWord(text[i]!)) i--;
  return i;
}

/**
 * How many characters of `text` are said after `share` (0..1) of its sound. Sound is spread the
 * way the length is estimated (stream-reader.ts estimatedSeconds): a Chinese or Japanese character
 * is one beat, a word written with spaces a beat and a half whatever its length, marks none. So a
 * long English word inside a Chinese sentence does not pull the place ahead.
 */
export function charsSaid(text: string, share: number): number {
  const weights: number[] = [];
  let total = 0;
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    if (CJK.test(ch)) { weights.push(0.25); total += 0.25; i++; continue; }
    if (!inWord(ch)) { weights.push(0); i++; continue; }
    let j = i;
    while (j < text.length && inWord(text[j]!)) j++;
    for (let k = i; k < j; k++) weights.push(0.4 / (j - i));
    total += 0.4;
    i = j;
  }
  if (total <= 0) return share >= 1 ? text.length : 0;
  if (share >= 1) return text.length;
  const want = Math.max(0, share) * total;
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    sum += weights[i]!;
    if (sum > want + 1e-9) return i;
  }
  return text.length;
}

interface Playing {
  text: string;
  /** When its sound starts (context time), once known. */
  startedAt: number | null;
  /** How long its sound lasts: exact once known, an estimate from its words before. */
  seconds: number;
  /** Where the sound scheduled so far ends (context time); null while none is. */
  until: number | null;
  /** Silence inside it so far: a stream that fell behind starts its next run later. */
  gap: number;
  /** The character the device's own voice is at, when it says so. */
  chars: number | null;
  /** The furthest place reported, so it never goes back. */
  reached: number;
}

interface Queued {
  text: string;
  language: string;
  /** The piece said before it, for a voice that keeps its tone across pieces. */
  previous?: string;
  audio?: Promise<ArrayBuffer | PcmFeed>;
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

  constructor(
    private readonly ctx: AudioContext,
    engine: TtsEngineId,
    private readonly onEngineChange?: (engine: TtsEngineId, why: string) => void,
    byLanguage: Record<string, TtsEngineId> = {},
    /** A piece's sound starts, `inSeconds` from now (a streamed piece is scheduled a moment ahead). */
    private readonly onSound?: (inSeconds: number) => void,
  ) {
    this.engine = engine;
    this.byLanguage = { ...byLanguage };
    this.out = ctx.createAnalyser();
    this.out.fftSize = 2048;
    this.out.connect(ctx.destination);
    this.outBuf = new Float32Array(new ArrayBuffer(this.out.fftSize * 4));
    this.cue = new WaitingCue(ctx, this.out);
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
    if (this.engine !== 'device') return true;
    const own = this.byLanguage[VoiceSpeaker.lang(item.language)];
    return !!own && own !== 'device';
  }

  /** Nothing is being said or waits to be. */
  get idle(): boolean {
    return this.drain === null;
  }

  /** The piece being said now and how far into it the voice is; null when nothing sounds. */
  reading(): Reading | null {
    const p = this.playing;
    if (!p) return null;
    let at = 0;
    if (p.chars !== null) at = Math.min(p.text.length, p.chars);
    else if (p.startedAt !== null && p.seconds > 0) {
      // Only sound that played counts: not the wait for a stream's next chunk, nor the gaps before it.
      const played = Math.min(this.ctx.currentTime, p.until ?? this.ctx.currentTime) - p.startedAt - p.gap;
      const share = Math.max(0, Math.min(1, played / p.seconds));
      at = saidUpTo(p.text, charsSaid(p.text, share));
    }
    p.reached = Math.max(p.reached, at);
    return { text: p.text, at: p.reached };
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

  /** The waiting cue on or off; any speech turns it off. */
  waitingCue(on: boolean): void {
    if (on && this.idle) this.cue.start();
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
    for (const text of reply.chunks.length ? reply.chunks : [reply.text]) {
      this.queue.push({ text, language: reply.language, ...(this.lastText ? { previous: this.lastText } : {}) });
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
    item.audio = speakPiece({
      text: item.text,
      language: item.language,
      ...(item.previous ? { previousText: item.previous } : {}),
      ...(next ? { nextText: next.text } : {}),
    }, signal);
    item.audio.catch(() => {});
  }

  private async pump(run: number, drain: NonNullable<VoiceSpeaker['drain']>, signal: AbortSignal): Promise<void> {
    for (let i = 0; run === this.run; i++) {
      const item = this.queue.shift();
      if (!item) break;
      this.playing = { text: item.text, startedAt: null, seconds: estimatedSeconds(item.text), until: null, gap: 0, chars: null, reached: 0 };
      this.prefetchOpen = !this.served(item);
      if (this.served(item)) {
        const ownVoice = this.engine === 'device';
        this.fetch(item, this.queue[0], signal);
        try {
          const audio = await item.audio!;
          if (run !== this.run) return;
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
          if (audio instanceof PcmFeed) await this.playFeed(audio, run, i);
          else await this.playBytes(audio, run);
          this.pieceSaid(run, item.text);
          continue;
        } catch (err) {
          if (run !== this.run || signal.aborted) return;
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
      await this.sayOnDevice(item.text, item.language, run);
      this.pieceSaid(run, item.text);
    }
    if (run !== this.run || this.drain !== drain) return;
    this.drain = null;
    this.abort = null;
    drain.resolve('done');
  }

  /** A piece played to its end (not stopped part way): it counts as heard whole. */
  private pieceSaid(run: number, text: string): void {
    if (run !== this.run) return;
    this.playing = null;
    this.said.push(text);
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
    this.run++;
    this.abort?.abort();
    this.abort = null;
    this.queue = [];
    this.lastText = undefined;
    this.prefetchOpen = true;
    this.playing = null;
    this.said = [];
    this.cue.stop();
    for (const source of this.sources) {
      try { source.stop(); } catch { /* already stopped */ }
    }
    this.sources.clear();
    this.feed?.cancel();
    this.feed = null;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.deviceSpeaking = false;
    this.wake?.();
    this.wake = null;
    const drain = this.drain;
    this.drain = null;
    drain?.resolve('stopped');
  }

  private async playBytes(bytes: ArrayBuffer, run: number): Promise<void> {
    const buffer = await this.ctx.decodeAudioData(bytes);
    if (run !== this.run) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out);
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
  private async playFeed(feed: PcmFeed, run: number, piece: number): Promise<void> {
    this.feed = feed;
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    let at = 0;
    let last: AudioBufferSourceNode | null = null;
    for await (const samples of feed.samples()) {
      if (run !== this.run) return;
      const buffer = this.ctx.createBuffer(samples.length, samples[0]!.length, feed.format.rate);
      samples.forEach((channel, c) => buffer.getChannelData(c).set(channel));
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.out);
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
    if (run !== this.run) return;
    // The stream ended: the piece lasts exactly the sound that came.
    if (this.playing && this.playing.startedAt !== null && at > this.playing.startedAt) this.playing.seconds = at - this.playing.startedAt - this.playing.gap;
    if (feed.failed) log.warn('voice', 'the streamed piece broke off part way: it ends there', { error: String(feed.failed), piece });
    const final = last;
    if (!final || !this.sources.has(final)) return;
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(watchdog); if (this.wake === done) this.wake = null; resolve(); };
      const watchdog = setTimeout(done, Math.max(0, at - this.ctx.currentTime) * 1000 + 1500);
      this.wake = done;
      final.onended = () => { this.sources.delete(final); done(); };
    });
  }

  private sayOnDevice(text: string, language: string, run: number): Promise<void> {
    if (typeof speechSynthesis === 'undefined' || run !== this.run) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = language;
      const voice = pickVoice(language);
      if (voice) utterance.voice = voice;
      const done = () => { clearTimeout(watchdog); this.deviceSpeaking = false; if (this.wake === done) this.wake = null; resolve(); };
      // Chrome drops long utterances without an end event, and a muted test page never speaks.
      const watchdog = setTimeout(done, estimatedSeconds(text) * 1600 + 2000);
      this.wake = done;
      utterance.onend = done;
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
