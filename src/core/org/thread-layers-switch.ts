/**
 * The switch of the experiment `threads_layers` (thread-layers.ts): read sync by the split and the
 * prompt builder, set on every config change (user-status-sync.ts). No store import here: the
 * prompt builder imports this.
 */
import { experimentCache } from '../experimental-cache.js';

export const threadsLayersFlag = experimentCache('threads_layers');
export const threadsLayersNow = threadsLayersFlag.now;
export const threadsLayersOn = threadsLayersFlag.on;
export const setThreadsLayers = threadsLayersFlag.set;
