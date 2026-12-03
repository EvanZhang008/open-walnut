/**
 * The web's reader of the switch of the experiment `threads_working_by_task` (core/org/thread-at-work.ts):
 * the page's experiment flag. Imported by every web file that groups threads, so their group reads
 * as the server's does. The hooks that hand the rule its lookup are in at-work-hooks.ts.
 */
import { setWorkingByTaskRead } from '@open-walnut/thread-groups';
import { experimentalOn } from '@/hooks/useExperimental';

setWorkingByTaskRead(() => experimentalOn('threads_working_by_task'));
