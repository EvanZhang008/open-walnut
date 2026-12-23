/** What the Dictation menu shows, as the helper last said it (the `state` event of native/helper/main.swift). */

export interface DictationState {
  /** The dictation key as the page writes one: "Cmd+Ctrl+Alt+D". */
  chord: string
  doubleTapFn: boolean
  typeIntoApp: boolean
  copyToClipboard: boolean
  polish: boolean
}

/** What a Mac that never chose has (GlobalDictation.swift). */
const FIRST: DictationState = { chord: 'Cmd+Ctrl+Alt+D', doubleTapFn: false, typeIntoApp: true, copyToClipboard: true, polish: false }

/** The known fields of what was kept or sent, each with its first value when it is not there. */
export function dictationState(from: unknown): DictationState {
  const given = (from && typeof from === 'object' ? from : {}) as Record<string, unknown>
  const state = { ...FIRST }
  if (typeof given.chord === 'string') state.chord = given.chord
  for (const k of ['doubleTapFn', 'typeIntoApp', 'copyToClipboard', 'polish'] as const) if (typeof given[k] === 'boolean') state[k] = given[k]
  return state
}

const SAME = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|20)|Space|Up|Down|Left|Right|[`\-=[\]\\;',./])$/

/** The key as Electron writes one, for the menu; none for a key it cannot name (it would throw). */
export function menuAccelerator(chord: string): string | undefined {
  const parts = chord.split('+')
  const key = parts.pop() ?? ''
  if (!SAME.test(key) || !parts.every((p) => ['Cmd', 'Ctrl', 'Alt', 'Shift'].includes(p))) return undefined
  return [...parts, key].join('+')
}
