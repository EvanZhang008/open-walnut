/**
 * The sentence the new project picker shows under its chips: what the chosen service is and who
 * can see what syncs there. A plugin name alone does not tell who reads the service, so the
 * audience is spelled out before a project is created. Pure, so tests read it without React.
 */

/** Who reads a service: only the user, or other people too (unknown counts as shared). */
export type Audience = 'self' | 'shared';

/** Who can read a service, in one clause, from its audience (unknown counts as shared). */
export function audienceLine(audience: Audience | undefined): string {
  return audience === 'self' ? 'Only you can see what syncs there.' : 'Other people can see what syncs there.';
}

/** The sentence under the chips: what the chosen option is (its own description), then who reads it, always from its `audience` field. */
export function sourceExplanation(id: string, plugin: { name: string; description?: string; audience?: Audience } | undefined): string {
  if (id === 'local' || !plugin) return 'Local: tasks stay in Walnut and are never sent to another service.';
  return `${plugin.description?.trim() || `Tasks sync to ${plugin.name}.`} ${audienceLine(plugin.audience)}`;
}
