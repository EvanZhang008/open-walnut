/**
 * Off the page's thread and off the audio thread: takes the answer out of the unprocessed mic
 * and cuts the clips of short sounds out of what is left (ClipCutter, stop-word.ts).
 * The audio comes straight from the audio thread (stop-word.worklet.ts) over the port the page
 * hands in; only the clips go to the page, each with how far the audio had fallen behind the
 * clock (audio-behind.ts), and a fall is told once when it happens. Every two seconds of sound it
 * tells its numbers with no clip (the delay in use, how much of the answer was left), so a
 * conversation in which nothing was cut still says in its closing line how the subtraction did.
 */

import { AudioBehind, FallTeller } from './audio-behind';
import { ClipCutter } from './stop-word';

interface Init { rate: number; port: MessagePort }
interface Chunk { mic: Float32Array; played: Float32Array }
/** An answer's first sound comes `answerIn` frames after the last chunk (stop-word.worklet.ts). */
interface AnswerDue { answerIn: number }
/** The numbers go to the page this often (seconds of sound) when no clip took them. */
const TELL_EVERY_S = 2;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Init>) => void) | null;
  postMessage(message: { clip?: Float32Array; fell?: true; lagMs: number | null; behindMs: number; answerLeft: number | null }, transfer: Transferable[]): void;
};

scope.onmessage = (event) => {
  const { rate, port } = event.data;
  const cutter = new ClipCutter(rate);
  const behind = new AudioBehind(rate);
  const falls = new FallTeller();
  let sinceTold = 0;
  port.onmessage = (message: MessageEvent<Chunk | AnswerDue>) => {
    if ('answerIn' in message.data) { cutter.answerBegins(message.data.answerIn / rate); return; }
    const now = performance.now();
    behind.push(message.data.mic.length, now);
    const clip = cutter.push(message.data.mic, message.data.played);
    const behindMs = behind.ms;
    const numbers = { lagMs: cutter.lagMs, behindMs, answerLeft: cutter.answerLeft };
    sinceTold += message.data.mic.length;
    if (clip) scope.postMessage({ clip, ...numbers }, [clip.buffer]);
    if (falls.tell(behindMs, now)) scope.postMessage({ fell: true, ...numbers }, []);
    if (clip || sinceTold >= rate * TELL_EVERY_S) {
      if (!clip) scope.postMessage(numbers, []);
      sinceTold = 0;
    }
  };
};
