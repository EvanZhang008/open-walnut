/**
 * Stale-build recovery: the tab reloads when a chunk from a replaced build
 * fails, but never on top of text the user hasn't sent, and never in a loop.
 *
 * The bug this pins: a deploy wipes the hashed assets a live tab was built
 * against, so its next code-split import dies — and every such import has a
 * best-effort catch, so the user just sees a feature stop working (a .go file
 * rendering with no syntax colors) with nothing in any log.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  recordStaleReload, initStaleAssetRecovery, initStaleBuildUpgrade, type StaleAssetDeps,
} from '../../web/src/utils/stale-assets';

class FakeStorage {
  private store = new Map<string, string>();
  get length() { return this.store.size; }
  key(i: number) { return [...this.store.keys()][i] ?? null; }
  getItem(k: string) { return this.store.get(k) ?? null; }
  setItem(k: string, v: string) { this.store.set(k, v); }
  removeItem(k: string) { this.store.delete(k); }
  clear() { this.store.clear(); }
}

/** Minimal EventTarget stand-in — the node test tier has no DOM. */
class FakeTarget {
  listeners = new Map<string, Set<(e: Event) => void>>();
  addEventListener(type: string, l: (e: Event) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: (e: Event) => void) {
    this.listeners.get(type)?.delete(l);
  }
  emit(type: string, payload?: unknown) {
    const e = { type, payload, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const l of this.listeners.get(type) ?? []) l(e as unknown as Event);
    return e;
  }
  count(type: string) { return this.listeners.get(type)?.size ?? 0; }
}

describe('stale-assets: reload rate limit', () => {
  let session: FakeStorage;
  let now: number;

  beforeEach(() => { session = new FakeStorage(); now = 1_000_000; });
  const deps = () => ({ session: session as unknown as Storage, now: () => now });

  it('allows three reloads, then gives up inside the window', () => {
    expect(recordStaleReload(deps())).toBe('reload');
    expect(recordStaleReload(deps())).toBe('reload');
    expect(recordStaleReload(deps())).toBe('reload');
    expect(recordStaleReload(deps())).toBe('give-up');
  });

  it('forgets old attempts, so the next deploy still heals', () => {
    for (let i = 0; i < 3; i++) recordStaleReload(deps());
    expect(recordStaleReload(deps())).toBe('give-up');
    now += 6 * 60_000;
    expect(recordStaleReload(deps())).toBe('reload');
  });

  it('survives a corrupt log', () => {
    session.setItem('open-walnut-stale-asset-reloads', '{not json');
    expect(recordStaleReload(deps())).toBe('reload');
  });

  // A reload that cannot be counted went on without end: every new document found no count and
  // reloaded again (the browser matrix, tests/e2e/browser/boot-fault-matrix.spec.ts, counts the documents).
  describe('a tab whose storage does not keep the count', () => {
    const refusing = (how: 'the write throws' | 'the write is dropped' | 'the read throws'): Storage => {
      const held = new FakeStorage();
      return {
        getItem: (k: string) => { if (how === 'the read throws') throw new DOMException('denied', 'SecurityError'); return held.getItem(k); },
        setItem: (k: string, v: string) => {
          if (how === 'the write throws') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          if (how === 'the write is dropped') return;
          held.setItem(k, v);
        },
      } as unknown as Storage;
    };
    for (const how of ['the write throws', 'the write is dropped', 'the read throws'] as const) {
      it(`${how}: no reload, the first time and every time after`, () => {
        const session = refusing(how);
        for (let i = 0; i < 5; i++) expect(recordStaleReload({ session, now: () => now + i })).toBe('uncounted');
      });
    }

    it('the recovery does not reload on it, however often a file is reported gone', async () => {
      const target = new FakeTarget();
      let reloads = 0;
      const stop = initStaleAssetRecovery({
        session: refusing('the write throws'), now: () => now, reload: () => { reloads++; }, hasUnsaved: () => false,
        target, retry: () => () => {}, refresh: () => Promise.resolve(),
      });
      for (let i = 0; i < 4; i++) {
        target.emit('walnut:file-gone', undefined);
        await new Promise((r) => setTimeout(r, 0));
      }
      expect(reloads).toBe(0);
      stop();
    });

    // Chrome with site data blocked: `window.sessionStorage` itself throws. The entry evaluates
    // this module's wiring, so a read left to throw there failed the whole start.
    it('reading the storage itself throws: both recoveries are wired all the same, count nothing and reload for nothing', async () => {
      const g = globalThis as { window?: unknown };
      const saved = g.window;
      g.window = { get sessionStorage(): Storage { throw new DOMException('The operation is insecure.', 'SecurityError'); } };
      try {
        expect(recordStaleReload({ now: () => now })).toBe('uncounted');
        const target = new FakeTarget();
        let reloads = 0;
        let stop: () => void = () => {};
        expect(() => {
          stop = initStaleAssetRecovery({ now: () => now, reload: () => { reloads++; }, hasUnsaved: () => false, target, retry: () => () => {}, refresh: () => Promise.resolve() });
        }).not.toThrow();
        target.emit('walnut:file-gone', undefined);
        await new Promise((r) => setTimeout(r, 0));
        expect(reloads).toBe(0);
        stop();
        // The upgrade of a hidden tab reads the same storage.
        let hiddenFor: (() => void) | null = null;
        let stopUpgrade: () => void = () => {};
        expect(() => {
          stopUpgrade = initStaleBuildUpgrade({
            running: () => 'OLD', served: () => Promise.resolve('NEW'), hidden: () => true,
            onReconnect: (cb) => { cb(); return () => {}; }, onVisibility: () => () => {},
            setTimeout: (fn) => { hiddenFor = fn; return 1; }, clearTimeout: () => {},
            hasUnsaved: () => false, reload: () => { reloads++; }, now: () => now, onPrompt: () => {}, reloadWhenHidden: true,
          });
        }).not.toThrow();
        stopUpgrade();
        expect(hiddenFor).not.toBeNull();
        expect(reloads).toBe(0);
      } finally {
        g.window = saved;
      }
    });
  });
});

describe('stale-assets: initStaleAssetRecovery', () => {
  /** A refresh that is over at once (no file to ask for), so the reload rules read in order. */
  const doneAtOnce = (): Promise<void> => {
    const now: { catch: () => typeof now; then: (f: () => void) => typeof now } = { catch: () => now, then: (f) => { f(); return now; } };
    return now as unknown as Promise<void>;
  };

  function harness(opts: { unsaved?: boolean; refresh?: () => Promise<void> } = {}) {
    const target = new FakeTarget();
    const session = new FakeStorage();
    let unsaved = opts.unsaved ?? false;
    let reloads = 0;
    let retryCheck: (() => void) | null = null;
    let retryCancelled = 0;
    const deps: Partial<StaleAssetDeps> = {
      session: session as unknown as Storage,
      now: () => 1_000_000,
      reload: () => { reloads++; },
      hasUnsaved: () => unsaved,
      target,
      retry: (check) => { retryCheck = check; return () => { retryCancelled++; retryCheck = null; }; },
      refresh: opts.refresh ?? doneAtOnce,
    };
    const teardown = initStaleAssetRecovery(deps);
    return {
      target, teardown,
      fire: (msg = 'Failed to fetch dynamically imported module') => target.emit('vite:preloadError', new Error(msg)),
      reloads: () => reloads,
      setUnsaved: (v: boolean) => { unsaved = v; },
      runRetry: () => retryCheck?.(),
      hasRetry: () => retryCheck != null,
      retryCancelled: () => retryCancelled,
    };
  }

  it('reloads on a stale chunk when nothing is unsaved', () => {
    const h = harness();
    h.fire();
    expect(h.reloads()).toBe(1);
    h.teardown();
  });

  it('does not cancel the event — the failed import must still reject', () => {
    // Cancelling makes Vite RESOLVE the import with undefined, which turns a
    // caller's clean error path into a TypeError.
    const h = harness();
    const e = h.fire();
    expect(e.defaultPrevented).toBe(false);
    h.teardown();
  });

  it('leaves a stylesheet the start\'s guard is asking for again alone, and reloads once it never comes', () => {
    // The guard (web/src/boot-guard-inline.ts) cancels Vite's event for a stylesheet it retries in
    // place, and says walnut:file-gone only when its retries ran out.
    const h = harness();
    const listeners = [...(h.target.listeners.get('vite:preloadError') ?? [])];
    const cancelled = { type: 'vite:preloadError', payload: new Error('Unable to preload CSS for /assets/x-abcdefgh.css'), defaultPrevented: true, preventDefault() {} };
    for (const l of listeners) l(cancelled as unknown as Event);
    expect(h.reloads()).toBe(0);
    h.target.emit('walnut:file-gone', undefined);
    expect(h.reloads()).toBe(1);
    h.teardown();
    expect(h.target.count('walnut:file-gone')).toBe(0);
  });

  it('leaves a chunk lost during the start to the start\'s guard, which reloads after a wait', () => {
    // Reloading at once here too spent the guard's tries in a second (web/src/boot-guard-inline.ts).
    const g = globalThis as { window?: unknown };
    const had = 'window' in g;
    const before = g.window;
    g.window = { __walnutBoot: { isDone: () => false } };
    try {
      const h = harness();
      h.fire();
      expect(h.reloads()).toBe(0);
      h.teardown();
    } finally {
      if (had) g.window = before; else delete g.window;
    }
  });

  it('asks past the cache for the failed files first, then checks for unsaved text again before it reloads', async () => {
    // WebKit keeps a failed chunk failed across a reload unless it is asked for again first
    // (boot-guard-inline.ts refreshFailed). That takes a moment: a message typed meanwhile defers it.
    let finish: () => void = () => {};
    const h = harness({ refresh: () => new Promise<void>((r) => { finish = r; }) });
    h.fire();
    expect(h.reloads()).toBe(0);
    h.setUnsaved(true);
    finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.reloads()).toBe(0);
    expect(h.hasRetry()).toBe(true);
    h.teardown();
  });

  it('defers while a message is half-typed, then heals at the next safe moment', () => {
    const h = harness({ unsaved: true });
    h.fire();
    expect(h.reloads()).toBe(0);
    expect(h.hasRetry()).toBe(true);

    h.runRetry();                 // still typing
    expect(h.reloads()).toBe(0);

    h.setUnsaved(false);          // draft sent / cleared
    h.runRetry();
    expect(h.reloads()).toBe(1);
    expect(h.retryCancelled()).toBe(1);
    h.teardown();
  });

  it('a deferred reload keeps ONE retry, not one per failed chunk', () => {
    const h = harness({ unsaved: true });
    h.fire();
    h.fire();
    h.fire();
    expect(h.reloads()).toBe(0);
    expect(h.retryCancelled()).toBe(0);
    h.setUnsaved(false);
    h.runRetry();
    expect(h.reloads()).toBe(1);
    h.teardown();
  });

  it('stops after the rate limit instead of spinning', () => {
    const h = harness();
    for (let i = 0; i < 6; i++) h.fire();
    expect(h.reloads()).toBe(3);
    h.teardown();
  });

  it('teardown detaches the listener and cancels a pending retry', () => {
    const h = harness({ unsaved: true });
    h.fire();
    expect(h.hasRetry()).toBe(true);
    h.teardown();
    expect(h.retryCancelled()).toBe(1);
    expect(h.target.count('vite:preloadError')).toBe(0);
    h.fire();
    expect(h.reloads()).toBe(0);
  });
});
