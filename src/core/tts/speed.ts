/**
 * How fast answers are read (`tts.speed`, 1 = as the voice makes it), without changing its pitch.
 *
 * The local voice has no speed of its own to ask for, so its samples are stretched here, on their
 * way out: every client hears it, the speech kept for Replay stays as it was made (another speed
 * needs no new speech), and what the page plays, which the stop word and talking over are measured
 * against, is already at the new speed. ElevenLabs answers
 * MP3, which stays at its own speed.
 *
 * The stretch is WSOLA: windows of 40 ms, half over the next, taken from the speech `speed` times as
 * far apart as they are laid down, each moved by at most 10 ms to where its wave goes on from the
 * one before. Silence stays exact zeros, which the client counts pauses by (web/src/voice/pcm-feed.ts).
 */

import type { Config } from '../types.js';
import { l16ToFloat, l16ToWav, parseL16, wavPcm, type L16Format } from './pcm.js';
import type { TtsAudio } from './types.js';

export const SPEED_MIN = 0.5;
/** The local voice is made at 0.3 to 0.7 of real time (engine-qwen.ts): any faster and it would run dry inside a sentence. */
export const SPEED_MAX = 1.5;

/** The speed the settings name, held to what stays clear; 1 for none, or for a value that is no number. */
export function voiceSpeed(config: Config): number {
  const speed = config.tts?.speed;
  return typeof speed === 'number' && Number.isFinite(speed) ? Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed)) : 1;
}

const HOP_S = 0.02;
const SEARCH_S = 0.01;
/** The best place is looked for this many samples apart, then around the best one. */
const COARSE = 8;

/** One channel at another speed: `push` as the samples come, `end` once for the rest. */
export class SpeedChange {
  private readonly hop: number;
  private readonly search: number;
  private readonly rise: Float32Array;
  private input = new Float32Array(0);
  /** Samples of the whole input dropped from the front of `input`. */
  private dropped = 0;
  private windows = 0;
  /** Samples given out. */
  private made = 0;
  /** Where in the whole input the window before began. */
  private last = 0;
  /** The second half of the window before, fading out: the next one is laid over it. */
  private tail: Float32Array | null = null;

  constructor(rate: number, private readonly speed: number) {
    this.hop = Math.round(rate * HOP_S);
    this.search = Math.round(rate * SEARCH_S);
    this.rise = Float32Array.from({ length: this.hop }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / this.hop));
  }

  push(samples: Float32Array): Float32Array {
    const joined = new Float32Array(this.input.length + samples.length);
    joined.set(this.input);
    joined.set(samples, this.input.length);
    this.input = joined;
    return this.make(false);
  }

  end(): Float32Array {
    return this.make(true);
  }

  private make(last: boolean): Float32Array {
    const { hop, search } = this;
    const total = this.dropped + this.input.length;
    const out: Float32Array[] = [];
    for (;;) {
      const want = Math.round(this.windows * hop * this.speed);
      // The rest is shorter than a window: silence stands in for what is missing.
      if (last ? want >= total : Math.max(want + search, this.last + hop) + 2 * hop > total) break;
      const at = this.tail ? this.bestNear(want) : want;
      const piece = new Float32Array(hop);
      for (let i = 0; i < hop; i++) {
        const x = this.sample(at + i);
        piece[i] = this.tail ? this.tail[i]! + x * this.rise[i]! : x;
      }
      out.push(piece);
      this.tail = Float32Array.from(this.rise, (r, i) => this.sample(at + hop + i) * (1 - r));
      this.last = at;
      this.windows++;
      const keep = Math.min(at + hop, Math.round(this.windows * hop * this.speed) - search) - this.dropped;
      if (keep > 0) { this.input = this.input.slice(keep); this.dropped += keep; }
    }
    if (last && this.tail) { out.push(this.tail); this.tail = null; }
    const all = new Float32Array(out.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of out) { all.set(p, at); at += p.length; }
    // The last window may reach past the end of the sound.
    const whole = last ? all.subarray(0, Math.max(0, Math.round(total / this.speed) - this.made)) : all;
    this.made += whole.length;
    return whole;
  }

  private sample(at: number): number {
    return this.input[at - this.dropped] ?? 0;
  }

  /** The place within `search` of `want` whose wave is most like what follows the window before. */
  private bestNear(want: number): number {
    const next = this.last + this.hop;
    let best = want;
    let bestScore = -Infinity;
    const look = (at: number, every: number) => {
      if (at < this.dropped) return;
      let dot = 0, energy = 1e-9;
      for (let i = 0; i < this.hop; i += every) {
        const x = this.sample(at + i);
        dot += x * this.sample(next + i);
        energy += x * x;
      }
      const score = dot / Math.sqrt(energy);
      if (score > bestScore) { bestScore = score; best = at; }
    };
    look(want, COARSE / 2);
    for (let d = COARSE; d <= this.search; d += COARSE) { look(want - d, COARSE / 2); look(want + d, COARSE / 2); }
    const coarse = best;
    bestScore = -Infinity;
    for (let d = -COARSE + 1; d < COARSE; d++) if (Math.abs(coarse + d - want) <= this.search) look(coarse + d, 2);
    return best;
  }
}

/** Raw PCM as it comes, at `speed`. */
function changed(format: L16Format, speed: number): TransformStream<Uint8Array, Uint8Array> {
  const channels = Array.from({ length: format.channels }, () => new SpeedChange(format.rate, speed));
  let carry = new Uint8Array(0);
  const send = (runs: Float32Array[], to: TransformStreamDefaultController<Uint8Array>) => {
    if (runs[0]!.length) to.enqueue(toL16(runs));
  };
  return new TransformStream({
    transform(chunk, to) {
      const bytes = new Uint8Array(carry.byteLength + chunk.byteLength);
      bytes.set(carry);
      bytes.set(chunk, carry.byteLength);
      const { samples, used } = l16ToFloat(bytes, format.channels);
      carry = bytes.slice(used);
      send(samples.map((s, c) => channels[c]!.push(s)), to);
    },
    flush(to) { send(channels.map((c) => c.end()), to); },
  });
}

function toL16(channels: Float32Array[]): Uint8Array {
  const frames = channels[0]!.length;
  const out = new Uint8Array(frames * channels.length * 2);
  const view = new DataView(out.buffer);
  for (let f = 0; f < frames; f++) {
    channels.forEach((c, i) => view.setInt16((f * channels.length + i) * 2, Math.max(-32768, Math.min(32767, Math.round(c[f]! * 32768))), false));
  }
  return out;
}

/** This much sound at a time, so a long piece never holds the server. */
const SLICE_S = 0.25;

/**
 * `audio` at `speed`: raw PCM as it comes, WAV whole. Another type is passed on as it is (`speed` 1 in
 * the answer: what the client is told it hears).
 */
export function atSpeed(audio: TtsAudio, speed: number): TtsAudio & { speed: number } {
  if (speed === 1) return { ...audio, speed };
  const l16 = parseL16(audio.mime);
  if (l16) return { mime: audio.mime, body: audio.body.pipeThrough(changed(l16, speed)), speed };
  if (!/^audio\/(x-)?wav\b/i.test(audio.mime)) return { ...audio, speed: 1 };
  return {
    mime: audio.mime,
    speed,
    body: new ReadableStream({
      async start(to) {
        const whole = new Uint8Array(await new Response(audio.body).arrayBuffer());
        const wav = wavPcm(whole);
        if (!wav) { to.enqueue(whole); to.close(); return; }
        const slice = wav.format.rate * wav.format.channels * 2 * SLICE_S;
        const pcm = new ReadableStream<Uint8Array>({
          async start(c) {
            for (let at = 0; at < wav.pcm.byteLength; at += slice) {
              c.enqueue(wav.pcm.subarray(at, at + slice));
              await new Promise((r) => setImmediate(r));
            }
            c.close();
          },
        });
        const made = new Uint8Array(await new Response(pcm.pipeThrough(changed(wav.format, speed))).arrayBuffer());
        to.enqueue(l16ToWav(made, wav.format));
        to.close();
      },
    }),
  };
}
