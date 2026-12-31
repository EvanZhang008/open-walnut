/**
 * A count that moves whenever a switch the server reads synchronously may have moved: an
 * experiment's cached value (experimental-cache.ts), a hand-kept switch's setter, and the end of
 * the status sync's reading of every switch on a config change that moved one (user-status-sync.ts
 * experimentSwitched). A view kept across reads (org/node-view.ts) is current only while this has
 * not moved. Imports nothing, so the fast CLI's bundle stays small.
 */
let epoch = 0;
export function switchEpoch(): number { return epoch; }
export function switchesMoved(): void { epoch++; }

let readAs: string | undefined;
/**
 * Every switch was read from these values (user-status-sync.ts experimentSwitched, on each config
 * change): the epoch moves only when they differ from the last reading's. Most config changes move no
 * switch (a pin, a host that joined or was seen), and each one used to drop every kept view: measured
 * 2026-12-30 while test machines joined, 8,835 of 8,960 views in ten minutes were made again for it.
 */
export function switchesReadFrom(values: string): void {
  if (values === readAs) return;
  readAs = values;
  epoch++;
}
