/**
 * whisper.cpp local STT engine.
 *
 * Runs the whisper-cli binary with ffmpeg for audio conversion.
 */

import { execFile } from '../../lib/spawn-off-thread.js';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { log } from '../../logging/index.js';
import { toHeardWav, cleanupTempFile, isFfmpegAvailable } from './audio-convert.js';
import { sttSpawnEnv } from './spawn-env.js';
import { whisperThreadArgs } from './whisper-threads.js';
import { assertVoiceHere, voiceOffHere } from './voice-here.js';
import type { SttEngine, SttRequest, SttResult } from './types.js';

const execFileAsync = promisify(execFile);

interface WhisperCppConfig {
  binaryPath: string;   // path to whisper-cli or main binary
  modelPath: string;    // path to ggml model file
  vadModelPath?: string; // path to Silero VAD model — prevents hallucination during silence
  prompt?: string;       // domain words to bias decoder (max 224 tokens)
  /** Kill whisper-cli after this long; 0 or unset: no limit (dictation's default). */
  timeoutMs?: number;
  /** Kill whisper-cli when the request's signal aborts; unset: the signal is ignored. */
  abortOnSignal?: boolean;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}

/** Resolve a binary name to its full path via `which`. Returns null if not found. */
async function resolveBinary(name: string): Promise<string | null> {
  // Already an absolute path
  if (name.startsWith('/')) return (await fileExists(name)) ? name : null;
  try {
    // Augmented PATH: under launchd/systemd the inherited PATH misses Homebrew.
    const { stdout } = await execFileAsync('which', [name], { timeout: 5000, env: sttSpawnEnv() });
    const resolved = stdout.trim();
    return resolved || null;
  } catch {
    return null;
  }
}

export function createWhisperCppEngine(cfg: WhisperCppConfig): SttEngine {
  let resolvedBinaryPath: string | null = null;

  return {
    name: 'whisper-cpp',

    async isAvailable() {
      const off = voiceOffHere();
      if (off) return { available: false, error: off };
      resolvedBinaryPath = await resolveBinary(cfg.binaryPath);
      if (!resolvedBinaryPath) {
        return { available: false, error: `whisper-cpp binary not found: ${cfg.binaryPath}` };
      }
      if (!(await fileExists(cfg.modelPath))) {
        return { available: false, error: `Model file not found: ${cfg.modelPath}` };
      }
      if (cfg.vadModelPath && !(await fileExists(cfg.vadModelPath))) {
        return { available: false, error: `VAD model not found: ${cfg.vadModelPath}` };
      }
      if (!(await isFfmpegAvailable())) {
        return { available: false, error: 'ffmpeg is required for audio conversion but not found' };
      }
      return { available: true };
    },

    async transcribe(req: SttRequest): Promise<SttResult> {
      // Each call runs whisper-cli with the model: a voice process (voice-here.ts).
      assertVoiceHere();
      const t0 = Date.now();

      const { path: wavPath, audioMs } = await toHeardWav(req.audio, req.format);
      try {
        const args = [
          '-m', cfg.modelPath,
          '-f', wavPath,
          '--no-timestamps',
          '--max-context', '64',
          // Whispering-style noise suppression: reduce hallucination on silence/noise
          '--suppress-nst',
          '--no-speech-thold', '0.2',
          ...whisperThreadArgs(),
        ];
        if (cfg.vadModelPath) {
          args.push('--vad', '--vad-model', cfg.vadModelPath);
        }
        const effectivePrompt = req.prompt || cfg.prompt;
        if (effectivePrompt) {
          args.push('--prompt', effectivePrompt);
        }
        // whisper-cli defaults to 'en' — pass 'auto' for multilingual auto-detect
        args.push('-l', req.language || 'auto');

        const bin = resolvedBinaryPath ?? cfg.binaryPath;
        log.stt.info(`Running whisper-cpp: ${bin} ${args.join(' ')}`);

        const { stdout } = await execFileAsync(bin, args, {
          // Dictation: no timeout, whisper-cli is RAM-bounded (~115 MB/hr audio), not time-bounded.
          // A caller that must not wait forever (Voice Accuracy) sets its own.
          timeout: cfg.timeoutMs ?? 0,
          maxBuffer: 50 * 1024 * 1024,
          ...(cfg.abortOnSignal && req.signal ? { signal: req.signal } : {}),
        });

        const text = stdout.trim();
        return { text, durationMs: Date.now() - t0, audioMs };
      } finally {
        await cleanupTempFile(wavPath);
      }
    },
  };
}
