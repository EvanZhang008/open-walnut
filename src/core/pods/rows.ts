/**
 * The host rows of pods (`hosts.<alias>.pod`): a task's pod and a backend's controller are hosts
 * to the link, the sessions and the files, and no machine a person picks or watches. The lists of
 * machines (pickableHosts, listStatusHosts and what the web draws) leave them out here, in one rule.
 */
export function isPodRow(def: { pod?: unknown } | null | undefined): boolean {
  return !!def && typeof def.pod === 'object' && def.pod !== null
}
