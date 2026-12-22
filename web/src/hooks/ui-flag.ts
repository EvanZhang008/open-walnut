import { useSyncExternalStore } from 'react';
import type { Config } from '@open-walnut/core';
import { fetchConfig, updateConfigKeys } from '@/api/config';
import { wsClient } from '@/api/ws';

type UiFlagKey = { [K in keyof NonNullable<Config['ui']>]-?: NonNullable<NonNullable<Config['ui']>[K]> extends boolean ? K : never }[keyof NonNullable<Config['ui']>];

export interface UiFlag {
  /** The value, for a view; starts from the page's copy (or the last one read here, or the fallback). */
  use(): boolean;
  /** The same value outside a render, for a handler. */
  now(): boolean;
  /** Flip it: every mounted view first, then the one key in the `ui` block. */
  set(v: boolean): void;
}

/**
 * One switch of the `ui` block, kept app-wide: one cached value read by every row, one
 * config fetch (joined while it is out), one `config:changed` subscription, the last read in
 * localStorage so a value never flashes to its default while the config loads. Our own write
 * echoes back as `config:changed` about 2 s later; that window is ignored.
 *
 * A view reads the value as a store (useSyncExternalStore), and the store tells its views only
 * when the value moves. It was a state of each view, set from an effect: every view that mounted
 * once the config was read set its state to the value it had started from, and the first read of
 * the config told every mounted view the value it already showed. React renders nothing for such a
 * call but keeps it in the view's queue, and the view's next draw at another priority runs once
 * more for it alone (useSetOnChange.ts tells the rule). 2026-12-22, Home > Org in both engines: a
 * message row reads two switches, and 770 of the 881 hook queues that held such a call once the
 * page was at rest were theirs (385 rows). Tests: tests/web/ui-flag.test.ts.
 *
 * `fallback`: the value while nothing was ever read here. `whenUnset`: what an unset key means,
 * when that is a fact of the server rather than a constant (read once with the config).
 */
export function createUiFlag(opts: {
  key: UiFlagKey;
  storageKey: string;
  fallback: boolean;
  whenUnset?: () => Promise<boolean>;
}): UiFlag {
  const { key, storageKey, fallback } = opts;
  let cached: boolean | null = null;
  let inflight: Promise<void> | null = null;
  let wsBound = false;
  let lastSelfChange = 0;
  /** What the views show until the config is read: the last value read here, looked up once. */
  let start: boolean | null = null;
  const listeners = new Set<() => void>();
  const SELF_CHANGE_COOLDOWN = 3000;

  const lastRead = (): boolean => {
    try {
      const v = localStorage.getItem(storageKey);
      return v === '1' ? true : v === '0' ? false : fallback;
    } catch { return fallback; }
  };
  /** The value every view shows now. */
  const shown = (): boolean => cached ?? (start ??= lastRead());
  const publish = (v: boolean) => {
    const before = shown();
    cached = v;
    try { localStorage.setItem(storageKey, v ? '1' : '0'); } catch { /* private mode */ }
    // A read that finds what the views already show (the first one, most often; the config
    // changed in another key) tells none of them.
    if (v !== before) for (const tell of listeners) tell();
  };
  const load = (): Promise<void> => {
    if (inflight) return inflight;
    inflight = fetchConfig()
      .then(async (c) => {
        const v = c.ui?.[key];
        publish(typeof v === 'boolean' ? v : opts.whenUnset ? await opts.whenUnset() : fallback);
      })
      .catch(() => { /* keep whatever we have */ })
      .finally(() => { inflight = null; });
    return inflight;
  };
  const bindConfigChanges = () => {
    if (wsBound) return;
    wsBound = true;
    wsClient.onEvent('config:changed', (data: unknown) => {
      const { key: changed } = (data ?? {}) as { key?: string };
      if (changed && changed !== 'ui') return;
      if (Date.now() - lastSelfChange < SELF_CHANGE_COOLDOWN) return;
      void load();
    });
  };

  /** A view starts to listen, after its first draw: the config is asked for then, once for the page. */
  const subscribe = (tell: () => void): (() => void) => {
    listeners.add(tell);
    bindConfigChanges();
    if (cached === null) void load();
    return () => { listeners.delete(tell); };
  };

  function useFlag(): boolean {
    return useSyncExternalStore(subscribe, shown);
  }

  return {
    use: useFlag,
    now: () => cached ?? lastRead(),
    set(v: boolean) {
      publish(v);
      lastSelfChange = Date.now();
      // Only this key: a write that sends the section read earlier would put back a sibling
      // another window changed since (api/config.ts updateConfigKeys).
      updateConfigKeys('ui', { [key]: v } as Partial<NonNullable<Config['ui']>>).catch(() => {});
    },
  };
}
