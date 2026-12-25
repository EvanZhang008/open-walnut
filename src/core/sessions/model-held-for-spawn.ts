/**
 * Models picked for a session that no live CLI could take: its spawn was still on its way.
 *
 * The model control (session-controls.ts applySessionModelChange) saves the pick on the record and
 * answers it as done. A CLI that was being spawned at that moment was started with the launch
 * model and nothing told it: the pill showed the pick, the session answered on the launch model,
 * and only the session's next start named the pick (2026-12-25: a model picked in a session's
 * first moments on the machine that runs it). So the pick is also held here, and the spawn that
 * lands adopts it and tells its CLI (providers/claude-code-session.ts adoptModelHeldForSpawn), as
 * an effort picked in that moment already was (holdEffortForSpawn there).
 *
 * A landing spawn always consumes the session's entry. A start handed to another machine names the
 * pick itself (providers/host-start-seed.ts) and drops the entry: no spawn of it lands here, and an
 * entry left behind would be adopted by a much later spawn of the session on this server, over a
 * model picked since.
 *
 * Imports nothing, so every side can read it.
 */
const held = new Map<string, string>()

/** `cliModel`: the CLI's own value for the model (what `--model` takes). */
export function holdModelForSpawn(sessionId: string, cliModel: string): void {
  if (held.size > 1000) held.clear()
  held.set(sessionId, cliModel)
}

/** The model held for the spawn of `sessionId` that just landed, taken out. */
export function takeModelHeldForSpawn(sessionId: string): string | undefined {
  const model = held.get(sessionId)
  held.delete(sessionId)
  return model
}

/** No spawn of `sessionId` lands here: its start went to the machine that runs it. */
export function dropModelHeldForSpawn(sessionId: string): void {
  held.delete(sessionId)
}

/** Tests: no model is held. */
export function _resetModelsHeldForSpawnForTesting(): void {
  held.clear()
}
