/** STT engine abstraction types */

export interface SttRequest {
  /** Base64-encoded audio data */
  audio: string;
  /** Audio format (webm, wav, mp3, etc.) */
  format: string;
  /** ISO 639-1 language hint. Empty/undefined = auto-detect. */
  language?: string;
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
