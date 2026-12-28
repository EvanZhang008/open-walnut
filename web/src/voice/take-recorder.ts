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
 * one (`start()`). That is a sample or two after the voice began, so it records the microphone as it
 * was a moment ago (late-mic.ts), and the first consonant is in the take. Its end is late by as much:
 * `finish` waits for a sound it has not recorded yet, and only for one (`quietMs`). That copy goes through
 * the page's audio, which a browser may stop in the middle of a take: the microphone itself is recorded
 * beside it, and is the take then, short of its first consonant only.
 *
 * Why the second sample and not the first: a key press or a click is one loud sample, and
 * each one made and stopped a recorder, dozens in an answer read to someone typing. Under the
 * six recorded answers with nobody talking (tests/fixtures/voice-cancelled-mic), loud time
 * began to be counted 12 times, 9 of them for one sample: 3 recorders are made, not 12.
 *
 * Through any mic whose output can be measured. One that hears the speaker (the Mac app's: no
 * browser cancels the answer from it) stops the answer the moment the talk-over is told, a third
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
 * speech start follows is never sent through such a mic: any noise can hold an answer, and a
 * speech engine may write a made-up word for a noise, which would cut the answer and go to the
 * session as the person's message. (A mic that hears the speaker: someone-spoke.ts.)
 */

import { LATE_MS, type LateMic } from './late-mic';

export interface Take {
  blob: Blob;
  format: string;
  ms: number;
  /** When its first sound was in the room, on the recorder's clock (`performance.now`). */
  from?: number;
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

/** The microphone a moment ago, as a recording reads it. */
type LateSound = Pick<LateMic, 'stream' | 'breaks'>;

/** One MediaRecorder and what it handed over so far. */
interface Recording {
  recorder: MediaRecorder;
  /** Its own list: a part that arrives late never lands in the next take. */
  parts: Blob[];
  startedAt: number;
  /** It is of the late mic: its sound is this much behind (0: the mic itself). */
  lateMs: number;
  /** How often the late mic had fallen silent when it began. */
  breaks: number;
}

const blobOf = (r: Recording) => new Blob(r.parts, { type: r.recorder.mimeType || 'audio/webm' });
const takeOf = (r: Recording, ms: number): Take | null => {
  const blob = blobOf(r);
  return blob.size > 0 ? { blob, format: recorderFormat().format, ms, from: r.startedAt - r.lateMs } : null;
};
const drop = (r: Recording | null): void => {
  if (!r || r.recorder.state === 'inactive') return;
  r.recorder.ondataavailable = null;
  r.recorder.onstop = null;
  r.recorder.stop();
};

export class TakeRecorder {
  private run: Recording | null = null;
  /** The microphone itself, recorded beside a recording of the late mic. */
  private spare: Recording | null = null;
  /** The running recording began on the detector's count, and no take has taken it yet. */
  private early = false;
  /** That early recording is a standby one (`standby`). */
  private held = false;
  /** Samples in a row the detector's count has been running with nothing recording. */
  private rises = 0;
  /** A finished recording is waiting for its last sound; resolved when none is. */
  private ending: Promise<unknown> = Promise.resolve();
  /** Recordings begun early, and how each ended, for the log line real use is read by. */
  readonly earlyCounts = { begun: 0, dropped: 0, taken: 0 };

  constructor(
    private readonly stream: MediaStream,
    /** The same microphone a moment ago: what a recording begun by a talk-over is of. */
    private readonly late: LateSound | null = null,
    private readonly make: MakeRecorder = (stream, options) => new MediaRecorder(stream, options),
    private readonly now: () => number = () => performance.now(),
  ) {}

  get recording(): boolean {
    return this.run?.recorder.state === 'recording';
  }

  private record(stream: MediaStream, lateMs: number): Recording {
    const { mimeType } = recorderFormat();
    const recorder = this.make(stream, mimeType ? { mimeType } : undefined);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) parts.push(e.data); };
    recorder.start(1000);
    return { recorder, parts, startedAt: this.now(), lateMs, breaks: this.late?.breaks ?? 0 };
  }

  /** `late`: from a moment ago on, where the page's audio runs. */
  private begin(late = false): void {
    const behind = late ? this.late?.stream ?? null : null;
    this.run = this.record(this.stream, 0);
    this.spare = null;
    if (behind) {
      try {
        const run = this.record(behind, LATE_MS);
        this.spare = this.run;
        this.run = run;
      } catch { /* The microphone itself is being recorded. */ }
    }
    this.rises = 0;
  }

  /** The recording to read from: once the late mic fell silent in it, the one of the microphone itself. */
  private current(): Recording | null {
    if (this.run && this.spare && this.broke(this.run)) {
      drop(this.run);
      this.run = this.spare;
      this.spare = null;
    }
    return this.run;
  }

  private broke(r: Recording): boolean {
    return r.lateMs > 0 && r.breaks !== this.late?.breaks;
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
    if (this.run) return;
    if (++this.rises < EARLY_AFTER_SAMPLES) return;
    try {
      this.begin(true);
      this.early = true;
      this.earlyCounts.begun++;
    } catch {
      // No recorder now: the take begins when it is opened, as it does on every other mic.
      this.run = null;
    }
  }

  /**
   * A recording begins though no take is open and nothing was heard yet: the stretch in which the
   * engine reads the take before, when someone who talks on would otherwise not be recorded. It is
   * the next take when one opens (`start`), is handed over by `finish` or dropped by `discard`;
   * the count of loud time (`follow`) leaves it alone. Nothing happens while a recording runs.
   */
  standby(): void {
    if (this.run) return;
    try {
      this.begin();
      this.early = true;
      this.held = true;
      this.earlyCounts.begun++;
    } catch {
      // No recorder now: the next take begins when it is opened.
      this.run = null;
    }
  }

  /** A standby recording is there: running, or stopped by the browser (the microphone went away) with what it recorded until then. */
  get standingBy(): boolean {
    return this.held && this.run !== null;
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
    const run = this.current();
    if (!run || run.recorder.state === 'inactive' || !run.parts.length) return null;
    return { blob: blobOf(run), format: recorderFormat().format, ms: this.now() - run.startedAt };
  }

  /**
   * The take up to this moment, while it goes on: the recorder is asked for what it has not handed
   * over yet, where `peek` can be a second behind. One of the late mic is asked a moment later, once this
   * moment's sound is in it. Null with no take, or one that ended meanwhile.
   */
  async soFar(): Promise<Take | null> {
    const run = this.current();
    if (!run || run.recorder.state !== 'recording') return null;
    if (run.lateMs) {
      await new Promise((resolve) => setTimeout(resolve, run.lateMs));
      if (this.current() !== run) return null;
    }
    const ms = this.now() - run.startedAt;
    return new Promise((resolve) => {
      // Heard after `ondataavailable`, so the part is in the list; a recorder that stops hands one over too.
      run.recorder.addEventListener('dataavailable', () => { resolve(run.parts.length ? { blob: blobOf(run), format: recorderFormat().format, ms, from: run.startedAt - run.lateMs } : null); }, { once: true });
      run.recorder.requestData();
    });
  }

  /**
   * The take so far, whole; null when no take is running. A recorder the browser stopped by itself (the
   * microphone went away in the middle of a sentence) still hands over what it recorded until then.
   * `quietMs`: how long nothing has been heard. A recording of the late mic goes on until the last sound is
   * in it, so one that ends on a pause ends at once and one cut off in a word a moment later.
   */
  async finish(quietMs = 0): Promise<Take | null> {
    const run = this.current();
    const spare = this.spare;
    this.letGo();
    if (!run) return null;
    const waitMs = Math.max(0, run.lateMs - quietMs);
    const whole = this.end(run, waitMs);
    if (!spare) return whole;
    // (Ended at the same moment as ever: what it holds is up to now.)
    const itself = this.end(spare, 0);
    if (waitMs) this.ending = Promise.all([this.ending, whole]);
    const take = await whole;
    return take && !this.broke(run) ? take : itself;
  }

  /** The recording stops, `waitMs` from now: what it holds, null for nothing. */
  private end(r: Recording, waitMs: number): Promise<Take | null> {
    const ms = this.now() - r.startedAt + waitMs;
    if (r.recorder.state === 'inactive') return Promise.resolve(takeOf(r, ms));
    return new Promise((resolve) => {
      r.recorder.onstop = () => resolve(takeOf(r, ms));
      if (!waitMs) r.recorder.stop();
      // (The browser may stop it first, the page's audio gone: `onstop` hands over what it holds.)
      else setTimeout(() => { if (r.recorder.state !== 'inactive') r.recorder.stop(); }, waitMs);
    });
  }

  /** Every finished recording has its last sound: the page's audio may close. */
  get ended(): Promise<unknown> {
    return this.ending;
  }

  discard(): void {
    drop(this.run);
    drop(this.spare);
    this.letGo();
  }

  private letGo(): void {
    this.run = null;
    this.spare = null;
    this.early = false;
    this.held = false;
    this.rises = 0;
  }
}
