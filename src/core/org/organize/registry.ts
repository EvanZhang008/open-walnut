/**
 * The registry of Organize actions (types.ts says what one is). Add an action by writing
 * `<id>.action.ts` beside this file and listing its manifest here; nothing else lists them. The
 * order is the order "Run all four" runs them: the one that sends to agents comes last.
 */
import { compactAction } from './compact.action.js';
import { closeAction } from './close.action.js';
import { mergeAction } from './merge.action.js';
import { staleAction } from './stale.action.js';
import { ORGANIZE_ACTION_IDS, type OrganizeAction, type OrganizeActionId } from './types.js';

export const ORGANIZE_ACTIONS: readonly OrganizeAction[] = [
  compactAction,
  closeAction,
  mergeAction,
  staleAction,
];

export function organizeAction(id: string): OrganizeAction | undefined {
  return ORGANIZE_ACTIONS.find((a) => a.id === id);
}

export const isOrganizeActionId = (id: unknown): id is OrganizeActionId => typeof id === 'string' && (ORGANIZE_ACTION_IDS as readonly string[]).includes(id);

/** One action as a client reads it: no functions. */
export type ActionRow = Pick<OrganizeAction, 'id' | 'name' | 'line' | 'undo'> & { never: string[] };

/** The registry as a client reads it. */
export function actionList(): ActionRow[] {
  return ORGANIZE_ACTIONS.map(({ id, name, line, never, undo }) => ({ id, name, line, undo, never: [...never] }));
}
