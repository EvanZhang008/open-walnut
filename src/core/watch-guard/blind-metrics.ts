/**
 * The user's own health metrics that give no number now, as the running health monitor sees them
 * (health-monitor/index.ts sets it). A leaf, so the watch pass never pulls the monitor in.
 */
import type { BlindMetric } from './sources.js';

/** A metric is blind after an hour, and its history starts with the monitor: a little more than that before one is judged. */
const JUDGED_AFTER_MS = 70 * 60_000;

let read: (() => BlindMetric[]) | null = null;
let sinceMs = 0;

export function setBlindMetrics(fn: (() => BlindMetric[]) | null): void { read = fn; sinceMs = Date.now(); }
/** Null while the monitor is too young to say. */
export const blindMetricsNow = (): BlindMetric[] | null => (read && Date.now() - sinceMs >= JUDGED_AFTER_MS ? read() : null);
