/**
 * Whether a voice was in the loud sound that stopped an answer.
 *
 * Through a mic that hears the speaker a talk-over takes 350 ms of loud sound, and of a short sentence
 * too little is left after it for a speech start. Loudness cannot tell such a sentence from a thump or a
 * cough of the same length, and neither can a speech engine: of 48 cuts by a noise or by the answer's own
 * sound (made up, 2026-12-28) Whisper wrote words for 43. A voice repeats itself at its pitch and a noise
 * does not. Of made-up cuts, a sentence of a second held 144 ms of that and more in 137 of 138, one of 0.6 s
 * in 136, a noise 128 at most. The answer's own voice holds it too: its words tell it (answer-echo.ts). With
 * both, the engine's words were sent for none of the 32 noises, and for 3 of 16 cuts the answer made itself.
 *
 * Recorded sounds over a made-up answer (2026-12-28: 255 public recordings of doors, knocks, pans, coughs and
 * barks, 81 of them stopped it; Qwen3-ASR wrote words for 9):
 * a voice was found in 23 of those, coughs and barks for the most part, and two were still sent. Of the 119 takes of
 * people talking that were sent before, one is not: a "Stop." of no pitch, which the hook has read and obeys. Of 61
 * with a slam or a knock beside the voice, soft ones too, a voice was found in all.
 *
 * Not told from a voice: a loud sound whose pitch moves, such as a chime of two notes.
 */

import { findBlockRepeat, removeBlockRepeat } from '../../../src/lib/audio-block-repeat';
import { browserDecoder, type DecodeAudio } from '../utils/recorder-pcm';
import type { Take } from './take-recorder';

/** The sound that cuts an answer lasts at least 350 ms (voice-activity.ts), a sample or two more by the time it is told. */
const BEFORE_CUT_MS = 450;
const VOICE_MIN_MS = 144;
/** A take this long with no voice up to here is left to the speech engine: whoever talks later in it is heard. */
const JUDGED_MS = 10_000;
const FRAME_S = 0.032;
/** The pitch of a voice, low man to high child. */
const PITCH_HZ = [80, 400] as const;
/** So alike is a voice one pitch later; a noise is not. */
const ALIKE = 0.7;
/** Quieter than this, or than a quarter of the loudest frame this near, is between two sounds. (Near: a hit on the table hides the voice around it, not the sentence it fell in.) */
const LOUD_RMS = 0.008;
const LOUD_SHARE = 0.25;
const NEAR_MS = 250;
/** The pitch of someone talking moves at least this much (the middle eight tenths of it, as a share); a beep, a ring or a knock that hums stays where it is. (Recorded doors and pans that hummed on: 0.01 at most; someone flat of voice across a room: 0.03.) */
const PITCH_MOVES = 0.02;

/** How many ms of `samples`, from `fromMs` on, are loud and repeat at a pitch that moves as a voice's does. */
export function voicedMs(samples: Float32Array, rate: number, fromMs = 0): number {
  const size = Math.round(rate * FRAME_S), hop = size >> 1;
  const [least, most] = [Math.floor(rate / PITCH_HZ[1]), Math.ceil(rate / PITCH_HZ[0])];
  const likeness = new Float32Array(most - least + 1);
  const frames: { rms: number; alike: number; lag: number }[] = [];
  for (let at = Math.max(0, Math.round((fromMs / 1000) * rate)); at + size + most <= samples.length; at += hop) {
    let own = 0;
    for (let i = at; i < at + size; i++) own += samples[i]! ** 2;
    const rms = Math.sqrt(own / size);
    let alike = 0, pitch = 0;
    if (rms > LOUD_RMS) {
      let later = 0;
      for (let i = at + least; i < at + least + size; i++) later += samples[i]! ** 2;
      for (let lag = least; lag <= most; lag++) {
        let both = 0;
        for (let i = at; i < at + size; i++) both += samples[i]! * samples[i + lag]!;
        likeness[lag - least] = both / Math.sqrt(own * later + 1e-12);
        later += samples[at + lag + size]! ** 2 - samples[at + lag]! ** 2;
      }
      alike = Math.max(...likeness);
      // The first of them: a steady tone is as alike two and three pitches later.
      pitch = least + likeness.findIndex((x) => x >= 0.97 * alike);
    }
    frames.push({ rms, alike, lag: pitch });
  }
  const near = Math.round(NEAR_MS / ((hop / rate) * 1000));
  const loudest = (at: number) => { let m = 0; for (let i = Math.max(0, at - near); i <= at + near && i < frames.length; i++) m = Math.max(m, frames[i]!.rms); return m; };
  const voiced = frames.filter((f, i) => f.alike > ALIKE && f.rms > LOUD_SHARE * loudest(i)), lags = voiced.map((f) => f.lag).sort((a, b) => a - b);
  const at = (share: number) => lags[Math.floor((lags.length - 1) * share)]!;
  if (!lags.length || at(0.9) - at(0.1) < PITCH_MOVES * at(0.5)) return 0;
  return voiced.length * ((hop / rate) * 1000);
}

/** This much less than was recorded is nothing missing: a recorder takes a moment to begin. */
const LACKS_MS = 500;

/**
 * Whether what could be decoded of a take reaches its last loud sound, `quietMs` before its end: then no voice found in it
 * is no voice in it. A busy browser hands over less than was recorded (2026-12-29: 1560 of 2151 ms, 1.2 s of them the
 * quiet after a noise, and the noise went out as a message). Lacking more than the quiet, it may have lacked the words.
 */
export function reachesLastSound(takeMs: number, heardMs: number, quietMs: number): boolean {
  return heardMs >= takeMs - Math.max(LACKS_MS, quietMs);
}

/**
 * Whether someone talked in the take that opened when the answer was stopped, `cutAt` on the recorder's clock, and by
 * how much voice; `heardMs`: how much of the take could be decoded. A take that cannot be decoded says no.
 */
export async function someoneSpoke(take: Take, cutAt: number, decode: DecodeAudio | null = browserDecoder()): Promise<{ spoke: boolean; voicedMs: number | null; heardMs?: number }> {
  if (!decode) return { spoke: false, voicedMs: null };
  try {
    const audio = await decode(await take.blob.arrayBuffer());
    const repeat = findBlockRepeat(audio.getChannelData(0), audio.sampleRate);
    const heard = audio.getChannelData(0);
    const samples = repeat && repeat !== 'none' ? removeBlockRepeat(heard, repeat) : heard;
    const from = take.from === undefined ? 0 : Math.max(0, cutAt - BEFORE_CUT_MS - take.from), heardMs = (samples.length / audio.sampleRate) * 1000;
    const ms = voicedMs(samples.subarray(0, Math.round(((from + JUDGED_MS) / 1000) * audio.sampleRate)), audio.sampleRate, from);
    return { spoke: ms >= VOICE_MIN_MS || heardMs > from + JUDGED_MS, voicedMs: ms, heardMs: Math.round(heardMs) };
  } catch {
    return { spoke: false, voicedMs: null };
  }
}
