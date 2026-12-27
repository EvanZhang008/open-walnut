/**
 * The recorder of voice mode's takes: one MediaRecorder per take, on the conversation's one
 * microphone stream (voice-mic.ts).
 *
 * A take normally begins when it is opened. For talking over an answer that is too late: the
 * talk-over is reported after a quarter second and more of loud time, so a recording begun
 * then misses the first words of someone who goes on talking. So the recording may begin
 * early: while the detector counts loud time toward a talk-over (`follow(true)`,
 * VoiceActivity.rising) it begins at the second sample in a row, it is dropped when that count
 * is spent to nothing (`follow(false)`), and it is taken as the take when the talk-over opens
 * one (`start()`). The take then holds the sound from one sample (50 ms) after it began.
 *
 * Why the second sample and not the first: a key press or a click is one loud sample, and
 * each one made and stopped a recorder, dozens in an answer read to someone typing. Under the
 * six recorded answers with nobody talking (tests/fixtures/voice-cancelled-mic), loud time
 * began to be counted 12 times, 9 of them for one sample: 3 recorders are made, not 12.
 *
 * Through any mic whose output can be measured. One that hears the speaker (the Mac app's: no
 * browser cancels the answer from it) cuts the answer the moment the talk-over is told, a third
 * of a second and more into the person's words; a take begun only then lost their first words
 * (2026-12-26). Begun with the count, it holds them, under what the mic heard of the answer in
 * that third of a second: the person is the louder of the two there, or no talk-over was told.
 * Never under the device's own voice, whose level nothing measures (voice-mic.ts).
 *
 * What this does not do: a short word said alone ("stop") is still not heard. Measured
 * 2026-12-21 on a silent sound card (Chromium, its cancelling on): of a made-up "Stop." of
 * 0.26 s and of 0.47 s said over an answer, the mic read 0 to 4 samples in a row over the
 * level for speech, where a talk-over takes 6 (voice-activity.ts, CANCELLED_BARGE_IN_OPTIONS),
 * so the answer was not stopped in 12 of 12 runs. And a take that holds an answer in which no
 * speech start follows is dropped, never transcribed: any noise can hold an answer, and a
 * speech engine may write a made-up word for a noise, which would cut the answer and go to the
 * session as the person's message.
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

/** Samples in a row of loud time being counted before a recording begins: one is a key press or a click. */
const EARLY_AFTER_SAMPLES = 2;

export class TakeRecorder {
  private recorder: MediaRecorder | null = null;
  private parts: Blob[] = [];
  private startedAt = 0;
  /** The running recording began on the detector's count, and no take has taken it yet. */
  private early = false;
  /** That early recording is a standby one (`standby`). */
  private held = false;
  /** Samples in a row the detector's count has been running with nothing recording. */
  private rises = 0;
  /** Recordings begun early, and how each ended, for the log line real use is read by. */
  readonly earlyCounts = { begun: 0, dropped: 0, taken: 0 };

  constructor(
    private readonly stream: MediaStream,
    private readonly make: MakeRecorder = (stream, options) => new MediaRecorder(stream, options),
    private readonly now: () => number = () => performance.now(),
  ) {}

  get recording(): boolean {
    return this.recorder?.state === 'recording';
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
    this.rises = 0;
  }

  /**
   * One sample of hearing for a talk-over (an answer is read, or the session works): `rising`
   * is whether loud time is being counted toward one. A recording begins at the second such
   * sample in a row (a single loud sample is spent by the quiet one after it, whatever the
   * detector's options) and is dropped when the count is spent. A take that is already running
   * is left alone.
   */
  follow(rising: boolean): void {
    if (!rising) {
      this.rises = 0;
      // (A standby recording is not the count's to drop: who asked for it ends it.)
      if (!this.early || this.held) return;
      this.earlyCounts.dropped++;
      this.discard();
      return;
    }
    if (this.recorder) return;
    if (++this.rises < EARLY_AFTER_SAMPLES) return;
    try {
      this.begin();
      this.early = true;
      this.earlyCounts.begun++;
    } catch {
      // No recorder now: the take begins when it is opened, as it does on every other mic.
      this.recorder = null;
    }
  }

  /**
   * A recording begins though no take is open and nothing was heard yet: the stretch in which the
   * engine reads the take before, when someone who talks on would otherwise not be recorded. It is
   * the next take when one opens (`start`), is handed over by `finish` or dropped by `discard`;
   * the count of loud time (`follow`) leaves it alone. Nothing happens while a recording runs.
   */
  standby(): void {
    if (this.recorder) return;
    try {
      this.begin();
      this.early = true;
      this.held = true;
      this.earlyCounts.begun++;
    } catch {
      // No recorder now: the next take begins when it is opened.
      this.recorder = null;
    }
  }

  /** A standby recording is there: running, or stopped by the browser (the microphone went away) with what it recorded until then. */
  get standingBy(): boolean {
    return this.held && this.recorder !== null;
  }

  /** A take opens. A recording that began early is that take; otherwise a new one begins now. */
  start(): void {
    // (A standby recording the browser stopped is still that take: it hands over what it holds.)
    if (this.early && (this.recording || this.standingBy)) {
      this.early = false;
      this.held = false;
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

  /**
   * The take up to this moment, while it goes on: the recorder is asked for what it has not handed
   * over yet, where `peek` can be a second behind. Null with no take.
   */
  soFar(): Promise<Take | null> {
    const recorder = this.recorder;
    if (!recorder || recorder.state !== 'recording') return Promise.resolve(null);
    const parts = this.parts;
    const ms = this.now() - this.startedAt;
    return new Promise((resolve) => {
      // Heard after `ondataavailable`, so the part is in the list; a recorder that stops hands one over too.
      recorder.addEventListener('dataavailable', () => {
        resolve(parts.length ? { blob: new Blob(parts, { type: recorder.mimeType || 'audio/webm' }), format: recorderFormat().format, ms } : null);
      }, { once: true });
      recorder.requestData();
    });
  }

  /**
   * The take so far, whole; null when no take is running. A recorder the browser stopped by itself (the
   * microphone went away in the middle of a sentence) still hands over what it recorded until then.
   */
  finish(): Promise<Take | null> {
    const recorder = this.recorder;
    if (!recorder) return Promise.resolve(null);
    this.recorder = null;
    this.early = false;
    this.held = false;
    this.rises = 0;
    const ms = this.now() - this.startedAt;
    const parts = this.parts;
    this.parts = [];
    if (recorder.state === 'inactive') {
      const blob = new Blob(parts, { type: recorder.mimeType || 'audio/webm' });
      return Promise.resolve(blob.size > 0 ? { blob, format: recorderFormat().format, ms } : null);
    }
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
    this.held = false;
    this.rises = 0;
    this.parts = [];
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.stop();
    }
  }
}
