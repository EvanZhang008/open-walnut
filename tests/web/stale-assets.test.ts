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
import { parseHTML } from 'linkedom';
import { holdsAt } from '../../web/src/utils/self-move-page';
import {
  recordStaleReload, initStaleAssetRecovery, stopLoading, type StaleAssetDeps,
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
        session: refusing('the write throws'), now: () => now, reload: () => { reloads++; }, hidden: () => true, holds: () => null, answers: () => Promise.resolve(true),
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
    it('reading the storage itself throws: the recovery is wired all the same, counts nothing and reloads for nothing', async () => {
      const g = globalThis as { window?: unknown };
      const saved = g.window;
      g.window = { get sessionStorage(): Storage { throw new DOMException('The operation is insecure.', 'SecurityError'); } };
      try {
        expect(recordStaleReload({ now: () => now })).toBe('uncounted');
        const target = new FakeTarget();
        let reloads = 0;
        let stop: () => void = () => {};
        expect(() => {
          stop = initStaleAssetRecovery({ now: () => now, reload: () => { reloads++; }, hidden: () => true, holds: () => null, answers: () => Promise.resolve(true), target, retry: () => () => {}, refresh: () => Promise.resolve() });
        }).not.toThrow();
        target.emit('walnut:file-gone', undefined);
        await new Promise((r) => setTimeout(r, 0));
        expect(reloads).toBe(0);
        stop();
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

  /** Hidden, with nothing on it and a server that answers, unless said otherwise. */
  function harness(opts: { unsaved?: boolean; hidden?: boolean; holds?: string; down?: boolean; refresh?: () => Promise<void> } = {}) {
    const target = new FakeTarget();
    const session = new FakeStorage();
    let unsaved = opts.unsaved ?? false;
    let hidden = opts.hidden ?? true;
    let holds: string | null = opts.holds ?? null;
    let up = !opts.down;
    let clock = 1_000_000;
    const answer = () => { const now = { catch: () => now, then: (f: (up: boolean) => void) => { f(up); return now; } }; return now as unknown as Promise<boolean>; };
    let reloads = 0;
    let retryCheck: (() => void) | null = null;
    let retryCancelled = 0;
    const deps: Partial<StaleAssetDeps> = {
      session: session as unknown as Storage,
      now: () => clock,
      reload: () => { reloads++; },
      hidden: () => hidden,
      holds: () => (unsaved ? 'words not sent or not saved' : holds),
      answers: answer,
      target,
      retry: (check) => { retryCheck = check; return () => { retryCancelled++; retryCheck = null; }; },
      refresh: opts.refresh ?? doneAtOnce,
    };
    const teardown = initStaleAssetRecovery(deps);
    return {
      target, teardown,
      fire: (msg = 'Failed to fetch dynamically imported module') => target.emit('vite:preloadError', new Error(msg)),
      lost: (detail: { during: string }) => { for (const l of target.listeners.get('walnut:file-gone') ?? []) l({ type: 'walnut:file-gone', detail } as unknown as Event); },
      reloads: () => reloads,
      setUnsaved: (v: boolean) => { unsaved = v; },
      show: (v: boolean) => { hidden = !v; },
      setHolds: (v: string | null) => { holds = v; },
      setUp: (v: boolean) => { up = v; },
      pass: (ms: number) => { clock += ms; },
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

  // 2026-12-28, a review: a file asked for while the server restarted failed, and this loaded the page
  // again: under its reader, or onto a server that was down.
  it('in view it never loads the page again, however often a file fails or it looks again', () => {
    const h = harness({ hidden: false });
    for (let i = 0; i < 5; i++) { h.fire(); h.target.emit('walnut:file-gone', undefined); h.runRetry(); }
    expect(h.reloads()).toBe(0);
    h.show(false);
    h.runRetry();
    expect(h.reloads()).toBe(1);
    h.teardown();
  });

  it('back in view while the failed files are asked for again: he reads on', async () => {
    let come: () => void = () => {};
    const h = harness({ refresh: () => new Promise<void>((r) => { come = r; }) });
    h.fire();
    h.show(true);
    come();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.reloads()).toBe(0);
    h.teardown();
  });

  // Ending a reload ends every other load with it: a chunk cut off so is on the server still.
  it('a chunk that fails right after the page ended a reload of its own is not lost: nothing is loaded again, then or later', () => {
    let stops = 0;
    const h = harness();
    try {
      stopLoading(() => { stops++; h.fire(); });
      h.fire();
      expect(stops).toBe(1);
      expect(h.reloads()).toBe(0);
      expect(h.hasRetry(), 'nothing waits for the next time it is hidden').toBe(false);
      // One that fails later has its own reason.
      stopLoading(() => {}, () => performance.now() - 10_000);
      h.fire();
      expect(h.reloads()).toBe(1);
    } finally { h.teardown(); }
  });

  it.each([['voice or a recording'], ['something is playing'], ['a page inside this one']])('hidden, with %s: it waits', (why) => {
    const h = harness({ holds: why });
    h.fire();
    h.runRetry();
    expect(h.reloads()).toBe(0);
    h.setHolds(null);
    h.runRetry();
    expect(h.reloads()).toBe(1);
    h.teardown();
  });

  it('hidden, and the server does not answer: it waits until it does', () => {
    const h = harness({ down: true });
    h.fire();
    h.runRetry();
    expect(h.reloads()).toBe(0);
    h.setUp(true);
    h.runRetry();
    expect(h.reloads()).toBe(1);
    h.teardown();
  });

  describe('a start that ended with a file missing, in view', () => {
    const start = { during: 'start' };
    const settle = () => new Promise((r) => setTimeout(r, 0));

    it('is loaded again at once, once, when nothing on it would be lost and the server answers', () => {
      const h = harness({ hidden: false });
      h.lost(start);
      expect(h.reloads()).toBe(1);
      h.teardown();
    });

    // What the older, weaker rule let go (2026-12-29, a review): a picture in a card's reply, a filled
    // field he left. The rule asked is the page's own, `holds`, whatever it names.
    it.each([['words not sent or not saved'], ['a page inside this one']])('with %s it waits, and then only hidden', (why) => {
      const h = harness({ hidden: false, holds: why });
      h.lost(start);
      expect(h.reloads()).toBe(0);
      h.pass(10_000);
      h.setHolds(null);
      h.runRetry();
      expect(h.reloads(), 'by now he works in it').toBe(0);
      h.show(false);
      h.runRetry();
      expect(h.reloads()).toBe(1);
      h.teardown();
    });

    it('with a picture pasted into a card\'s reply it stays, by the page\'s own rule', () => {
      const { document } = parseHTML(`<!DOCTYPE html><html><body><li data-thread-id="t1"><textarea></textarea>
        <div class="chat-image-previews picture-strip"><div class="chat-image-preview"><button class="chat-image-remove"></button></div></div></li></body></html>`);
      const h = harness({ hidden: false, holds: holdsAt(document as unknown as Document) ?? undefined });
      h.lost(start);
      expect(h.reloads()).toBe(0);
      h.teardown();
    });

    it('with a server that does not answer it stays: the page he has is up, the next one would not be', () => {
      const h = harness({ hidden: false, down: true });
      h.lost(start);
      expect(h.reloads()).toBe(0);
      expect(h.hasRetry()).toBe(true);
      h.teardown();
    });

    it('the lost files asked for again on a slow link: the answer comes late, and it stays under him', async () => {
      let come: () => void = () => {};
      const h = harness({ hidden: false, refresh: () => new Promise<void>((r) => { come = r; }) });
      h.lost(start);
      h.pass(5_001);
      come();
      await settle();
      expect(h.reloads()).toBe(0);
      h.teardown();
      const quick = harness({ hidden: false, refresh: () => new Promise<void>((r) => { come = r; }) });
      quick.lost(start);
      quick.pass(4_000);
      come();
      await settle();
      expect(quick.reloads()).toBe(1);
      quick.teardown();
    });

    it('a file lost later, in use, has no such moment', () => {
      const h = harness({ hidden: false });
      h.lost({ during: 'use' });
      h.runRetry();
      expect(h.reloads()).toBe(0);
      h.teardown();
    });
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
