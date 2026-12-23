/**
 * What decides how the local voice sounds, read from the code, and the limits its
 * audio is held to. `record-voice.ts` writes both beside the numbers of a real
 * measurement (measured.json); tests/core/tts/voice-measured-guard.test.ts fails
 * when the code and that file part ways. How to measure: scripts/voice/README.md.
 */
import { createHash } from 'node:crypto';
import { QWEN_TTS_DEFAULT_MODEL, QWEN_TTS_DEFAULT_VOICE, qwenLangCode } from '../../src/core/tts/engine-qwen.js';
import { QWEN_TTS_PY } from '../../src/core/tts/qwen-daemon-script.js';
import { MIN_TTS_MLX_AUDIO } from '../../src/core/tts/qwen-setup.js';

/** The top-level parts of the daemon's script that shape the audio. The rest (its routes, its sleep, its locks) does not. */
const SOUND_PARTS = [
  'TEMPERATURE =', 'LANGUAGES =', 'def _reference(', 'def _load(', 'SAMPLE_RATE =', 'def pcm16(', 'def _flat(',
  'def max_steps(', 'def _chunks(', 'class Hush:', 'def _sound(',
];

/** One top-level statement of a Python script, first line and body, without its comments and docstrings. */
export function pythonPart(source: string, start: string): string {
  const lines = source.split('\n');
  const from = lines.findIndex((l) => l.startsWith(start));
  if (from < 0) throw new Error(`the voice daemon's script has no "${start}": name what replaced it in SOUND_PARTS`);
  let to = from + 1;
  while (to < lines.length && /^(\s|$)/.test(lines[to]!)) to++;
  return lines.slice(from, to).join('\n').replace(/^\s*"""[\s\S]*?"""$/gm, '').split('\n').filter((l) => /^\s*[^\s#]/.test(l)).join('\n');
}

export interface SoundSettings { model: string; voice: string; mlxAudio: string; languages: string; script: string }

/** The local voice's sound as this code makes it; `script` is a hash of the parts above. */
export function soundSettings(source = QWEN_TTS_PY): SoundSettings {
  const parts = SOUND_PARTS.map((p) => pythonPart(source, p)).join('\n');
  return {
    model: QWEN_TTS_DEFAULT_MODEL,
    voice: QWEN_TTS_DEFAULT_VOICE,
    mlxAudio: MIN_TTS_MLX_AUDIO,
    // What a Chinese, a mixed and an English piece are asked for as; measure-voice.py asks the same.
    languages: ['\u597d', '\u597d OK', 'OK'].map((t) => qwenLangCode(t, 'zh-CN')).join(),
    script: createHash('sha256').update(parts).digest('hex').slice(0, 16),
  };
}

/** The engines whose audio nobody measured, with their settings then and why. A new engine or voice is measured, or explained here. */
export const NOT_MEASURED: Record<string, { why: string; model?: string; voice?: string }> = {
  elevenlabs: { why: 'paid, and it reads whole answers only', model: 'eleven_flash_v2_5', voice: 'EXAVITQu4vr4xnSDxMaL' },
  device: { why: 'the voice the browser or the phone has' },
};

export interface GroupNumbers {
  pieces: number; measured: number; engines: string[]; pitchHz: number; pitchJumpSemitones: number; paceSyllablesPerSecond: number;
  paceSpreadPercent: number; loudnessRangeDb: number; longestPauseSeconds: number; firstSoundSeconds: number;
}
export interface VoiceReport {
  at: string; through: string; model: string; rev: string; mlxAudio: string | null; load: number; cached: number; breathsPerMinute: number;
  groups: Record<string, GroupNumbers>;
}

/** The groups of made-up lines (voice-lines.json), each one answer. */
export const LINE_GROUPS = ['zh', 'mixed', 'en'];

/**
 * Between what the user heard as a different person in every sentence (2026-12-22, three runs: pitch jumps
 * of 4.6 to 11.3 semitones, 4 to 9 breaths a minute) and the voice since then (0.7 to 2.4, and 0.6 to 1.8).
 */
export function outOfLimits(r: VoiceReport): string[] {
  const out: string[] = [];
  const hold = (where: string, what: string, v: number, min: number, max: number): void => {
    if (!(v >= min && v <= max)) out.push(`${where}: ${what} is ${v}, not ${min} to ${max}`);
  };
  hold('all', 'breaths a minute', r.breathsPerMinute, 0, 3);
  for (const name of LINE_GROUPS) {
    const g = r.groups[name];
    if (!g) { out.push(`${name}: not measured`); continue; }
    if (g.engines.join() !== 'qwen') out.push(`${name}: read by ${g.engines.join(' and ')}, not by the local voice alone`);
    if (g.measured !== g.pieces) out.push(`${name}: ${g.measured} of ${g.pieces} sentences measured`);
    hold(name, 'pitch in Hz', g.pitchHz, 75, 140);
    hold(name, 'largest pitch jump between two sentences, in semitones', g.pitchJumpSemitones, 0, 3.5);
    hold(name, 'pace in syllables a second', g.paceSyllablesPerSecond, 4.4, 6.5);
    hold(name, 'fastest sentence over the slowest, in percent', g.paceSpreadPercent, 0, 45);
    hold(name, 'loudness range in dB', g.loudnessRangeDb, 0, 5);
    hold(name, 'longest pause in seconds', g.longestPauseSeconds, 0, 1);
  }
  return out;
}
