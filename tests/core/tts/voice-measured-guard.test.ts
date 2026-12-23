/**
 * A change of the local voice's engine or sound settings ships only with its audio measured again.
 *
 * On 2026-12-22 the voice was called fixed because every log line named the same voice, while the
 * audio changed its pitch, pace and breath in every sentence. Nobody had compared the audio.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_DEFAULT_VOICE } from '../../../src/core/tts/engine-elevenlabs.js';
import { TTS_ENGINE_IDS } from '../../../src/core/tts/types.js';
import { QWEN_TTS_PY } from '../../../src/core/tts/qwen-daemon-script.js';
import { NOT_MEASURED, outOfLimits, soundSettings, type SoundSettings, type VoiceReport } from '../../../scripts/voice/sound-settings.js';

const kept = JSON.parse(readFileSync(new URL('../../../scripts/voice/measured.json', import.meta.url), 'utf8')) as {
  sound: SoundSettings; report: VoiceReport;
};
const MEASURE = 'the voice changed: measure its audio again (scripts/voice/README.md), never edit measured.json by hand';

describe('the voice that ships is the voice that was measured', () => {
  it('the model, the reference and the sound settings are those of the kept measurement', () => {
    expect(soundSettings(), MEASURE).toEqual(kept.sound);
  });

  it('every engine was measured, or says why not', () => {
    const why = 'measure the new engine or voice, or say in NOT_MEASURED (scripts/voice/sound-settings.ts) why not';
    expect([...TTS_ENGINE_IDS].sort(), why).toEqual(['qwen', ...Object.keys(NOT_MEASURED)].sort());
    expect(NOT_MEASURED.elevenlabs, why).toMatchObject({ model: ELEVENLABS_DEFAULT_MODEL, voice: ELEVENLABS_DEFAULT_VOICE });
  });

  it('the kept numbers are of that model and within the limits', () => {
    expect(kept.report.model).toBe(kept.sound.model);
    expect(outOfLimits(kept.report)).toEqual([]);
  });

  it('a change that is heard asks for a new measurement; one that is not does not', () => {
    const now = soundSettings().script;
    const changed = (from: RegExp, to: string): string => {
      expect(QWEN_TTS_PY).toMatch(from);
      return soundSettings(QWEN_TTS_PY.replace(from, to)).script;
    };
    expect(changed(/^TEMPERATURE = .*/m, 'TEMPERATURE = 0.95')).not.toBe(now);
    expect(changed(/streaming_interval=[\d.]+/, 'streaming_interval=9')).not.toBe(now);
    expect(changed(/HOLD, AHEAD, FADE = .*/, 'HOLD, AHEAD, FADE = 1, 1, 1')).not.toBe(now);
    expect(changed(/b64decode\("/, 'b64decode("AAAA')).not.toBe(now);
    expect(changed(/REFERENCE = _reference\(.*/, 'REFERENCE = None')).not.toBe(now);
    expect(changed(/^EXIT_AFTER_S = .*/m, 'EXIT_AFTER_S = 60')).toBe(now);
    expect(changed(/"""Silences the pauses.*/, '"""Other words."""')).toBe(now);
  });

  it('the limits refuse another voice, an uneven pace and breaths, each by itself, and an answer another engine finished', () => {
    const zh = kept.report.groups.zh!;
    const as = (g: Partial<typeof zh>): VoiceReport => ({ ...kept.report, groups: { ...kept.report.groups, zh: { ...zh, ...g } } });
    // What the user heard on 2026-12-22, each number from a run before the fix.
    for (const pitchJumpSemitones of [4.6, 4.9, 5.6]) expect(outOfLimits(as({ pitchJumpSemitones }))).toHaveLength(1);
    for (const paceSpreadPercent of [54, 66]) expect(outOfLimits(as({ paceSpreadPercent }))).toHaveLength(1);
    expect(outOfLimits(as({ paceSyllablesPerSecond: 4.2 }))).toHaveLength(1);
    for (const breathsPerMinute of [4.2, 5, 8.9]) expect(outOfLimits({ ...kept.report, breathsPerMinute })).toHaveLength(1);
    expect(outOfLimits(as({ engines: ['elevenlabs', 'qwen'] }))).toHaveLength(1);
    expect(outOfLimits({ ...kept.report, groups: { zh } })).toHaveLength(2);
  });
});
