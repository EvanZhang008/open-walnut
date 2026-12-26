/**
 * Sessions whose model was picked when no live CLI could take it: its spawn was still on its way.
 *
 * The model control (session-controls.ts applySessionModelChange) saves the pick on the record and
 * answers it as done. A CLI that was being spawned at that moment was started with the launch
 * model and nothing told it: the pill showed the pick, the session answered on the launch model,
 * and only the session's next start named the pick (2026-12-25: a model picked in a session's
 * first moments on the machine that runs it). So the session is also marked here, and the spawn
 * that lands reads the record's model then and tells its CLI
 * (providers/claude-code-session.ts adoptModelHeldForSpawn), as an effort picked in that moment
 * already was (holdEffortForSpawn there).
 *
 * Only a mark, never the model itself (as core/sessions/untold-mode.ts for a mode): the record is
 * where every pick is saved, the last one included, whoever made it. A model kept here was adopted
 * by a later spawn over a model picked since (2026-12-25, review 3: a pick whose running CLI did
 * not answer in time was kept; the next pick was taken by that CLI and left the kept one behind;
 * the CLI's next start, with the newer model, adopted the older one and wrote it to the record).
 *
 * A landing spawn always consumes the session's mark, and so does a pick a CLI answered for. A
 * start handed to another machine names the pick itself (providers/host-start-seed.ts) and drops
 * the mark: no spawn of it lands here.
 *
 * Imports nothing, so every side can read it.
 */
const held = new Set<string>()

/** A model was picked for `sessionId` and saved on its record, and no CLI of it answered for it. */
export function holdModelForSpawn(sessionId: string): void {
  if (held.size > 1000) held.clear()
  held.add(sessionId)
}

/** Was a model picked for `sessionId` that no CLI answered for? Asked by the spawn that just landed, which takes the mark. */
export function takeModelHeldForSpawn(sessionId: string): boolean {
  return held.delete(sessionId)
}

/** No spawn of `sessionId` owes its CLI the record's model: a CLI answered for the pick, or its start went to the machine that runs it. */
export function dropModelHeldForSpawn(sessionId: string): void {
  held.delete(sessionId)
}

/** Tests: no session is marked. */
export function _resetModelsHeldForSpawnForTesting(): void {
  held.clear()
}
