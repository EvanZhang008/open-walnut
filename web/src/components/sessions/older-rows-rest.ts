/**
 * How far above the reader a chat draws the rows its window owes (SessionChatHistory, a step at a
 * time in growth-turns.ts): until REST_SCREENS heights of its box are drawn above what is on
 * screen. Then it rests, and goes on once the reader comes that near the top of what is drawn.
 *
 * It drew all ten turns at every open. In an agent's session that is 240 to 360 rows nobody had
 * scrolled to: most of an open's wait for its rows to stand still (a few seconds with four chats
 * on the page, which take turns), and every later layout of the page carried them.
 *
 * What tells is the "Load earlier turns" button, which stands right above the drawn rows while the
 * window owes any: an IntersectionObserver on it says when it comes within reach and when it is
 * pushed out of it, on a scroll, a resize or a fold alike, and lays nothing out to know. A chat
 * the page hides has no such box: it draws no more until it shows. It is the only thing that tells:
 * a second reading of the distance, from the top of the box, once said "enough" where the button said
 * "more" (the first message's card stands between them), and the chat was never done.
 */
import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';

/** Heights of the box drawn above the reader before the window rests. */
export const REST_SCREENS = 3;

/** How many now want every row the chats of the page owe. */
let allWanted = 0;
const told = new Set<() => void>();
const subscribe = (tell: () => void) => { told.add(tell); return () => { told.delete(tell); }; };
const change = (by: number) => { allWanted += by; for (const tell of [...told]) tell(); };
/** Something reads the words of the whole page (the find bar over no chat in particular): until the
 *  call it answers, the chats on it draw all of their window. */
export function wantAllOwedRows(): () => void {
  let on = true;
  change(1);
  return () => { if (on) { on = false; change(-1); } };
}

/**
 * Whether the window draws the rows it owes now: `true` they are within reach, `false` it rests,
 * `null` not known yet (the first frame after it owes some). `top`: the button above the drawn
 * rows; `standing`: it is on the page. With none there (a question's page) nothing tells: it draws.
 */
export function useOlderRowsWanted(
  sessionId: string, box: RefObject<HTMLElement | null>, top: RefObject<HTMLElement | null>, standing: boolean,
): boolean | null {
  const all = useSyncExternalStore(subscribe, () => standing && allWanted > 0);
  // Which chat it was said of comes with it: the first render of another one knows nothing yet.
  const [said, setSaid] = useSetOnChange<string | null>(null);
  useEffect(() => {
    if (!standing || !box.current || !top.current || typeof IntersectionObserver === 'undefined') return;
    const look = new IntersectionObserver((seen) => setSaid(`${seen.at(-1)!.isIntersecting ? 'near' : 'far'} ${sessionId}`), { root: box.current, rootMargin: `${REST_SCREENS * 100}% 0px 0px 0px` });
    look.observe(top.current);
    // Taken off (nothing owed, or another chat): what it said is not known of the next one.
    return () => { look.disconnect(); setSaid(null); };
  }, [sessionId, standing, box, top, setSaid]);
  if (all || !standing || typeof IntersectionObserver === 'undefined') return true;
  return said === `near ${sessionId}` ? true : said === `far ${sessionId}` ? false : null;
}
