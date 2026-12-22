/** Why Claude Code's Auto mode does not run here, or stops on February 16, 2027 (the server's
 *  auto-mode-check.ts decides; this only says it). */
export interface AutoLimitView {
  reason: 'cli_too_old' | 'other_model';
  version?: string;
  /** False: Auto still works until that day. */
  active: boolean;
  /** The machine asked about, when it is another one. */
  host?: string;
}

export const AUTO_CHECK_VERSION = '2.1.345';

export function autoLimitWords(limit: AutoLimitView): string {
  const from = limit.active ? '' : 'From February 16, 2027, ';
  if (limit.reason === 'other_model') return `${from}Auto mode works on Claude models only.`;
  return `${from}Auto mode needs Claude Code ${AUTO_CHECK_VERSION} or later. ${limit.host ?? 'This machine'} has ${limit.version ?? 'an older one'}.`;
}

/** What it means for a default: Auto that Walnut picked gives way to asking, Auto a person set stays
 *  and Claude Code refuses. */
export function autoLimitOutcome(limit: AutoLimitView, autoIsSet: boolean): string {
  const until = limit.reason === 'cli_too_old' ? 'until it is updated' : 'on other models';
  if (autoIsSet) return `Claude Code ${limit.active ? 'refuses' : 'will refuse'} actions it cannot check ${until}.`;
  return `New sessions ${limit.active ? 'ask' : 'will ask'} first ${until}.`;
}
