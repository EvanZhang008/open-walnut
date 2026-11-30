/**
 * The web's reader of the two switches of the finished kind of thread (core/org/thread-done-kind.ts):
 * the page's experiment flags. Imported by every web file that groups or counts threads, so their
 * group and count read as the server's do. A view that must redraw on a change reads the switches
 * with useDoneKindSwitches.
 */
import { setDoneKindRead } from '@open-walnut/thread-groups';
import { experimentalOn, useExperimental } from '@/hooks/useExperimental';

setDoneKindRead(() => ({ counts: experimentalOn('threads_close_settled'), group: experimentalOn('threads_done_group') }));

/** Both switches, read so the view redraws when either moves. */
export function useDoneKindSwitches(): { counts: boolean; group: boolean } {
  return { counts: useExperimental('threads_close_settled'), group: useExperimental('threads_done_group') };
}
