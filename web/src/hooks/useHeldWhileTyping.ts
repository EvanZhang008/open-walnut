/**
 * A value the page shows, held as it is while the person types (utils/typing-now.ts).
 *
 * Why holding beats drawing it as a transition alone: React drops a transition's draw when a key
 * is typed and starts it again after the key. Held, the restart finds the same value as before
 * and draws none of its readers; the value follows once the typing ends, as a transition a key
 * takes back the same way (the release and the next key are two writes of one state, and React
 * applies them in the order they were made).
 */
import { startTransition, useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { onTyping, typingNow, type TypingNews } from '@/utils/typing-now';

/** Every mounted reader's setter: one write for all of them, so a burst's news is one draw. */
const readers = new Set<(typing: boolean) => void>();
let unwatch: (() => void) | null = null;
/**
 * What the readers were last told. A key of a burst they already know of writes nothing: a write
 * of the value a component holds still draws it when another write of its own is waiting (the
 * list's server write, in its transition), which was the provider's body once for every key
 * (review r1 N7). A release a key takes back was told `false`, so that key does write.
 */
let told = false;

function follow(news: TypingNews): void {
  const typing = news === 'typing';
  if (typing && told) return;
  told = typing;
  const all = () => { for (const set of readers) set(typing); };
  if (news === 'typing') all();
  else if (news === 'paused') startTransition(all);
  else flushSync(all);
}

/**
 * Whether the person is typing, as a component draws it:
 *  - true with the key that starts it, at that key's own priority;
 *  - false as a transition once it ends, so what was held is drawn in slices a key can still get
 *    between, and a key typed meanwhile takes it back;
 *  - false at once, in one draw nothing can take back, when a burst reaches its bound; the next key
 *    holds again from what that draw showed.
 */
export function useTyping(): boolean {
  const [typing, setTyping] = useState(typingNow);
  useEffect(() => {
    readers.add(setTyping);
    unwatch ??= onTyping(follow);
    // What happened between the first draw and this effect, either way: a key that began a burst,
    // or the burst the draw began in ending. A reader told only of the first kept `true` until
    // some later burst ended, and everything it held with it (review r1 B1).
    setTyping(typingNow());
    return () => {
      readers.delete(setTyping);
      if (readers.size === 0) { unwatch?.(); unwatch = null; told = false; }
    };
  }, []);
  return typing;
}

/**
 * `live` as the page shows it: `live` itself, but while the person types the value shown when
 * they started. Two things pass through the hold at once:
 *  - `pass` changing: what the page itself did (its own write of a list) shows with the write,
 *    typing or not, and the hold goes on from there;
 *  - `ready` false: a value still on its first load is never held.
 * The value held is a memo kept by everything but `live`: taken again in the draw that begins the
 * typing and in one that `pass` or `ready` moved in, the same one in every draw between. No state
 * is set while drawing (a list change without typing drew the provider twice, review r1 N8) and
 * nothing is kept in a ref: a draw React drops leaves nothing behind
 * (tests/web/committed-ref-guard.test.ts). Should React ever let the memo go, the live value
 * shows once: early, never wrong.
 */
export function useHeldWhileTyping<T>(live: T, pass: unknown, ready: boolean): T {
  const typing = useTyping();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `live` is left out on purpose: see above
  const held = useMemo(() => live, [typing, pass, ready]);
  return typing && ready ? held : live;
}
