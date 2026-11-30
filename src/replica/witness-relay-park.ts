/**
 * Whether a host's service parks witness relay streams at the companion (replica/leader-switch-settings.ts; witness-relay.ts
 * startHostWitnessRelay): only with the capability `witness-door`, and then while the experiment `switchable_leader` is
 * on here, or, with it off, while this machine keeps a witness of this Walnut that holds a record some machine took
 * (docs/reference/leader-switch.md, "A witness while the experiment is off"): the same test as the witness's own
 * silence (permit/rules.ts holderOnlyAnswer). A witness only set up, never taken, gets no stream: the relay says
 * no_relay for it, as with the experiment off before. Off and with no record file, nothing of the switch is loaded.
 */
export interface WitnessParkInput {
  /** The experiment on here (or the leader told this service to serve its relay). */
  on: boolean
  /** The capability `witness-door` on this server. */
  capability(): Promise<boolean>
  walnutId: string
  /** Where this machine keeps its witness records (default: src/core/machine-id.ts witnessRoot). */
  root?: string
}

export async function shouldParkWitnessRelay(o: WitnessParkInput): Promise<boolean> {
  if (!(await o.capability())) return false
  if (o.on) return true
  const root = o.root ?? (await import('../core/machine-id.js')).witnessRoot()
  const { witnessRecordFilesHere } = await import('../lib/witness-record-files.js')
  const files = witnessRecordFilesHere(root, o.walnutId)
  if (!files.length) return false
  const [{ witnessHoldsRecord }, path] = await Promise.all([import('../core/leader/switch/local-witnesses.js'), import('node:path')])
  return files.some((w) => witnessHoldsRecord(path.join(root, o.walnutId, w)))
}
