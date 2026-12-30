/**
 * The reflection's clock: every few minutes it looks whether the note of these two hours is due for a node with the switch on
 * (duties/reflection.duty.ts, nightly.ts). The switch is read each time, so turning it on or off needs no restart.
 */
import { loopFailed, watchLoop } from '../../watch-guard/loops.js';
import { log } from '../../../logging/index.js';
import { orgDisplayTitle } from '../org-tree.js';

export const PASS_EVERY_MS = 5 * 60_000;
const FIRST_PASS_MS = 2 * 60_000;

let running = false;

/** The note of these two hours to each node with reflection on that has not had it. Returns how many were sent. */
export async function reflectionPass(nowMs = Date.now()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const [{ nodesWithDuty }, { isOrgEnabled }, { nightlyDeps, nightlyNote }] = await Promise.all([
      import('../duties/node-duties.js'), import('../org-enabled.js'), import('./nightly.js'),
    ]);
    // With the org off (Settings › Org) no duty runs.
    if (!(await isOrgEnabled())) return 0;
    let sent = 0;
    for (const node of await nodesWithDuty('reflection')) {
      try {
        const result = await nightlyNote(node, orgDisplayTitle(node), nowMs, nightlyDeps());
        if (result === 'sent') sent++;
        if (result === 'sent' || result === 'failed') log.task.info('reflection: the day to the node', { nodeId: node.id, result });
      } catch (err) {
        loopFailed('reflection', err);
        log.task.warn('reflection: the note failed for a node', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return sent;
  } finally {
    running = false;
  }
}

/** Start the clock; returns its stop. */
export function startReflectionRunner(): () => void {
  const beat = watchLoop('reflection', PASS_EVERY_MS);
  const tick = () => beat.tick(() => reflectionPass());
  const first = setTimeout(tick, FIRST_PASS_MS);
  const every = setInterval(tick, PASS_EVERY_MS);
  first.unref?.();
  every.unref?.();
  return () => { beat.stop(); clearTimeout(first); clearInterval(every); };
}
