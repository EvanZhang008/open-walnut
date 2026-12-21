import type { SessionUsage } from '@/api/session-usage';
import { keepEqual } from '@/utils/keep-equal';

export interface SessionUsageSnapshot {
  data: SessionUsage | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  /** The HTTP status of the last failed read (400: this engine has no budget). */
  errorStatus?: number;
  /** The server said this session has no budget (null); the next turn's end asks again. */
  noBudget?: boolean;
}
interface UsageClient {
  fetch: (sessionId: string, signal: AbortSignal) => Promise<SessionUsage | null>;
  patch: (sessionId: string, limitUsd: number | null, revision: number) => Promise<SessionUsage>;
}
interface Entry {
  snapshot: SessionUsageSnapshot;
  /** The snapshot as a panel with its dialog closed shows it: its budget stays the object it was
   *  while the host only prices it again (`checkedAt` alone moves; the dialog alone shows that). */
  shown: SessionUsageSnapshot;
  listeners: Set<() => void>;
  generation: number;
  controller?: AbortController;
  pending?: Promise<SessionUsage | null>;
}
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The same budget, whenever each was priced. */
function sameBudget(a: SessionUsage | null, b: SessionUsage | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const was = { ...a, checkedAt: null };
  return keepEqual(was, { ...b, checkedAt: null }) === was;
}

/** One read/write view for every panel of the same session in this browser. */
export class SessionUsageStore {
  private entries = new Map<string, Entry>();
  constructor(private client: UsageClient) {}
  private entry(sessionId: string): Entry {
    let entry = this.entries.get(sessionId);
    if (!entry) {
      const snapshot: SessionUsageSnapshot = { data: null, loading: false, saving: false, error: null };
      entry = { snapshot, shown: snapshot, listeners: new Set(), generation: 0 };
      this.entries.set(sessionId, entry);
    }
    return entry;
  }
  getSnapshot = (sessionId: string): SessionUsageSnapshot => this.entry(sessionId).snapshot;
  /**
   * What a panel with its dialog closed reads: the snapshot, its budget the same object for as
   * long as the host finds the same budget each time it prices the session. The host prices a
   * session with a limit every minute at rest and says when (`checkedAt`); read as it comes, each
   * such answer was a new budget to every open chat of the session, whose whole body drew for it.
   */
  getShownSnapshot = (sessionId: string): SessionUsageSnapshot => this.entry(sessionId).shown;
  subscribe = (sessionId: string, listener: () => void): (() => void) => {
    const entry = this.entry(sessionId);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  };
  private publish(entry: Entry, patch: Partial<SessionUsageSnapshot>): void {
    // A poll that reads what was there already tells nobody: every open chat of the session draws
    // again for each change (2026-11-23: a budget's 15 s poll drew its chat three times a poll).
    const next = keepEqual(entry.snapshot, { ...entry.snapshot, ...patch });
    if (next === entry.snapshot) return;
    entry.snapshot = next;
    entry.shown = keepEqual(entry.shown, sameBudget(entry.shown.data, next.data) ? { ...next, data: entry.shown.data } : next);
    for (const listener of entry.listeners) listener();
  }
  private accept(sessionId: string, entry: Entry, data: SessionUsage): SessionUsage {
    if (data.sessionId !== sessionId) throw new Error('The usage response belongs to another session. Retry to refresh this session.');
    // A response begun before another writer's save cannot put its limit back.
    if (entry.snapshot.data && data.budget.revision < entry.snapshot.data.budget.revision) return entry.snapshot.data;
    return data;
  }
  refresh = (sessionId: string): Promise<SessionUsage | null> => {
    const entry = this.entry(sessionId);
    if (entry.snapshot.saving) return Promise.resolve(entry.snapshot.data);
    if (entry.pending) return entry.pending;
    const generation = ++entry.generation;
    const controller = new AbortController();
    entry.controller = controller;
    this.publish(entry, { loading: true });
    const pending = this.client.fetch(sessionId, controller.signal).then((data) => {
      if (generation !== entry.generation) return null;
      if (data === null) {
        // A budget it already showed stays: a host that has not adopted the session
        // after a restart says it does not know it (src/web/routes/usage.ts).
        if (entry.snapshot.data) {
          this.publish(entry, { error: null, errorStatus: undefined });
          return entry.snapshot.data;
        }
        this.publish(entry, { data: null, error: null, errorStatus: undefined, noBudget: true });
        return null;
      }
      const accepted = this.accept(sessionId, entry, data);
      this.publish(entry, { data: accepted, error: null, errorStatus: undefined, noBudget: false });
      return accepted;
    }).catch((error: unknown) => {
      if (generation === entry.generation) this.publish(entry, { error: messageOf(error), errorStatus: (error as { status?: number })?.status });
      return null;
    }).finally(() => {
      if (generation !== entry.generation) return;
      entry.pending = undefined;
      entry.controller = undefined;
      this.publish(entry, { loading: false });
    });
    entry.pending = pending;
    return pending;
  };
  save = async (sessionId: string, limitUsd: number | null, revision: number): Promise<SessionUsage> => {
    const entry = this.entry(sessionId);
    if (entry.snapshot.saving) throw new Error('A budget change is already saving. Wait for it to finish.');
    ++entry.generation;
    entry.controller?.abort();
    entry.controller = undefined;
    entry.pending = undefined;
    // Say Saving in the same frame, without pretending the daemon has applied it.
    this.publish(entry, { saving: true, loading: false });
    try {
      const data = this.accept(sessionId, entry, await this.client.patch(sessionId, limitUsd, revision));
      this.publish(entry, { data, error: null });
      return data;
    } finally {
      this.publish(entry, { saving: false });
    }
  };
}
