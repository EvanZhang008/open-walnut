/** STT engine abstraction types */

export interface SttRequest {
  /** Base64-encoded audio data */
  audio: string;
  /** Audio format (webm, wav, mp3, etc.) */
  format: string;
  /** ISO 639-1 language hint. Empty/undefined = auto-detect. */
  language?: string;
  /**
   * `language` is no hint: the text is to be written in it, whatever the engine would pick. Only voice
   * mode's stop word asks so, for a clip it reads once more as English (the draft route's
   * `forceLanguage`). Qwen3-ASR on Linux (engine-llama.ts) begins the model's answer in that language
   * for such a request alone, and leaves every other language, a dictation's set one and the language
   * recheck's, to the model. Begun in a language, the model translates what it heard in another:
   * 2026-12-28, 36 public clips, with every named language forced: the recheck turned 1 English
   * sentence of 12 (1.7B) and 2 clips (0.6B) into half-translated Chinese, and with `en` set the small
   * model wrote 8 of 12 Chinese clips and the Chinese of 7 of 12 mixed ones in English. The Mac's
   * engine (engine-mlx.ts) writes in any language named, as it always has.
   */
  forceLanguage?: boolean;
  /** Domain vocabulary to bias decoder (e.g. "Kubernetes, TypeScript, Walnut"). */
  prompt?: string;
  /**
   * Aborted when nobody wants the answer any more (the browser dropped a live
   * draft). The daemon engines (mlx, whisper-server) honour it before handing
   * audio to the model and while waiting on it; one-shot engines ignore it.
   */
  signal?: AbortSignal;
  /** A live preview the final whole-clip text replaces: it may skip a second hearing. */
  preview?: boolean;
}

export interface SttResult {
  text: string;
  durationMs: number;
  /** How long the clip is once decoded, its long silences included (audio-convert.ts). Left out when it could not be decoded here. */
  audioMs?: number;
  /**
   * The language the engine says it read the clip in, in the engine's own name for it ("English",
   * "Cantonese"); the one asked for when the request named one. Left out by an engine that does not say.
   */
  language?: string;
  /** The engine and model that made the text (recorded with each take). */
  engine?: string;
  model?: string;
}

export interface SttEngine {
  readonly name: string;
  /** The model it runs, when it has one worth naming (recorded with each take). */
  readonly model?: string;
  /**
   * A language a request names changes what this engine writes, forced or not (the Mac's MLX engine).
   * An engine without it reads a named language only when forced (Qwen3-ASR on llama-server), so
   * hearing a take again "as Chinese" would be the first hearing once more: the language recheck is
   * left out there (index.ts).
   */
  readonly readsLanguageHint?: boolean;
  /** Check if this engine is available (model exists, binary found, etc.) */
  isAvailable(): Promise<{ available: boolean; error?: string }>;
  /** Transcribe audio to text */
  transcribe(req: SttRequest): Promise<SttResult>;
  /**
   * Gracefully shut down this engine, releasing resources.
   * For daemon-based engines (whisper-server), this kills the background process.
   * Optional — engines that hold no persistent resources can omit this.
   */
  shutdown?(): void;
  /**
   * Load the model into memory ahead of the first transcription. For
   * daemon-based engines this starts the daemon so the first dictation skips
   * the multi-second cold start. Optional — one-shot engines omit it.
   */
  warmup?(): Promise<void>;
  /**
   * Give the model's memory back now when nothing is in flight and the engine was last used at
   * least `idleMs` ago (machine memory pressure: releaseIdleSttEngines, server.ts). The next
   * transcription or warmup loads it again. True when a model was let go. An engine whose daemon
   * unloads its model by itself, or that holds none, answers false. Every engine with a shutdown()
   * has one (tests/core/stt/release-idle-under-pressure.test.ts).
   */
  releaseIfIdle?(idleMs: number): boolean;
}
