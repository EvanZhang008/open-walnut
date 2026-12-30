/**
 * A skill that exists only while an experiment is on names it in its frontmatter:
 *
 *     metadata:
 *       openclaw:
 *         requires:
 *           experiment: <id in experimental.ts>
 *
 * One reading for both places that decide: this Walnut's own skill lists (skill-loader.ts isEligible)
 * and what goes to each host (skill-sync.ts). The host list must not use isEligible whole: its `bins`
 * and `platform` would be judged on this machine, not on the host the skill goes to.
 */
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from './experimental.js'

/** Whether a skill needing `experiment` is there now. An id no experiment has keeps it away. */
export async function skillExperimentOn(experiment: string | undefined): Promise<boolean> {
  if (!experiment) return true
  const id = EXPERIMENTAL_FEATURES.find((f) => f.id === experiment)?.id
  if (!id) return false
  const { experimentalConfig } = await import('./config-manager.js')
  return experimentalEnabled((await experimentalConfig()).experimental, id)
}

/** The experiment a SKILL.md names, read from its frontmatter's own line (no YAML parser loaded). */
export function skillExperimentOf(skillMd: string): string | undefined {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skillMd)?.[1] ?? ''
  return /^\s+experiment:\s*['"]?([a-z0-9_]+)['"]?\s*$/m.exec(front)?.[1]
}
