/**
 * The microphone a moment ago: the same sound, `LATE_MS` later.
 *
 * A talk-over is a recording begun once the detector counts loud time (take-recorder.ts), and the voice has
 * been going for one or two samples by then: over 2 made-up voices, 23 Mandarin initials and 10 places
 * between two samples, the recording began 100 ms after the voice (60 at best, 580 for a soft beginning),
 * and in 385 of the 401 heard the whole first consonant was missing (2026-12-28). An engine then writes
 * another word: "fa gei wo" came out as "da gei wo". A recorder cannot be asked for what it did not record, so
 * such a recording is made of this copy, which is only now playing what the microphone heard then.
 *
 * How late: long enough to hold the beginning, short enough to hold little of the answer under it. A
 * speech engine wrote the right first word for 28 of 41 such takes with none of it, 34 with 200 ms and 36 with
 * 300, on a mic that hears the speaker (a loud one: 24, 28 and 30 of 38); no word of the answer came in front.
 */
export const LATE_MS = 300;

export class LateMic {
  private delay: DelayNode | null = null;
  private readonly out: MediaStreamAudioDestinationNode;
  /** How often the page's audio stopped, and this copy with it: a recording that spans one lacks what was said then. */
  breaks = 0;

  /** Null where the page's audio cannot make one: a talk-over is then recorded from the microphone itself. */
  static of(ctx: AudioContext, source: AudioNode): LateMic | null {
    try { return new LateMic(ctx, source); } catch { return null; }
  }

  private constructor(private readonly ctx: AudioContext, private readonly source: AudioNode) {
    this.out = ctx.createMediaStreamDestination();
    this.out.channelCount = 1;
    ctx.addEventListener('statechange', () => { if (ctx.state !== 'running') this.breaks++; });
    this.forget();
  }

  /** The late sound; null while the page's audio does not run, when it would be silence. */
  get stream(): MediaStream | null {
    return this.ctx.state === 'running' ? this.out.stream : null;
  }

  /** What was heard until now is taken out of it: a recording begun next begins at this moment. */
  forget(): void {
    const next = this.ctx.createDelay(1);
    next.delayTime.value = LATE_MS / 1000;
    this.source.connect(next).connect(this.out);
    if (this.delay) { this.source.disconnect(this.delay); this.delay.disconnect(); }
    this.delay = next;
  }
}
