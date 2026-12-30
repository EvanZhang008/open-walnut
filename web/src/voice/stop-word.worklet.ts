/**
 * On the audio thread: hands the unprocessed mic (input 0) and what the page plays (input 1),
 * sample for sample in step, to the worker that subtracts one from the other
 * (stop-word.worker.ts), and passes on the page's word that an answer begins, in step with them.
 * It does nothing else here: the audio thread has no time for arithmetic.
 *
 * Loaded with `audioWorklet.addModule` (stop-word-listener.ts), so it imports nothing.
 */

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
/** The context's clock at the start of the block being rendered, and its rate (the audio worklet's globals). */
declare const currentTime: number;
declare const sampleRate: number;

/** Frames handed over at a time: about 43 ms at 48 kHz. */
const CHUNK = 2048;

class StopWordTap extends AudioWorkletProcessor {
  private mic = new Float32Array(CHUNK);
  private played = new Float32Array(CHUNK);
  private fill = 0;
  private out: MessagePort | null = null;
  private done = false;

  constructor() {
    super();
    // The worker's end of the line arrives once, from the page; `stop` ends this processor (a
    // processor that goes on answering true stays on the audio thread until the context closes).
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { port?: MessagePort; stop?: boolean; answerAt?: number } | null;
      if (data?.port) this.out = data.port;
      // An answer's first sound plays at `answerAt` on the context's clock. The worker is told on the same line as the
      // samples, so many frames after the last chunk handed over: it then knows which sample begins the answer.
      if (typeof data?.answerAt === 'number') this.out?.postMessage({ answerIn: this.fill + Math.max(0, Math.round((data.answerAt - currentTime) * sampleRate)) });
      if (data?.stop) {
        this.done = true;
        this.out?.close();
        this.out = null;
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.done) return false;
    // An input with nothing connected, or with nothing sounding, has no channel: that is silence.
    const mic = inputs[0]?.[0];
    const played = inputs[1]?.[0];
    const frames = mic?.length ?? played?.length ?? 128;
    for (let i = 0; i < frames; i++) {
      this.mic[this.fill] = mic ? mic[i]! : 0;
      this.played[this.fill] = played ? played[i]! : 0;
      if (++this.fill === CHUNK) {
        this.fill = 0;
        const out = { mic: this.mic, played: this.played };
        this.out?.postMessage(out, [out.mic.buffer, out.played.buffer]);
        this.mic = new Float32Array(CHUNK);
        this.played = new Float32Array(CHUNK);
      }
    }
    return true;
  }
}

registerProcessor('stop-word-tap', StopWordTap);

// A module of its own: its names are not the page's.
export {};
