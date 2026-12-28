/**
 * The props of a composer, the same object from one draw of its owner to the next while they say the same, so
 * the box draws again for its own text and for what it is really told, not for each draw of the card around it.
 *
 * 2026-12-28: one write of a node's own task (its phase) drew every card of its Threads list, and every reply
 * field in them twice; nothing a field shows had changed, but its owner hands it new handlers at each draw.
 *
 * A handler (`on...`) is compared by whether it is there: the box holds one function that calls the owner's
 * latest. A plain object (where files go) is compared by what it holds. Everything else, a function read while
 * drawing included, is the value itself.
 */
import { useLayoutEffect, useRef, useState } from 'react';

type Props = Record<string, unknown>;
const isHandler = (k: string, v: unknown): v is (...a: unknown[]) => unknown => typeof v === 'function' && /^on[A-Z]/.test(k);
const isPlain = (v: unknown): v is Props => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && !('$$typeof' in v);
const sameKeys = (a: Props, b: Props): boolean => { const n = Object.keys(a); return n.length === Object.keys(b).length && n.every((k) => k in b); };

/** Two values of one prop say the same. */
function sameProp(k: string, a: unknown, b: unknown): boolean {
  if (Object.is(a, b) || (isHandler(k, a) && isHandler(k, b))) return true;
  return isPlain(a) && isPlain(b) && sameKeys(a, b) && Object.keys(a).every((x) => Object.is(a[x], b[x]));
}
/** Two sets of props say the same. Pure. */
export const sameProps = (a: object, b: object): boolean => sameKeys(a as Props, b as Props) && Object.keys(a).every((k) => sameProp(k, (a as Props)[k], (b as Props)[k]));

/** The owner's latest props, and one function for each of its handlers. Made at module level: it keeps no render alive (useLeanCallback.ts). */
function handlersOf(first: Props) {
  const latest = { props: first };
  const made: Props = {};
  const handler = (k: string) => (made[k] ??= (...a: unknown[]) => (latest.props[k] as ((...x: unknown[]) => unknown) | undefined)?.(...a));
  return { latest, steady: (props: Props): Props => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, isHandler(k, v) ? handler(k) : v])) };
}

export function useSteadyProps<P extends object>(props: P): P {
  const [h] = useState(() => handlersOf(props as Props));
  const held = useRef<{ from: P; props: P } | null>(null);
  const now = held.current && sameProps(held.current.from, props) ? held.current : { from: props, props: h.steady(props as Props) as P };
  useLayoutEffect(() => { h.latest.props = props as Props; held.current = now; });
  return now.props;
}
