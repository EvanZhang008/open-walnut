/**
 * Off the page's thread and off the audio thread: takes the answer out of the unprocessed mic
 * and cuts the clips of short sounds out of what is left (ClipCutter, stop-word.ts).
 * The audio comes straight from the audio thread (stop-word.worklet.ts) over the port the page
 * hands in; only the clips go to the page.
 */

import { ClipCutter } from './stop-word';

interface Init { rate: number; port: MessagePort }
interface Chunk { mic: Float32Array; played: Float32Array }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Init>) => void) | null;
  postMessage(message: { clip: Float32Array; lagMs: number | null }, transfer: Transferable[]): void;
};

scope.onmessage = (event) => {
  const { rate, port } = event.data;
  const cutter = new ClipCutter(rate);
  port.onmessage = (message: MessageEvent<Chunk>) => {
    const clip = cutter.push(message.data.mic, message.data.played);
    if (clip) scope.postMessage({ clip, lagMs: cutter.lagMs }, [clip.buffer]);
  };
};
