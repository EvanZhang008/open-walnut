import { useSyncExternalStore } from 'react';
import type { Config } from '@open-walnut/core';
import { fetchConfig } from '@/api/config';
import { wsClient } from '@/api/ws';
import { keepEqual } from '@/utils/keep-equal';

/**
 * A part of the server's config, from ONE answer the page holds: asked for once, by the first view that shows a part of
 * it, and again only when the server says the config changed or the socket was away. A view that mounts later draws the
 * held answer at once and asks nothing.
 *
 * A hook that reads the config in its own mount effect asks again at each mount (shared-get.ts joins only asks less than
 * 3 s apart). 2026-12-24: the draft column's default engine, model and modes did, so each press of "+" later than 3 s
 * after the page's load sent GET /api/config, on a path that sends nothing by contract
 * (draft-quick-parse-off.spec.ts, red only on a busy machine: elsewhere it pressed within the 3 s).
 * Test: tests/web/config-part-held.test.ts.
 */
let held: Config | undefined;
/** The newest ask: an answer to an older one says nothing. */
let asked = 0;
let asking = false;
/** The last ask failed: `held` may be old, so the next view asks again. */
let missed = false;
let bound = false;
const views = new Set<() => void>();
/** The value each reader last got: an equal part of a newer config is the same value, so no view draws for it. */
const last = new Map<(c: Config) => unknown, unknown>();

function ask(): void {
  const mine = ++asked;
  asking = true;
  fetchConfig().then((c) => {
    if (mine !== asked) return;
    asking = missed = false;
    held = c;
    for (const tell of [...views]) tell();
  }, () => { if (mine === asked) { asking = false; missed = true; } });
}

/** The held answer may be old: asked again for the views on the page, dropped with none. */
function outdated(): void {
  if (views.size) ask();
  else { asked++; asking = false; held = undefined; }
}

function subscribe(tell: () => void): () => void {
  views.add(tell);
  if (!bound) {
    bound = true;
    for (const name of ['config:changed', '_ws:reconnected']) wsClient.onEvent(name, outdated);
  }
  if ((!held || missed) && !asking) ask();
  return () => { views.delete(tell); };
}

/** `pick(config)`, or `unread` until the page has the config. Both are the module's own constants: a new function each draw is a new reader. */
export function useConfigPart<T>(pick: (c: Config) => T, unread: T): T {
  const now = (): T => {
    if (!held) return unread;
    const next = keepEqual(last.get(pick) as T, pick(held));
    last.set(pick, next);
    return next;
  };
  return useSyncExternalStore(subscribe, now, now);
}

/** Tests start with nothing held. */
export function resetConfigPartForTest(): void {
  held = undefined; asked++; asking = missed = false; views.clear(); last.clear();
}
