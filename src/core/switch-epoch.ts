/**
 * A count that moves whenever a switch the server reads synchronously may have moved: an
 * experiment's cached value (experimental-cache.ts), a hand-kept switch's setter, and the end of
 * the status sync's reading of every switch on a config change (user-status-sync.ts
 * experimentSwitched). A view kept across reads (org/node-view.ts) is current only while this has
 * not moved. Imports nothing, so the fast CLI's bundle stays small.
 */
let epoch = 0;
export function switchEpoch(): number { return epoch; }
export function switchesMoved(): void { epoch++; }
