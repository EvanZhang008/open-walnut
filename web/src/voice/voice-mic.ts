/**
 * Voice mode's microphone: one stream for the whole conversation, its loudness
 * (for voice activity), whether it delivers sound at all (mic-health.ts, the same
 * rule dictation uses) and a recorder per take (take-recorder.ts).
 *
 * What it asks for is in utils/mic-constraints.ts (conversationAudioConstraints):
 * a Chromium browser cancels the answer it plays out of the mic; WebKit keeps
 * echo cancellation off (there it rebuilds the audio device whenever the output
 * changes, and voice mode changes the output on every answer, so the mic would
 * stall mid-sentence). What still leaks from the speaker into the mic is told
 * apart from the person by voice-activity.ts (it hears the output level too).
 * While the mic is open the music of this machine stays paused
 * (api/media-hold.ts), as it does for dictation.
 */

import { acquireMediaHold, type MediaHoldHandle } from '@/api/media-hold';
import { conversationAudioConstraints, unprocessedAudioConstraints } from '@/utils/mic-constraints';
import { openCapture } from '@/utils/capture-open';
import { byteFrameRms, initialMicHealth, micHealthTick, micHealthTrackEnded, SAMPLE_INTERVAL_MS, type MicHealthState } from '@/utils/mic-health';
import { LateMic } from './late-mic';
import { TakeRecorder, type Take } from './take-recorder';
import { floatRms, type VoiceActivity } from './voice-activity';

export interface MicSample {
  /** Loudness now (RMS of the float frame, 0..1): voice activity reads it. */
  rms: number;
  /** The mic warning now (mic-health.ts): no sound at all, or the device went away. */
  warning: string | null;
}

/** The loudness an analyser carries now (RMS of its float frame); `buf` is the analyser's own size. */
export function analyserRms(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buf);
  return floatRms(buf);
}

export class VoiceMic {
  private readonly takes: TakeRecorder;
  private readonly buf: Float32Array<ArrayBuffer>;
  private readonly bytes: Uint8Array<ArrayBuffer>;
  private health: MicHealthState = initialMicHealth();
  private warning: string | null = null;
  private lastHealthAt = 0;
  private closed = false;
  /** The same microphone with none of the browser's processing (openUnprocessed); it closes with this mic. */
  private unprocessed: MediaStream | null = null;
  private readonly beside: { close(): void }[] = [];

  private constructor(
    private readonly stream: MediaStream,
    private readonly analyser: AnalyserNode,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly hold: MediaHoldHandle,
    /** The microphone a moment ago, for the recording a talk-over begins; null where it cannot be made. */
    private readonly late: LateMic | null = null,
  ) {
    this.buf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.bytes = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    this.takes = new TakeRecorder(stream, late);
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        const tick = micHealthTrackEnded(this.health);
        this.health = tick.state;
        this.warning = tick.warning;
      });
    }
  }

  /**
   * The conversation's microphone, asked for after the frame that shows it opening or listening
   * (capture-open.ts). Null when `wanted()` says no by then (paused again, closed): no device was
   * opened.
   */
  static async open(ctx: AudioContext, wanted: () => boolean): Promise<VoiceMic | null> {
    // The music is held off now, before the wait for the frame, so it is already off when the first words come.
    const hold = acquireMediaHold('voice-conversation');
    let stream: MediaStream | null = null;
    try {
      stream = await openCapture({ audio: conversationAudioConstraints() }, wanted);
      if (!stream) { hold.release(); return null; }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      return new VoiceMic(stream, analyser, source, hold, LateMic.of(ctx, source));
    } catch (err) {
      // A step after the open failed: the microphone it gave goes off with it.
      for (const track of stream?.getTracks() ?? []) track.stop();
      hold.release();
      throw err;
    }
  }

  /** What the browser says it does to this mic's sound (for the log line real use is read by). */
  get processing(): { echoCancellation: boolean | null; noiseSuppression: boolean | null; autoGainControl: boolean | null } {
    const s = this.stream.getAudioTracks()[0]?.getSettings?.() ?? {};
    return { echoCancellation: s.echoCancellation ?? null, noiseSuppression: s.noiseSuppression ?? null, autoGainControl: s.autoGainControl ?? null };
  }

  /** The browser takes what it plays out of this mic. */
  get echoCancelled(): boolean {
    return this.processing.echoCancellation === true;
  }

  /** One reading. The health rule counts its own ticks, so it is fed at its own pace. */
  sample(now = performance.now()): MicSample {
    const rms = analyserRms(this.analyser, this.buf);
    if (now - this.lastHealthAt >= SAMPLE_INTERVAL_MS) {
      this.lastHealthAt = now;
      // Bytes on purpose: DEAD_STREAM_RMS is measured on the byte frame (see byteFrameRms).
      this.analyser.getByteTimeDomainData(this.bytes);
      const tick = micHealthTick(this.health, byteFrameRms(this.bytes));
      this.health = tick.state;
      this.warning = tick.warning;
    }
    return { rms, warning: this.warning };
  }

  get recording(): boolean {
    return this.takes.recording;
  }

  /** A take opens: the recording that began with the sound of a talk-over, or a new one. */
  startTake(): void {
    this.takes.start();
  }

  /**
   * One sample of hearing for a talk-over (an answer is read, or the session works), judged by
   * `activity`: true when it reports one. The recording of the take that opens then began with
   * the count of loud time, so the first words are in it (take-recorder.ts). Never under the
   * device's own voice (`echo` null): nothing measures it, so nothing says the person is the
   * louder one. `dipped`: the answer is
   * turned down or just was (voice-speaker.ts `dipped()`), so the sample teaches nothing of the room.
   */
  hearTalkOver(activity: VoiceActivity, rms: number, now: number, echo: number | null, dipped = false): boolean {
    const heard = activity.push(rms, now, echo, dipped) === 'speech-start';
    this.takes.follow(echo !== null && activity.rising);
    return heard;
  }

  /** Recordings begun early and how each ended, for the log line. */
  get earlyTakes(): { begun: number; dropped: number; taken: number } {
    return { ...this.takes.earlyCounts };
  }

  /** What the take holds so far, while it goes on: the live words are drafted from it. Null with no take or no part yet. */
  peekTake(): Take | null {
    return this.takes.peek();
  }

  /** The take up to this moment, while it goes on (take-recorder.ts). Null with no take. */
  takeSoFar(): Promise<Take | null> {
    return this.takes.soFar();
  }

  /** A recording begins while the engine reads the take before (take-recorder.ts `standby`). */
  standby(): void {
    this.takes.standby();
  }

  get standingBy(): boolean {
    return this.takes.standingBy;
  }

  /** The take so far, whole; null when no take is running. `quietMs`: how long nothing has been heard (take-recorder.ts `finish`). */
  finishTake(quietMs = 0): Promise<Take | null> {
    return this.takes.finish(quietMs);
  }

  /** What was heard until now is in no recording begun after this (someone else's use of the microphone ended here). */
  forgetHeard(): void {
    this.late?.forget();
  }

  /** Every finished take has its last sound: the page's audio, which carries it, may close. */
  get takesEnded(): Promise<unknown> {
    return this.takes.ended;
  }

  discardTake(): void {
    this.takes.discard();
  }

  /**
   * A second stream of this microphone with none of the browser's processing: the stop word is
   * listened for in it (stop-word-listener.ts). Only beside a mic the browser cancels the output
   * from, and asked for after this mic was handed to the conversation, so its first take never
   * waits for it. It closes with this mic. Null when this mic is not cancelled, was closed
   * meanwhile, or `wanted()` says no by the time the device would be asked.
   */
  async openUnprocessed(wanted: () => boolean): Promise<MediaStream | null> {
    if (this.closed || this.unprocessed || !this.echoCancelled) return this.unprocessed;
    const deviceId = this.stream.getAudioTracks()[0]?.getSettings?.().deviceId;
    const stream = await openCapture({ audio: unprocessedAudioConstraints(deviceId) }, () => !this.closed && wanted());
    if (!stream) return null;
    // What was asked for is a preference: a stream the browser still processes (a device that only gives
    // its own voice processing) is not one the answer can be subtracted from.
    const got = stream.getAudioTracks()[0]?.getSettings?.() ?? {};
    if (this.closed || got.echoCancellation === true || got.noiseSuppression === true || got.autoGainControl === true) {
      for (const track of stream.getTracks()) track.stop();
      return null;
    }
    this.unprocessed = stream;
    return stream;
  }

  /** The second stream goes off (nothing listens in it any more); the mic itself stays. */
  closeUnprocessed(): void {
    for (const b of this.beside.splice(0)) b.close();
    for (const t of this.unprocessed?.getTracks() ?? []) t.stop();
    this.unprocessed = null;
  }

  /** Something that listens beside this mic (the stop word's listener) ends with it; at once when the mic is closed already. */
  closesWith(beside: { close(): void }): void {
    if (this.closed) beside.close();
    else this.beside.push(beside);
  }

  close(): void {
    this.closed = true;
    this.closeUnprocessed();
    this.discardTake();
    for (const t of this.stream.getTracks()) t.stop();
    // Only once a take cut off in a word has its last sound: that comes through here (late-mic.ts), and goes silent with it.
    void this.takesEnded.then(() => this.source.disconnect());
    this.hold.release();
  }
}
