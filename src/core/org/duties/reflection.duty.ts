/**
 * Reflection over the sessions a node manages. It looks for poor decisions, signs that the user is
 * dissatisfied, decisions that differ from the user's own, and exchanges that took many rounds where
 * one would do, so that the same mistakes are not repeated.
 * The runner lives in src/core/org/reflection/.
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
