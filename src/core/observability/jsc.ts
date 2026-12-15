/**
 * Bun's engine module (bun:jsc), loaded once on first use: the memory ledger reads its heap and
 * allocator counters, the collection nudge (gc-nudge.ts) its full collection. Null where there is
 * none (Node, which some tests run under).
 */

export interface JscModule {
  heapStats(): { heapSize: number; heapCapacity: number; extraMemorySize: number; objectCount: number; objectTypeCounts: Record<string, number> };
  memoryUsage(): { current: number; peak: number; currentCommit: number; peakCommit: number };
  /** A synchronous full collection; answers the bytes it left reachable. */
  fullGC?(): number;
}

let jsc: JscModule | null | undefined;

export async function loadJsc(): Promise<JscModule | null> {
  if (jsc !== undefined) return jsc;
  try {
    jsc = (await import('bun:jsc' as string)) as unknown as JscModule;
  } catch {
    jsc = null;
  }
  return jsc;
}

/** The module once a load finished: undefined before then, null where there is none. */
export function loadedJsc(): JscModule | null | undefined {
  return jsc;
}
