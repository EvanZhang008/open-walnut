/**
 * The server's copy of experiment threads_list_hidden (core/sessions/thread-list-stop.ts): read at boot
 * and again on each config change (followThreadListHidden, started by server.ts), so a caller that
 * parses a transcript reads it synchronously and passes it on as a parse argument
 * (ParseSessionMessagesOptions.threadListHidden). The parser itself never reads it: a session daemon
 * serving several servers gets the asking server's value with each request.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_list_hidden');

/** The switch as last read (false until the first read lands). Sync. */
export const threadListHiddenNow = (): boolean => flag.now();

/** The switch, read from the config now. */
export const threadListHiddenOn = (): Promise<boolean> => flag.on();

/**
 * Read the switch now and again on each config change (`follow` subscribes `fn`); `changed` runs
 * after a read that flipped it. Never throws.
 */
export async function followThreadListHidden(follow: (fn: () => void) => void, changed?: (on: boolean) => void): Promise<void> {
  const read = () => {
    const before = flag.now();
    void flag.on().then((on) => { if (on !== before) changed?.(on); }).catch(() => {});
  };
  await flag.on().catch(() => false);
  follow(read);
}

/** Test seam: set the switch as if read. */
export function _setThreadListHiddenForTest(on: boolean): void { flag.set(on); }
