/**
 * Listens for a short word said alone over an answer ("stop"), beside the conversation's mic
 * (the experiment `voice_stop_word`).
 *
 * The talk-over rule cannot hear it (the word is over before the rule's 300 ms of loud sound),
 * and the browser's echo cancelling takes most of it out of the conversation's mic. So this
 * takes a second, unprocessed stream of the same microphone (voice-mic.ts opens and closes it)
 * and what the page plays, subtracts one from the other in a worker (stop-word.worker.ts), and
 * hands each short sound that is left to the speech engine while the answer goes on. The answer
 * is cut only when the words written for it are exactly a stop phrase (stop-word.ts): a noise
 * costs one short transcription and stops nothing.
 *
 * The transcription is the user's own engine only (api/stt.ts ownEngineTranscribe: the route
 * refuses a hosted engine, which would bill for every noise, and keeps nothing). Where no such
 * engine answers, the word is off after three refusals and the person is told (`onReads`); the
 * engine is tried again now and then for as long as the microphone is open, and one answer from
 * it puts the word back on.
 *
 * This file is the wiring only (the audio graph, the worker, the route); the rules are in
 * stop-word.ts, stop-word-reader.ts and echo-subtract.ts, where tests run them without a browser.
 */

import { ownEngineTranscribe, SttDraftError } from '@/api/stt';
import { blobToBase64 } from '@/utils/blob-base64';
import { deadlineSignal } from '@/utils/deadline-signal';
import { log } from '@/utils/log';
import { SUBTRACT_RATE } from './echo-subtract';
import { answerNearText, clipToWav } from './stop-word';
import { READ_DEADLINE_MS, StopWordReader, type Held } from './stop-word-reader';
import workletUrl from './stop-word.worklet.ts?worker&url';

export interface StopWordListening {
  /** An answer of the conversation is under way: only then is a clip read. */
  armed: () => boolean;
  /** Which answer that is (any value that differs between two answers). */
  answer: () => unknown;
  /**
   * While that answer is held by a sound that stopped the voice: which hold that is (`id`, a value that differs
   * between two holds) and whether the take that holds it heard speech; null otherwise. Once it has, no more
   * clips of that hold are read after its first.
   */
  hold: () => Held | null;
  /** The answer's own words now: all that was said of it so far, and what comes next in the piece being read. */
  answerText: () => { said: string; coming: string };
  /** The person said a stop phrase over the answer. */
  onStop: () => void;
  /** The listener ended itself: its worker failed. */
  onOff: () => void;
  /**
   * `false`: the speech engine refuses the clips, so saying the word stops nothing now (the listener goes on and
   * tries the engine again after a pause); `true`: it read one, and the word is heard again.
   */
  onReads?: (reads: boolean) => void;
  /** A sound under the answer was not read (the engine refused it or was too slow), and that answer is still being read: the person is told they were not heard. */
  onUnread?: () => void;
  sessionId: () => string;
}

/** The worklet's module is added once per audio context (a load that failed is tried again). */
const added = new WeakMap<AudioContext, Promise<void>>();

function addTap(ctx: AudioContext): Promise<void> {
  let adding = added.get(ctx);
  if (!adding) {
    adding = ctx.audioWorklet.addModule(workletUrl);
    added.set(ctx, adding);
    adding.catch(() => { if (added.get(ctx) === adding) added.delete(ctx); });
  }
  return adding;
}

export class StopWordListener {
  private closed = false;

  private constructor(
    private readonly source: MediaStreamAudioSourceNode,
    private readonly played: AudioNode,
    private readonly tap: AudioWorkletNode,
    private readonly worker: Worker,
    private readonly reader: StopWordReader,
    private readonly sessionId: () => string,
    /** How often the worker told that the audio fell behind the clock while this listened, and the most it was behind when it told (ms). */
    private readonly fell: { times: number; mostMs: number },
    /**
     * How the subtraction did, as the worker told it: the shortest and longest delay it used between playing and
     * hearing (ms; null while none was found) and how much of the mic was left while the answer sounded (0..1).
     * Numbers only: real use is read by them (a delay that moves is a speaker and a microphone on two clocks).
     */
    private readonly did: { lagLeastMs: number | null; lagMostMs: number | null; answerLeft: number | null },
    /** The refusal that put the word off last, in the server's words (null: the engine never refused three in a row). */
    private readonly refused: { status: number | null; error: string | null },
  ) {}

  /**
   * `unprocessed`: the microphone with none of the browser's processing; `played`: the node
   * everything the page plays goes through. Null where the browser cannot do it (no audio
   * worklet or worker, an audio context slower than the 16 kHz the subtraction runs at). The
   * stream stays its owner's: closing this only stops the listening.
   */
  static async open(ctx: AudioContext, unprocessed: MediaStream, played: AudioNode, listening: StopWordListening): Promise<StopWordListener | null> {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined' || typeof Worker === 'undefined' || ctx.sampleRate < SUBTRACT_RATE) return null;
    await addTap(ctx);
    const worker = new Worker(new URL('./stop-word.worker.ts', import.meta.url), { type: 'module' });
    let tap: AudioWorkletNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    try {
      // Both inputs as one channel each; no output: it plays nothing.
      tap = new AudioWorkletNode(ctx, 'stop-word-tap', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
      const line = new MessageChannel();
      tap.port.postMessage({ port: line.port1 }, [line.port1]);
      worker.postMessage({ rate: ctx.sampleRate, port: line.port2 }, [line.port2]);
      source = ctx.createMediaStreamSource(unprocessed);
      source.connect(tap, 0, 0);
      played.connect(tap, 0, 1);
    } catch (err) {
      // Half built: nothing of it stays behind.
      worker.terminate();
      tap?.port.postMessage({ stop: true });
      source?.disconnect();
      throw err;
    }
    let lagMs: number | null = null;
    // How far the audio had fallen behind the clock when the last clip (or fall) came from the worker.
    let behindMs = 0;
    const fell = { times: 0, mostMs: 0 };
    const did: { lagLeastMs: number | null; lagMostMs: number | null; answerLeft: number | null } = { lagLeastMs: null, lagMostMs: null, answerLeft: null };
    const refused: { status: number | null; error: string | null } = { status: null, error: null };
    let listener: StopWordListener | null = null;
    const off = (why: string, detail: Record<string, unknown>) => {
      if (!listener || listener.closed) return;
      log.warn('voice', why, { sessionId: listening.sessionId(), ...detail });
      listener.close();
      listening.onOff();
    };
    const reader: StopWordReader = new StopWordReader({
      armed: listening.armed,
      answer: listening.answer,
      hold: listening.hold,
      answerNear: () => {
        const { said, coming } = listening.answerText();
        return answerNearText(said, coming);
      },
      read: async (clip, language) => {
        const signal = deadlineSignal(READ_DEADLINE_MS);
        try {
          // The clip goes with no words for the engine to expect. Given "stop, wait" as its context the
          // engine wrote "Stop." for sounds that held no word (2026-12-24, an idle machine whose audio kept
          // up: 9 of 99 takes with nobody saying it, against 1 without, and that one was the answer's own
          // "Stop.", which the reader leaves alone), so a lone word is read as it sounds.
          return await ownEngineTranscribe(await blobToBase64(clipToWav(clip), 'stop word audio'), 'wav', signal, language);
        } catch (err) {
          // Only the server's own answer is a refusal (no engine of the user's own). Out of time, or a
          // request that never arrived, is not: a model still loading or a network back a moment later answers the next clip.
          if (signal.aborted) throw Object.assign(new Error('the clip was not read in time'), { late: true });
          if (!(err instanceof SttDraftError)) throw Object.assign(new Error(`the speech engine was not reached: ${err instanceof Error ? err.message : String(err)}`), { late: true });
          throw err;
        }
      },
      onStop: (heard) => {
        log.info('voice', 'a stop word was heard over the answer', { sessionId: listening.sessionId(), ...heard, lagMs, behindMs });
        listening.onStop();
      },
      // The engine refused three clips in a row: the word stops nothing until the engine answers a try. Why it
      // refused (the status and the server's words) is in the warning, and stays for the closing line.
      onOff: (refusal) => {
        refused.status = refusal instanceof SttDraftError ? refusal.status : null;
        refused.error = refusal instanceof Error ? refusal.message : String(refusal);
        log.warn('voice', 'the stop word is off: the speech engine refused three clips in a row, and it is tried again after a pause', { sessionId: listening.sessionId(), refusedStatus: refused.status, refusedError: refused.error, ...reader.counts });
        listening.onReads?.(false);
      },
      onBack: () => {
        log.info('voice', 'the stop word is back on: the speech engine read a clip', { sessionId: listening.sessionId(), ...reader.counts });
        listening.onReads?.(true);
      },
      onUnread: () => {
        log.info('voice', 'a sound under the answer was not read', { sessionId: listening.sessionId(), lagMs, behindMs });
        listening.onUnread?.();
      },
    });
    listener = new StopWordListener(source, played, tap, worker, reader, listening.sessionId, fell, did, refused);
    worker.onmessage = (event: MessageEvent<{ clip?: Float32Array; fell?: true; lagMs: number | null; behindMs: number; answerLeft?: number | null }>) => {
      lagMs = event.data.lagMs;
      behindMs = event.data.behindMs;
      if (lagMs !== null) {
        did.lagLeastMs = Math.min(did.lagLeastMs ?? lagMs, lagMs);
        did.lagMostMs = Math.max(did.lagMostMs ?? lagMs, lagMs);
      }
      if (event.data.answerLeft != null) did.answerLeft = Math.round(event.data.answerLeft * 1000) / 1000;
      if (event.data.clip) { reader.onClip(event.data.clip); return; }
      // Its numbers alone (every two seconds of sound with no clip): kept above for the closing line. They are
      // also the reader's clock while the engine refuses the clips: it tries the engine again when a try is due.
      if (!event.data.fell) { reader.tick(); return; }
      // A fall (told once per fall). Only the number is kept, for the log real
      // use is read by: it says whether this machine's audio falls behind when it is busy (then the
      // answer is no longer taken out of the mic cleanly, and a lone stop word is heard less often).
      fell.times++;
      fell.mostMs = Math.max(fell.mostMs, behindMs);
      log.info('voice', 'the audio fell behind the clock', { sessionId: listening.sessionId(), behindMs, armed: listening.armed() });
    };
    worker.onerror = (event) => off('the stop word\'s worker failed', { error: event.message });
    return listener;
  }

  /**
   * An answer's first sound plays at `at` on the audio context's clock (not a later piece of the same answer): the
   * subtraction looks for the echo's delay anew on it (echo-subtract.ts answerBegins).
   */
  answerBegins(at: number): void {
    if (!this.closed) this.tap.port.postMessage({ answerAt: at });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    // How much it cost and did, for the log line real use is read by.
    if (this.reader.counts.clips || this.fell.times || this.did.lagLeastMs !== null) log.info('voice', 'stop word listening ended', { sessionId: this.sessionId(), ...this.reader.counts, off: this.reader.off, refusedStatus: this.refused.status, refusedError: this.refused.error, audioFell: this.fell.times, audioFellMostMs: this.fell.mostMs, ...this.did });
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.source.disconnect();
    try { this.played.disconnect(this.tap); } catch { /* already apart */ }
    // The processor ends itself on this; without it, it would run on the audio thread until the context closes.
    this.tap.port.postMessage({ stop: true });
  }
}
