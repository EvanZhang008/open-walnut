/** What a start named beside its place, as its task keeps it (`Task.start_choices`, kept-start.ts). Types only: the web's type check reads this through types.ts. */
import type { SessionEffort, SessionEngine, SessionMode } from '../types.js';

export interface StartChoices {
  engine?: SessionEngine;
  model?: string;
  effort?: SessionEffort;
  mode?: SessionMode;
  create_cwd?: true;
  /** A person picked the folder (org-own-folder.ts). */
  cwd_chosen?: true;
  workspace?: { provider: string; inputs?: unknown };
  no_workspace?: true;
}
