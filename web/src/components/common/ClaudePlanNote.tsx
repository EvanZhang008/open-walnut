/**
 * The one sentence a person reads where they sign Claude Code in: what a Claude plan's 5-hour limit
 * does when an app runs Claude Code. It is other users' measurement, so it says whose it is and that
 * Anthropic has not confirmed it (docs/reference/claude-plan-limits.md; change both together).
 */
export const CLAUDE_PLAN_TESTS_URL = 'https://github.com/anthropics/claude-code/issues/97074';

/** `inline`: inside a setting's help text, in that text's own size. */
export function ClaudePlanNote({ inline }: { inline?: boolean }) {
  return (
    <span className={inline ? undefined : 'text-sm text-muted'} data-testid="claude-plan-note">
      With a Claude plan, the 5-hour limit may run out faster in apps that run Claude Code as Walnut does
      (<code>claude -p</code>) than in a terminal. Users who tested it measured about 1.5 to 3 times;
      Anthropic has not confirmed it.{' '}
      <a href={CLAUDE_PLAN_TESTS_URL} target="_blank" rel="noopener noreferrer">See the tests</a>
    </span>
  );
}
