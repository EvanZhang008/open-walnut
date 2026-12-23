/**
 * The user's own health metrics that give no number now, as the running health monitor sees them
 * (health-monitor/index.ts sets it). A leaf, so the watch pass never pulls the monitor in.
 */
import type { BlindMetric } from './sources.js';

let read: (() => BlindMetric[]) | null = null;

export function setBlindMetrics(fn: (() => BlindMetric[]) | null): void { read = fn; }
export const blindMetricsNow = (): BlindMetric[] => read?.() ?? [];
