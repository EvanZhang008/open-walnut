/**
 * A press outside the selection takes it away in the press's own frame, and a press that leaves
 * the focus in the place being typed in leaves that place its selection. Scenarios and what they
 * read: press-clears-selection-helpers.ts. The Mac app's engine: press-clears-selection.webkit.spec.ts.
 */
import { registerPressClearsSelectionScenarios } from './press-clears-selection-helpers'

registerPressClearsSelectionScenarios()
