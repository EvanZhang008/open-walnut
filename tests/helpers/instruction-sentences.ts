/**
 * Every sentence Walnut's own code puts into the default instructions of any session, by the hash a mark
 * names it by (src/core/sessions/instruction-wording.ts): each role, under the switches as they ship, all
 * off and all on, and with any one or two flipped from those. A sentence only three together bring is not
 * among them; a change of it is then told as a change of meaning, the safe way.
 *
 * tests/core/sessions/instruction-changes-guard.test.ts compares it with the committed snapshot
 * (tests/fixtures/instruction-sentences.txt), and scripts/instruction-changes.ts writes that snapshot.
 * The caller points WALNUT_HOME at an empty dir first: the user's own text is no part of it.
 */
import { EXPERIMENTAL_FEATURES, type ExperimentalFeatureId } from '../../src/core/experimental.js'
import { setReplyTag, replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { setReplyIsCard, replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { setCardStream, cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { setBriefOff, briefOffNow } from '../../src/core/org/brief-off.js'
import { setOneMatter, oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { setAskThreadsSwitch } from '../../src/core/org/ask-threads.js'
import {
  askThreadsNow, setThreadsForEveryTask, setThreadsModes, setThreadsOn, threadsForEveryTask, threadsModesOn, threadsOnNow,
} from '../../src/core/org/keeps-threads.js'
import { setThreadsKept, threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { setSettle, settleNow } from '../../src/core/org/thread-settle.js'
import { setThreadsRequests, threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { setReplySaid, replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { setRequestResponse, requestResponseNow } from '../../src/core/org/request-response-switch.js'
import { setFollowUpJoins, setThreadsLayers, followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setNodeCloses, nodeClosesNow } from '../../src/core/org/thread-node-close.js'
import { setPureLeaderSwitch, pureLeaderNow } from '../../src/core/org/pure-leader-switch.js'
import { setCardFull, cardFullNow } from '../../src/core/org/card-full-switch.js'
import { DEMO_CONTEXT_LINE, composeInstructions, type InstructionTask } from '../../src/core/sessions/session-context.js'
import { approvalsLine, outwardLanguageLine, realUseLine, replyLanguageLine } from '../../src/core/sessions/reply-language-context.js'
import { userProfileLine } from '../../src/core/sessions/user-profile-context.js'
import { outwardSettingOf } from '../../src/lib/outward-language.js'
import { TEAM_CHARTER } from '../../src/core/team-charter.js'
import { parseInstructions, sentencesOf } from '../../src/core/sessions/instruction-diff.js'
import { formMarkHash, sentenceHash } from '../../src/core/sessions/instruction-wording.js'

/** Each experiment the prompt builder reads (src/core/sessions/prompt-inputs.ts), with its setter and reader. */
export const PROMPT_SWITCHES: ReadonlyArray<{ id: ExperimentalFeatureId; set: (on: boolean) => void; now: () => boolean }> = [
  { id: 'threads', set: setThreadsOn, now: threadsOnNow },
  { id: 'task_threads', set: setThreadsForEveryTask, now: threadsForEveryTask },
  { id: 'threads_modes', set: setThreadsModes, now: threadsModesOn },
  { id: 'ask_threads', set: setAskThreadsSwitch, now: askThreadsNow },
  { id: 'threads_kept_by_walnut', set: setThreadsKept, now: threadsKeptNow },
  { id: 'threads_reply_tag', set: setReplyTag, now: replyTagNow },
  { id: 'threads_reply_is_card', set: setReplyIsCard, now: replyIsCardNow },
  { id: 'threads_card_stream', set: setCardStream, now: cardStreamNow },
  { id: 'brief_off', set: setBriefOff, now: briefOffNow },
  { id: 'threads_one_matter', set: setOneMatter, now: oneMatterNow },
  { id: 'threads_close_settled', set: setSettle, now: settleNow },
  { id: 'threads_requests', set: setThreadsRequests, now: threadsRequestsNow },
  { id: 'threads_reply_said', set: setReplySaid, now: replySaidNow },
  { id: 'threads_request_response', set: setRequestResponse, now: requestResponseNow },
  { id: 'threads_layers', set: setThreadsLayers, now: threadsLayersNow },
  { id: 'threads_followup_joins', set: setFollowUpJoins, now: followUpJoinsNow },
  { id: 'threads_node_closes_finished', set: setNodeCloses, now: nodeClosesNow },
  { id: 'pure_leader', set: setPureLeaderSwitch, now: pureLeaderNow },
  { id: 'threads_card_full', set: setCardFull, now: cardFullNow },
]

/** The user's own text in a fixture: no sentence of Walnut's. */
const OWN_TEXT = 'Fixture words of the user.'
const at = '2026-01-02T03:04:00.000Z'
const lead: InstructionTask = { id: 'l', project: 'Orchard', org_role: 'lead' }
const main: InstructionTask = { id: 'm', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' }
/** One task of each role and of each setting on a task that changes what its session reads. */
export const INSTRUCTION_ROLES: ReadonlyArray<readonly [label: string, task: InstructionTask]> = [
  ['worker', { id: 'w', project: 'Orchard' }],
  ['worker, Threads on', { id: 'w', project: 'Orchard', threads_on: true }],
  ['worker, Threads only', { id: 'w', project: 'Orchard', threads_on: true, threads_only: true }],
  ['Pure leader', { id: 'p', project: 'Orchard', pure_leader: true }],
  ['Pure leader, Threads on', { id: 'p', project: 'Orchard', pure_leader: true, threads_on: true }],
  ['ask', { id: 'a', project: 'Ask Walnut', walnut_agent: true }],
  ['ask in a project', { id: 'a', project: 'Orchard', walnut_agent: true }],
  ['lead', lead],
  ['lead of several projects', { ...lead, org_leads: ['Lagoon'], org_name: 'Growth' }],
  ['lead with only a home project', { ...lead, org_vp_only: true, org_leads: ['Lagoon'] }],
  ['lead, Threads only', { ...lead, threads_on: true, threads_only: true }],
  ['lead, Threads off', { ...lead, threads_on: false }],
  ['main', main],
  ['main, Threads only', { ...main, threads_on: true, threads_only: true }],
  ['main, Threads off', { ...main, threads_on: false }],
]
/** Whose instructions a node has decides its block's head. */
const AUTHORS: InstructionTask[] = [lead, main].flatMap((t) => [
  { ...t, org_instructions: { text: OWN_TEXT, at, by: 'human' } },
  { ...t, org_instructions: { text: OWN_TEXT, at, by: 'task:x', by_name: 'the CEO' } },
  { ...t, org_instructions: { text: OWN_TEXT, at, by: 'task:x', by_name: 'the CEO', for_user: true } },
  { ...t, org_instructions: { text: OWN_TEXT, at, by: `task:${t.id}` } },
  { ...t, org_instructions: { text: '', at, by: 'human' } },
])

export interface InstructionSentence { hash: string; text: string; blocks: Set<string> }

/** Every sentence by its hash, with the prompt blocks (prompt-blocks.ts) and versioned block kinds it stands in. */
export function instructionSentences(): Map<string, InstructionSentence> {
  const out = new Map<string, InstructionSentence>()
  const note = (hash: string, text: string, ...blocks: string[]) => {
    const kept = out.get(hash) ?? { hash, text, blocks: new Set<string>() }
    for (const b of blocks) kept.blocks.add(b)
    out.set(hash, kept)
  }
  const seen = new Set<string>()
  const read = (id: string, text: string) => {
    if (seen.has(`${id}\n${text}`)) return
    seen.add(`${id}\n${text}`)
    const parsed = parseInstructions(text)
    for (const c of parsed.plain) for (const s of sentencesOf(c.line)) note(sentenceHash(s), s, id)
    for (const b of parsed.blocks.values()) {
      const kind = b.id.split('#')[0]!
      note(formMarkHash(b.form), `(head) ${b.head}`, id, kind)
      for (const w of b.words) for (const s of sentencesOf(w)) if (!s.includes(OWN_TEXT)) note(sentenceHash(s), s, id, kind)
    }
  }
  const before = PROMPT_SWITCHES.map((s) => s.now())
  const apply = (on: readonly boolean[]) => PROMPT_SWITCHES.forEach((s, i) => s.set(on[i]!))
  const compose = (tasks: readonly InstructionTask[]) => {
    for (const t of tasks) for (const b of composeInstructions(t, { taskLine: '', taskDir: '', fleet: '' }, { uncapped: true }).blocks) read(b.id, b.text)
  }
  const roles = INSTRUCTION_ROLES.map(([, t]) => t)
  try {
    const shipped = PROMPT_SWITCHES.map((s) => EXPERIMENTAL_FEATURES.find((f) => f.id === s.id)?.default ?? false)
    for (const base of [shipped, shipped.map(() => false), shipped.map(() => true)]) {
      apply(base)
      compose([...roles, ...AUTHORS])
      for (let i = 0; i < base.length; i++) for (let k = i; k < base.length; k++) { apply(base.map((on, j) => (j === i || j === k ? !on : on))); compose(roles) }
    }
  } finally { apply(before) }
  // What the user's settings turn on.
  read('work-rules', approvalsLine(false) + realUseLine(true) + replyLanguageLine(OWN_TEXT)
    + outwardLanguageLine(outwardSettingOf({ language: 'English' })) + outwardLanguageLine(outwardSettingOf({ language: 'English', tools: ['x'] })))
  read('user-profile', userProfileLine({ text: OWN_TEXT, savedAt: at, exists: true }) + userProfileLine({ text: '', savedAt: at, exists: true }))
  // A task that leads others with no switch of its own reads the whole charter.
  read('how-we-work', TEAM_CHARTER)
  read('demo', DEMO_CONTEXT_LINE)
  return out
}

/** How the snapshot names a sentence: its hash, then all its words, so a report shows whole what a changed one was. */
export const snapshotLine = ({ hash, text }: Pick<InstructionSentence, 'hash' | 'text'>): string =>
  `${hash} ${text.replace(/v[0-9a-f]{8}/g, 'v').replace(/\s+/g, ' ')}`
/** The snapshot's text: one line per sentence, sorted, so two changes merge. */
export const snapshotOf = (sentences: ReadonlyMap<string, InstructionSentence>): string =>
  `${[...sentences.values()].map(snapshotLine).sort().join('\n')}\n`
export const SNAPSHOT_FILE = 'tests/fixtures/instruction-sentences.txt'

const wordsOf = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
const near = (a: string, b: string) => {
  const [x, y] = [wordsOf(a), wordsOf(b)]
  return (2 * [...x].filter((w) => y.has(w)).length) / Math.max(1, x.size + y.size)
}

/**
 * What changed since the snapshot, as the entries of src/core/sessions/instruction-changes.ts to choose
 * from for each new sentence; '' when nothing did. The old sentence of a pair is the gone one that reads
 * closest: a guess, and the report says so when several changed at once.
 */
export function changesReport(sentences: ReadonlyMap<string, InstructionSentence>, snapshot: string, today = new Date().toISOString().slice(0, 10)): string {
  const known = new Map(snapshot.split('\n').filter(Boolean).map((l) => [l.slice(0, 12), l.slice(13)]))
  const added = [...sentences.values()].filter((s) => !known.has(s.hash))
  const gone = [...known].filter(([h]) => !sentences.has(h))
  if (!added.length && !gone.length) return ''
  const pairs = added.flatMap((s) => gone.map(([hash, text]) => ({ s, hash, score: near(snapshotLine(s).slice(13), text) })))
    .filter((p) => p.score >= 0.3).sort((a, b) => b.score - a.score)
  const from = new Map<InstructionSentence, string>()
  const used = new Set<string>()
  for (const p of pairs) if (!from.has(p.s) && !used.has(p.hash)) { from.set(p.s, p.hash); used.add(p.hash) }
  const out = added.map((s) => {
    const was = from.get(s)
    return [`"${s.text}"`, ...(was ? [`  was "${known.get(was)}"`] : ['  no sentence like it before: a new rule']),
      ...(was ? [`  the same rule in other words:  { on: '${today}', wording: ['${was}', '${s.hash}'] },`] : []),
      `  a changed or new rule:         { on: '${today}', meaning: '${s.hash}', why: '' },`].join('\n')
  })
  const left = gone.filter(([h]) => !used.has(h)).map(([h, text]) => `gone: ${h} "${text}"`)
  const several = added.length > 1 || gone.length > 1
    ? ['Several sentences changed at once: "was" is the closest old one, and may be the wrong one. Read both before you mark a pair as the same rule.'] : []
  return [...several, ...out, ...left].join('\n')
}
