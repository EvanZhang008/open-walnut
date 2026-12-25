/**
 * The web's reader of the finished kind of thread (core/org/thread-done-kind.ts): the page's
 * experiment flag, and that the page draws its Done group. Imported by every web file that groups or counts threads, so their
 * group and count read as the server's do. A view that must redraw on a change reads it
 * with useDoneKindCounts.
 */
import { setDoneKindRead } from '@open-walnut/thread-groups';
import { experimentalOn, useExperimental } from '@/hooks/useExperimental';

setDoneKindRead(() => ({ counts: experimentalOn('threads_close_settled'), group: true }));

/** The switch, read so the view redraws when it moves. */
export const useDoneKindCounts = (): boolean => useExperimental('threads_close_settled');
