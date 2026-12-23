/**
 * A leading session's first rules, restated after a compaction: its core instructions as its prompt words
 * them (Main and a VP), then what leading means (source-check.ts, every session that leads). The
 * `role-rules` hint carries them: the compaction's hooks give them first (sessions/open-items.ts), and
 * what no hook gave whole rides the next message (2026-12-23: only the main hook held them, so a hook
 * that came late left a lead with its summary alone).
 */
import type { Task } from '../types.js';

/** '' for a session that leads no one, or a finished task. Never throws. */
export async function roleRulesFor(task: Task): Promise<string> {
  if (task.phase === 'COMPLETE') return '';
  try {
    const { isPureLeader } = await import('./pure-leader.js');
    const org = task.org_role === 'main' || task.org_role === 'lead';
    if (!org && !isPureLeader(task)) return '';
    const core = org ? (await import('../sessions/session-context.js')).coreInstructionsBlock(task) : '';
    const { LEAD_AFTER_COMPACTION } = await import('./source-check.js');
    return [core ? `Restated after the compaction, first because they are your role's first rules.\n${core}` : '', LEAD_AFTER_COMPACTION].filter(Boolean).join('\n');
  } catch {
    return '';
  }
}
