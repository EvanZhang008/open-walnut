/**
 * The app's handle on the start's guard (boot-guard-inline.ts), which index.html installs before
 * any of the app's files is asked for. A page without it (a unit test's document) gets a guard
 * that waits for nothing and counts the start as done, so code using it behaves as before.
 */
export interface BootGuard {
  /** The start could not load (a script chunk, a stylesheet after its retries): reload, or the screen with Try again. */
  failed(error: unknown): void;
  /** The start's stylesheet retries so far, and any begun while waiting; rejects when one never loaded. */
  settled(): Promise<void>;
  /**
   * Asks the server again, past the browser's cache, for every file of this page that failed to
   * load: WebKit keeps a failed module preload or stylesheet across a reload otherwise. Call before
   * a reload meant to get them again.
   */
  refreshFailed(): Promise<void>;
  /** The console is up: later failures belong to the stale-build recovery (stale-assets.ts). */
  done(): void;
  isDone(): boolean;
  /** Is this error a file of the app that did not load (as opposed to code that threw)? */
  isLoadError(error: unknown): boolean;
}

const none: BootGuard = {
  failed: (error) => { console.error('[boot] the app failed to load', { error: String((error as Error | null)?.stack ?? error) }); },
  settled: () => Promise.resolve(),
  refreshFailed: () => Promise.resolve(),
  done: () => {},
  isDone: () => true,
  isLoadError: () => false,
};

export function bootGuard(): BootGuard {
  return (typeof window !== 'undefined' ? (window as Window & { __walnutBoot?: BootGuard }).__walnutBoot : undefined) ?? none;
}
