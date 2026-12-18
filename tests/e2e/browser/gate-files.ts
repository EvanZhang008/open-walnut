/**
 * Gate files that hold a mock CLI stream at a point a spec watches (the mock's ` gate:<file>`): the
 * stream waits there until the spec writes the file, so the spec sees that moment however slowly the
 * machine draws. One file per stream, in the fixture's root; `clear` removes them.
 */
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
/** The steps of a slow mock turn that a gate holds (tests/providers/mock-claude-turn-gates.mjs). */
const TURN_STEPS = ['speak', 'switch', 'done'] as const
export type TurnStep = typeof TURN_STEPS[number]

/**
 * The gates of one slow mock turn: `words` goes in the message beside `slow:gate` (and
 * `MOCK_SPEAK_AT:gate` or `MOCK_TAG_SWITCH:<n>:gate`), and `open(step)` lets that step go: the
 * first words (`speak`), the move to the other question (`switch`), the result (`done`). The spec
 * opens a step once it has checked everything that must come before it.
 */
export async function turnGates(gates: ReturnType<typeof gateFiles>, name: string): Promise<{ words: string; open: (step: TurnStep) => void }> {
  const prefix = await gates.make(name)
  return { words: `MOCK_GATES:${prefix}`, open: (step) => fs.writeFileSync(`${prefix}-${step}`, 'open') }
}

/** A gate and the step files and hold notes a turn's gates add to it. */
const removeGate = (gate: string) => {
  for (const end of ['', ...TURN_STEPS.flatMap((s) => [`-${s}`, `-${s}.held`])]) fs.rmSync(`${gate}${end}`, { force: true })
}

export function gateFiles(stamp: string, kind: string) {
  const made: string[] = []
  let root = ''
  return {
    async make(name: string): Promise<string> {
      root ||= (await discoverBrowserFixture(TEST_PORT)).fixtureRoot
      const gate = `${root}/${kind}-gate-${stamp}-${name}`
      removeGate(gate)
      made.push(gate)
      return gate
    },
    open: (gate: string) => fs.writeFileSync(gate, 'open'),
    clear: () => { for (const gate of made) removeGate(gate) },
    /** Let every held turn step go (after a test, so a turn a failed check left held ends now). */
    release: () => { for (const gate of made) for (const step of TURN_STEPS) fs.writeFileSync(`${gate}-${step}`, 'open') },
  }
}
