/**
 * The recorder of voice mode's takes: one MediaRecorder per take, on the conversation's one
 * microphone stream (voice-mic.ts).
 *
 * A take normally begins when it is opened. For talking over an answer that is too late: the
 * talk-over is reported after a quarter second and more of loud time, so a recording begun
 * then held nothing of a short word ("stop"), the take read as a noise, and the answer went on
 * over the person. So the recording may begin early: when the detector starts counting loud
 * time toward a talk-over (`follow(true)`, VoiceActivity.rising), dropped when that count is
 * spent to nothing (`follow(false)`), and taken as the take when the talk-over opens one
 * (`start()`). The take then holds the sound from about its first loud sample.
 *
 * Only for a mic the browser cancels the output from (`mayBeginEarly`). One that hears the
 * speaker would record the answer's own voice, and the transcription would write it down as
 * the person's words.
 *
 * What this does not do: a word has to be reported as a talk-over first. Measured 2026-12-21
 * on a silent sound card (Chromium, its cancelling on): of a made-up "Stop." of 0.26 s and
 * of 0.47 s said over an answer, the mic read 0 to 4 samples in a row over the level for
 * speech, where a talk-over takes 6 (voice-activity.ts, CANCELLED_BARGE_IN_OPTIONS), so the
 * answer was not stopped in 12 of 12 runs. That is the hearing's limit, not the recording's.
 */

export interface Take {
  blob: Blob;
  format: string;
  ms: number;
}

/** The recorder's format and the name the transcribe route takes for it. */
function recorderFormat(): { mimeType?: string; format: string } {
  const R = typeof MediaRecorder !== 'undefined' ? MediaRecorder : undefined;
  for (const [mimeType, format] of [['audio/webm;codecs=opus', 'webm'], ['audio/webm', 'webm'], ['audio/mp4', 'mp4']] as const) {
    if (R?.isTypeSupported?.(mimeType)) return { mimeType, format };
  }
  return { format: 'webm' };
}

type MakeRecorder = (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder;

export class TakeRecorder {
  private recorder: MediaRecorder | null = null;
  private parts: Blob[] = [];
  private startedAt = 0;
  /** The running recording began on the detector's count, and no take has taken it yet. */
  private early = false;
  /** The running take is a recording that began early: it holds the sound that opened it. */
  private taken = false;
  /** Recordings begun early, and how each ended, for the log line real use is read by. */
  readonly earlyCounts = { begun: 0, dropped: 0, taken: 0 };

  constructor(
    private readonly stream: MediaStream,
    /** The browser takes what it plays out of this mic, so a recording under an answer holds the person only. */
    private readonly mayBeginEarly: () => boolean,
    private readonly make: MakeRecorder = (stream, options) => new MediaRecorder(stream, options),
    private readonly now: () => number = () => performance.now(),
  ) {}

  get recording(): boolean {
    return this.recorder?.state === 'recording';
  }

  /** The take running now began before it was opened: the sound that opened it is in it. */
  get beganEarly(): boolean {
    return this.taken && this.recording;
  }

  private begin(): void {
    const { mimeType } = recorderFormat();
    const recorder = this.make(this.stream, mimeType ? { mimeType } : undefined);
    // Each recording fills its own list: a part that arrives late never lands in the next take.
    const parts: Blob[] = [];
    this.parts = parts;
    recorder.ondataavailable = (e) => { if (e.data.size > 0) parts.push(e.data); };
    recorder.start(1000);
    this.recorder = recorder;
    this.startedAt = this.now();
  }

  /**
   * One sample of hearing for a talk-over (an answer is read, or the session works): `rising`
   * is whether loud time is being counted toward one. A recording begins with the count and is
   * dropped when the count is spent. A take that is already running is left alone.
   */
  follow(rising: boolean): void {
    if (!rising) {
      if (!this.early) return;
      this.earlyCounts.dropped++;
      this.discard();
      return;
    }
    if (this.recorder || !this.mayBeginEarly()) return;
    try {
      this.begin();
      this.early = true;
      this.earlyCounts.begun++;
    } catch {
      // No recorder now: the take begins when it is opened, as it does on every other mic.
      this.recorder = null;
    }
  }

  /** A take opens. A recording that began early is that take; otherwise a new one begins now. */
  start(): void {
    if (this.early && this.recording) {
      this.early = false;
      this.taken = true;
      this.earlyCounts.taken++;
      return;
    }
    this.discard();
    this.begin();
  }

  /**
   * What the take holds so far, while it goes on (the recorder hands a part every second, the
   * first one carrying the header): the live words are drafted from it. Null with no take or no part yet.
   */
  peek(): Take | null {
    if (!this.recorder || this.recorder.state === 'inactive' || !this.parts.length) return null;
    const blob = new Blob(this.parts, { type: this.recorder.mimeType || 'audio/webm' });
    return { blob, format: recorderFormat().format, ms: this.now() - this.startedAt };
  }

  /** The take so far, whole; null when no take is running. */
  finish(): Promise<Take | null> {
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') return Promise.resolve(null);
    this.recorder = null;
    this.early = false;
    this.taken = false;
    const ms = this.now() - this.startedAt;
    const parts = this.parts;
    this.parts = [];
    return new Promise((resolve) => {
      recorder.onstop = () => {
        const blob = new Blob(parts, { type: recorder.mimeType || 'audio/webm' });
        resolve(blob.size > 0 ? { blob, format: recorderFormat().format, ms } : null);
      };
      recorder.stop();
    });
  }

  discard(): void {
    const recorder = this.recorder;
    this.recorder = null;
    this.early = false;
    this.taken = false;
    this.parts = [];
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.stop();
    }
  }
}
