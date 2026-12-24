/**
 * LIVE, OPT-IN: a full, invented guidance said shorter by a real model, and what that dropped read by it too
 * (guidance-own-loss.ts): every rule the short lines no longer say stands beside the guidance and in the night's note.
 *
 *   WALNUT_LIVE_OWN_LOSS=http://127.0.0.1:<proxy port> WALNUT_LIVE_OWN_LOSS_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-own-loss.live.test.ts
 *
 * About eight calls. No request leaves for a model unless the first variable is set.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-own-loss-live'))

import type { Task } from '../../src/core/types.js'
import { compactGuidance } from '../../src/core/org/reflection/guidance-compact.js'
import { weighOwnLosses } from '../../src/core/org/reflection/guidance-own-loss.js'
import { writeWaitingFile } from '../../src/core/org/reflection/guidance-waiting.js'
import { nightlyNote } from '../../src/core/org/reflection/nightly.js'
import { guidanceFileOf, readGuidance, renderGuidance, waitingFileOf } from '../../src/core/org/reflection/records.js'
import { readReflectionState, updateReflectionState } from '../../src/core/org/reflection/state.js'
import type { StepCheck } from '../../src/core/org/reflection/step-gate.js'

const BASE = process.env.WALNUT_LIVE_OWN_LOSS
const MODEL = process.env.WALNUT_LIVE_OWN_LOSS_MODEL ?? ''
const NODE = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 's' } as Task
const LINES = [
  'Read a cause at its source before you report it; say what you could not check; when he asks why something is slow, list the measured time of each step and make them add up to the total; read his live data before you ask him for a screenshot; a new alarm is no fix.',
  'Ship a small change once you saw it work; run only the tests it touches; have an agent use it for real; test the voice page with a recorded echo played into a fake microphone; never say it is fixed before you clicked it; stop when it got slower.',
  'A card reads alone; the first sentence answers what he asked; the recommended option comes first and each button says what happens; explain a new term with an example; one matter has one card; name who said a quote.',
  'Close a card once he answered it; keep his place when the page updates; never mark a card read for him; answer each of several questions under its own words; check the live state before you name a status.',
  'Design first what he has not seen; build on the real page and change only what is to decide; put the page of today beside it; have it scored again after a change; never recommend what goes against a wish he stated.',
  'Send an alarm to the team that owns the system; look up first whether someone works on it; name for each kind who it goes to and why it is ours; say in the first sentence when it does not matter; give the root cause of the system, not of the one case.',
]
const callModel = async (system: string, user: string, _id?: string, o?: { maxTokens?: number }): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: MODEL, max_tokens: o?.maxTokens ?? 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  return ((await r.json() as { content?: Array<{ text?: string }> }).content ?? []).map((b) => b.text ?? '').join('')
}
const passes: StepCheck = async () => ({ steps: [], why: '', by: 'model' })

describe.runIf(!!BASE && !!MODEL)('a guidance the reflection says shorter, by a real model', () => {
  it('keeps each rule it dropped beside the file and names it that night', async () => {
    const now = new Date(2026, 11, 24, 12).getTime()
    await fs.mkdir(path.dirname(guidanceFileOf(NODE.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(NODE.id), renderGuidance(NODE.title, LINES.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
    await updateReflectionState(NODE.id, () => {}, now)
    const made = await compactGuidance(NODE, NODE.title, 2, { callModel, checkStep: passes }, now)
    const gone = await weighOwnLosses(NODE, NODE.title, { callModel, checkStep: passes }, now)
    await writeWaitingFile(NODE, NODE.title, { checkStep: passes }, now)
    let note = ''
    await nightlyNote(NODE, NODE.title, now + 8 * 3600_000, async (_t, text) => { note = text; return true })
    const after = (await readGuidance(NODE.id)).map((l) => l.text)
    console.log(`edits ${made}\nNOW:\n${after.join('\n')}\n\nDROPPED:\n${gone.join('\n')}\n\nREFUSED:\n${(await readReflectionState(NODE.id, now)).compacts?.refused?.join('\n')}\n\nNOTE:\n${note}`)
    expect(made).toBeGreaterThan(0)
    for (const g of gone) { expect(note).toContain(`- ${g}`); expect(await fs.readFile(waitingFileOf(NODE.id), 'utf-8')).toContain(g) }
  }, 900_000)
})
