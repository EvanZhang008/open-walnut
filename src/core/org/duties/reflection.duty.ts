/**
 * Reflection over the sessions a node manages (2026-11-19, the user: "create a reflection process
 * ... the reflection for the session it managed, look at this, it is stupid, it just make some
 * stupid decision"; then: "it should reflect on the stupid thing they did, I angry, I frustrated",
 * "his decision is different from mine ... or can be improved, like we talk for 10 round but could
 * just be one"). The runner lives in src/core/org/reflection/.
 */
import type { OrgDuty } from './types.js';

export const reflectionDuty: OrgDuty = {
  id: 'reflection',
  name: 'Reflect on the sessions it manages',
  description: 'Every two hours, when the user wrote to its team, it reads all he wrote since and decides itself what went wrong: '
    + 'it tells the task that is still wrong and writes the lesson into its team guidance.',
  roles: ['main', 'lead'],
  start: () => {
    let stop: (() => void) | undefined;
    let stopped = false;
    void import('../reflection/runner.js').then((m) => {
      if (!stopped) stop = m.startReflectionRunner();
    });
    return () => { stopped = true; stop?.(); };
  },
};
