/**
 * The waiting cue: what voice mode sounds like while it waits for the session to say
 * something, so the person knows it is still working (the first words of a turn that
 * runs tools can take seconds).
 *
 * Mostly quiet, on purpose. A sound that comes often, starts sharply, sits high or
 * climbs reads as an alarm; the first cue did all four (two notes going up, every
 * 1.8 s, at full level in 0.03 s) and made the wait feel anxious (2026-12-22). So the cue is
 * low, rises slowly and dies away, and rests between two sounds grow longer.
 *
 * The mic is open meanwhile, and the cue must never read as someone talking: Chromium's echo
 * canceller lets a steady tone through after the first half second (voice-activity.ts
 * `CANCELLED_WAITING_OPTIONS`), and after a long rest its gain control had turned the mic up, so
 * a swell came back up to five times as loud as it was played. So the swell sounding gives way
 * (`hush`) as soon as the mic hears more than it could explain: its own echo ends with it before it counts as
 * speech, and a person goes on and is heard. A note that begins after the half second in which
 * the detector learns the speaker's leak is not in what it learned, so none does.
 * tests/web/voice/waiting-cue.test.ts holds every voicing to both.
 *
 * Two voicings: `ONE_NOTE`, one soft note a wait and silence after it, is the one everybody hears;
 * `SWELL` (the experiment `voice_wait_repeats`), two notes swelling together up to five times a wait,
 * is there for whoever wants to keep hearing that work goes on. Measured 2026-12-23 on a silent sound
 * card (Chromium), a voice 3 s into the answer after a 40 s wait was heard after more than a second, or
 * never, in 7 of 36 takes with the one note, 20 of 36 with the swells and 7 of 36 with no cue at all.
 *
 * Made with Web Audio (sine notes at a low gain), no audio file. It plays into the node
 * it is given, the speaker's output analyser, so whatever measures the voice's own output
 * hears the cue too. It stops at once: a note still sounding fades out in a few
 * milliseconds. It goes quiet by itself after its last swell, and makes no notes while
 * the audio context is not running.
 *
 * On a mic whose browser cancels the output it is under half as loud (`CANCELLED_CUE_PEAK`).
 * Its notes are pure tones, and a browser's echo canceller that has heard them too loud
 * lets less of a voice through over the answer that follows, for seconds (what it had
 * learned from speech does not hold on a tone). Measured 2026-12-21 with the first cue on a
 * silent sound card (Chromium, the speaker as loud in the mic as the voice): after 6 s of the
 * cue, a voice 3 s into the answer was heard after more than a second in 19 of 27 takes with
 * the notes at 0.045, in 10 of 45 at 0.02 and below, and in 4 of 27 with no cue at all.
 */
import { experimentalOn } from '@/hooks/useExperimental';

/** Peak loudness of a note (0..1): quiet, under the voice. */
export const CUE_PEAK = 0.045;
/** The same on a mic whose browser cancels the output (see the top of this file). */
export const CANCELLED_CUE_PEAK = 0.02;

interface CueNote {
  hz: number;
  /** When it starts within the swell, in seconds. */
  at: number;
  /** Its peak as a share of the cue's. */
  level: number;
  /** Seconds up to its peak, then the time constant of its fall. */
  attackS: number;
  fallS: number;
}
export interface CueVoicing {
  /** The first swell waits this long, so an answer that comes quickly gets none at all. */
  firstMs: number;
  /** From one swell's start to the next one's, in order; none after the last. */
  restsMs: readonly number[];
  notes: readonly CueNote[];
}

/** G4 over C4, a fifth apart, the higher one first, with a trace of C5 so small speakers carry the low note. */
export const SWELL: CueVoicing = {
  firstMs: 2_000,
  restsMs: [8_000, 11_000, 15_000, 20_000],
  notes: [
    { hz: 392, at: 0, level: 0.6, attackS: 0.35, fallS: 0.4 },
    { hz: 261.63, at: 0.06, level: 1, attackS: 0.4, fallS: 0.55 },
    { hz: 523.25, at: 0.06, level: 0.15, attackS: 0.4, fallS: 0.4 },
  ],
};
/** One E4 a wait, then nothing until the answer. */
export const ONE_NOTE: CueVoicing = {
  firstMs: 2_000,
  restsMs: [],
  notes: [{ hz: 329.63, at: 0, level: 1, attackS: 0.3, fallS: 0.5 }],
};
/** A swell that could not sound (the audio context was not running) is tried again after this. */
const RETRY_MS = 2_000;
/** A fall is over after this many time constants (under a hundredth of its peak). */
const FALL_ENDS = 5;

/** The voicing chosen now; asked at the start of each wait, so the switch needs no reload. */
const chosen = (): CueVoicing => (experimentalOn('voice_wait_repeats') ? SWELL : ONE_NOTE);

export class WaitingCue {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The notes sounding, each with the gain its whole swell goes through. */
  private notes: { osc: OscillatorNode; swell: GainNode }[] = [];
  /** This wait had its last swell: quiet until stop() ends the wait. */
  private spent = false;
  /** How loud the next swell's notes are at their peak. */
  private peak = CUE_PEAK;

  constructor(private readonly ctx: AudioContext, private readonly out: AudioNode) {}

  /** A swell is due or sounding. */
  get playing(): boolean {
    return this.timer !== null || this.notes.length > 0;
  }

  /** Swells from now on, each note `peak` loud; asked again in the same wait, only the loudness of the swells to come follows. */
  start(peak = CUE_PEAK): void {
    this.peak = peak;
    if (this.timer !== null || this.spent) return;
    const voicing = chosen();
    let sounded = 0;
    const tick = () => {
      if (!this.swell(voicing.notes)) { this.timer = setTimeout(tick, RETRY_MS); return; }
      const rest = voicing.restsMs[sounded++];
      if (rest === undefined) { this.timer = null; this.spent = true; return; }
      this.timer = setTimeout(tick, rest);
    };
    this.timer = setTimeout(tick, voicing.firstMs);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.spent = false;
    this.hush(0.01);
  }

  /** The swell sounding fades out now, `fadeS` its time constant; the next one, where the voicing has one, comes when it is due. */
  hush(fadeS = 0.03): void {
    const now = this.ctx.currentTime;
    // The swell's own gain fades: cancelling a note's slow rise halfway would drop it to zero at once, a click.
    for (const swell of new Set(this.notes.map((n) => n.swell))) swell.gain.setTargetAtTime(0, now, fadeS);
    for (const { osc } of this.notes) {
      try { osc.stop(now + 6 * fadeS); } catch { /* already stopped */ }
    }
    this.notes = [];
  }

  /** One swell from now; false when the audio context is not running and nothing sounded. */
  private swell(notes: readonly CueNote[]): boolean {
    // A suspended context would only pile the notes up to sound at once later.
    if (this.ctx.state !== 'running') {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
      return false;
    }
    const now = this.ctx.currentTime;
    const swell = this.ctx.createGain();
    swell.connect(this.out);
    for (const note of notes) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = note.hz;
      const start = now + note.at;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(this.peak * note.level, start + note.attackS);
      // An exponential-like fade to silence: soft, no click at the end.
      gain.gain.setTargetAtTime(0, start + note.attackS, note.fallS);
      osc.connect(gain);
      gain.connect(swell);
      osc.start(start);
      osc.stop(start + note.attackS + note.fallS * FALL_ENDS);
      const entry = { osc, swell };
      this.notes.push(entry);
      osc.onended = () => {
        this.notes = this.notes.filter((n) => n !== entry);
        try { gain.disconnect(); if (!this.notes.some((n) => n.swell === swell)) swell.disconnect(); } catch { /* gone */ }
      };
    }
    return true;
  }
}
