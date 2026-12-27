/**
 * Long working chats as the user keeps them open, for the page-weight budgets
 * (app-responsiveness-budget.spec.ts, heavy-page.ts). PURE data: test-server.ts writes the
 * transcripts, records and tasks.
 *
 * The user's page on 2026-12-09 (its page-vitals log, 16:43 to 17:08Z): Home held 17,200 DOM
 * nodes in 4 session panels with 180 message rows; /org, with Home hidden behind it, 29,100
 * nodes in 7 panels with 415 rows. His chats are an agent's working sessions: every turn reads,
 * greps, edits and runs things, thinks, and answers in markdown with code and tables, and some
 * turns are threads off an earlier answer. Each session here is that: HEAVY_TURNS turns of
 *   ask (every fifth one a thread off the answer before it, quoting a passage of it)
 *   -> thinking + Bash -> its log -> Read -> the file -> Grep -> its hits -> Edit -> its result
 *   -> an answer with a heading, a list, a TypeScript block, a table and inline code.
 * All text is invented, neutral filler.
 */
import { filler, type FixtureAnchor, type FixtureMeta, type FixtureRow, type ThreadsFixtureSession } from './threads-fixture';

/** Three chats on Home beside the dense one, Main's chat on /org, and the two pinned beside it. */
export const HEAVY_HOME_SESSIONS = ['pw-heavy-home-1-session', 'pw-heavy-home-2-session', 'pw-heavy-home-3-session'] as const;
export const HEAVY_MAIN_SESSION = 'pw-heavy-main-session';
export const HEAVY_PIN_SESSIONS = ['pw-heavy-pin-1-session', 'pw-heavy-pin-2-session'] as const;
export const HEAVY_SESSIONS = [...HEAVY_HOME_SESSIONS, HEAVY_MAIN_SESSION, ...HEAVY_PIN_SESSIONS] as const;
export const heavyTaskOf = (sessionId: string): string => `pw-task-${sessionId.replace(/^pw-/, '').replace(/-session$/, '')}`;

/** Turns per chat: more than any panel's render window holds, so each draws a full window. */
export const HEAVY_TURNS = 70;
/** How much earlier than the other fixtures a heavy transcript starts (fixtureJsonl puts lines 2 s apart
 *  from an hour before its `now`; the longest here has about 2,000 lines, which must end before now). */
export const HEAVY_JSONL_LEAD_MS = 600_000;

const FILES = ['src/core/flush-queue.ts', 'src/core/page-index.ts', 'web/src/hooks/useLedger.ts', 'src/core/slot-lock.ts', 'web/src/components/LedgerRow.tsx'];

/** A transcript uuid: 6 hex of the session, 2 of the line's kind, then the turn. */
const uuidOf = (p: string, kind: number, turn: number) => `${p}${kind.toString(16).padStart(2, '0')}-0000-4aaa-8bbb-${String(turn).padStart(12, '0')}`;

function codeBlock(seed: number): string {
  const lines = [`import { flushPage, type Page } from './page-index'`, '', `export async function drain${seed}(queue: Page[], limit = ${seed % 9 + 4}): Promise<number> {`]
  for (let i = 0; i < 20; i++) lines.push(`  const page${i} = queue[${i}] ?? null // ${filler(seed * 31 + i, 6).split('.')[0]}`)
  lines.push('  let done = 0', '  for (const page of queue.slice(0, limit)) {', '    if (page.version > 0 && !page.stale) { await flushPage(page); done++ }', '  }', '  return done', '}')
  return '```ts\n' + lines.join('\n') + '\n```'
}

function table(seed: number): string {
  // 12 rows: the page's own parts drew fewer nodes with time, and in WebKit Home settled at 17,108,
  // under the 17,200 of his page (USER_PAGE), which it must reach with some to spare.
  const rows = Array.from({ length: 12 }, (_, i) => `| \`slot-${seed}-${i}\` | ${i * 7 + seed % 5} | ${i % 2 ? 'stale' : 'fresh'} | ${filler(seed * 13 + i, 8).split('.')[0]} |`)
  return ['| Slot | Pages | State | Note |', '|---|---:|---|---|', ...rows].join('\n')
}

/** The passage a thread off this answer quotes (it is in the answer's first paragraph). */
const passageOf = (turn: number) => `The flush order for batch ${turn} keeps the oldest dirty page first.`

function answer(turn: number): string {
  return [
    `## What changed in step ${turn}`,
    `${passageOf(turn)} ${filler(turn * 7 + 1, 70).replace(/\n\n/g, ' ')}`,
    `- \`${FILES[turn % FILES.length]}\`: ${filler(turn * 7 + 2, 14)}\n- the reader now skips a page whose \`version\` is older\n- ${filler(turn * 7 + 3, 14)}\n- tests: \`bun run test:focus tests/core/flush-queue.test.ts\` passes`,
    codeBlock(turn),
    table(turn),
    filler(turn * 7 + 4, 56),
  ].join('\n\n')
}

const logOf = (turn: number) => Array.from({ length: 36 }, (_, i) => `[${String(i).padStart(2, '0')}] flush worker ${turn}: page ${i * 3} -> slot ${(i * 7) % 11} ok (${i * 13 % 97} ms)`).join('\n')
const fileOf = (turn: number) => Array.from({ length: 60 }, (_, i) => `${String(i + 1).padStart(4)}\t${i % 9 === 0 ? `export function step${turn}_${i}(page: Page) {` : `  ${filler(turn * 101 + i, 8).split('.')[0]};`}`).join('\n')
const hitsOf = (turn: number) => Array.from({ length: 18 }, (_, i) => `${FILES[(turn + i) % FILES.length]}:${i * 17 + 3}:  const slot = pickSlot(page, ${i})`).join('\n')

/** The tool calls a step of a turn makes, in turn: each step says a line, then calls its tool. */
function toolCall(kind: number, t: number, id: string): { use: Record<string, unknown>; result: string } {
  const file = `/work/repo/${FILES[(t + kind) % FILES.length]}`
  switch (kind % 4) {
    case 0: return { use: { type: 'tool_use', id, name: 'Bash', input: { command: `bun run test:focus tests/core/flush-queue.test.ts -t "batch ${t}"`, description: 'Run the flush queue tests' } }, result: logOf(t) }
    case 1: return { use: { type: 'tool_use', id, name: 'Read', input: { file_path: file } }, result: fileOf(t + kind) }
    case 2: return { use: { type: 'tool_use', id, name: 'Grep', input: { pattern: 'pickSlot\\(', path: '/work/repo/src', output_mode: 'content' } }, result: hitsOf(t + kind) }
    default: return {
      use: { type: 'tool_use', id, name: 'Edit', input: {
        file_path: file,
        old_string: '  if (page.version > 0) {\n    await flushPage(page)\n  }',
        new_string: '  if (page.version > 0 && !page.stale) {\n    await flushPage(page)\n    done++\n  }',
      } },
      result: `The file ${file} has been updated.`,
    }
  }
}

/** A delivery into the chat (the v2 envelope, history-session-envelope.ts): `d` picks its kind. */
function delivery(d: number, t: number): string {
  const body = filler(t * 17 + d, 30)
  if (d % 3 === 0) return `<walnut-message kind="peer-note" from="Team lead [1a2b3c4d]" from-session="1a2b3c4d-0000-4000-8000-000000000001" from-task="t-lead" title="Landed on main">\n${body}\n</walnut-message>`
  if (d % 3 === 1) return `<walnut-message kind="trigger" from="Trigger: CI watch" note="the check fired">\nbuild ${t * 3 + d} failed: ${body}\n</walnut-message>`
  return `<walnut-message kind="notification" from="Walnut" outcome="stopped">\n${body}\n</walnut-message>`
}

/**
 * One working chat of HEAVY_TURNS turns; `prefix` is its 6 hex digits. Each turn makes `steps` tool
 * calls, each after a line of words of its own; the chat folds all of them under one line between his
 * ask and the answer. After the answer `deliveries` notes arrive, each answered in a line. A turn so
 * draws 2 + 2 x `deliveries` message rows: the user's chats on Home drew about 4.5 a turn, Main's and
 * the pinned ones on /org about 8 (his page's rows over the 10 turns a panel opens on).
 */
export function buildHeavySession(sessionId: string, prefix: string, nowMs: number, steps: number, deliveries: number): ThreadsFixtureSession {
  const rows: FixtureRow[] = []
  const anchors: FixtureAnchor[] = []
  const meta: FixtureMeta[] = []
  const iso = (k: number) => new Date(nowMs - 3_600_000 + k * 1000).toISOString()
  let prevAnswer: string | null = null
  for (let t = 0; t < HEAVY_TURNS; t++) {
    let line = 0
    const u = () => uuidOf(prefix, line++, t)
    const thread = t % 5 === 4 && prevAnswer
    const head = u()
    const ask = thread ? `> ${passageOf(t - 1)}\n\nWhy does the oldest page go first here, and what breaks if it does not?` : `Step ${t}: ${filler(t * 3 + 11, 28)}`
    rows.push({ role: 'user', uuid: head, text: ask })
    if (thread) {
      anchors.push({ msgId: head, parent: prevAnswer!, quote: { exact: passageOf(t - 1) }, source: 'selection', at: iso(t) })
      meta.push({ headId: head, status: t % 10 === 9 ? 'resolved' : 'open', title: `Oldest page first, batch ${t - 1}`, titleSource: 'ai', titleState: 'done', question: 'Why does the oldest page go first here?', ...(t % 10 === 9 ? { takeaway: 'A newer page never hides an older write.', takeawaySource: 'ai' as const, takeawayState: 'done' as const } : {}), updatedAt: iso(t) })
    }
    for (let k = 0; k < steps; k++) {
      const id = `toolu_${prefix}_${t}_${k}`
      const call = toolCall(k, t, id)
      // The words, as a line of their own (the chat shows it as a row between the folds of the
      // steps), then the call and its result (folded).
      rows.push(
        { role: 'assistant', uuid: u(), text: `${k === 0 ? 'Let me look at the queue first.' : `Found it. Next, step ${k} of the change:`} ${filler(t * 5 + 22 + k, 20)}` },
        { role: 'assistant', uuid: u(), text: '', content: [
          ...(k === 0 ? [{ type: 'thinking', thinking: filler(t * 5 + 21, 60), signature: 'sig' }] : []),
          call.use,
        ] },
        { role: 'user', uuid: u(), text: '', content: [{ type: 'tool_result', tool_use_id: id, content: call.result }] },
      )
    }
    const done = u()
    rows.push({ role: 'assistant', uuid: done, text: answer(t) })
    prevAnswer = done
    // What arrives between his asks: another task's note, a watch that fired, Walnut's notice. Each
    // is a delivery, not a turn of his (history-turn-window.ts), so a panel's 10 turns hold them too.
    for (let d = 0; d < deliveries; d++) {
      rows.push(
        { role: 'user', uuid: u(), text: delivery(d, t) },
        { role: 'assistant', uuid: u(), text: `Noted: ${filler(t * 11 + d, 24)}` },
      )
    }
  }
  return { sessionId, taskId: heavyTaskOf(sessionId), title: `Heavy working chat ${sessionId.replace(/^pw-heavy-|-session$/g, '')}`, rows, threadAnchors: anchors, threadMeta: meta, pinnedMessages: [], parked: [] }
}

/** Main and the chats pinned beside it get more deliveries than Home's (see buildHeavySession). */
const ON_ORG = new Set<string>([HEAVY_MAIN_SESSION, ...HEAVY_PIN_SESSIONS])

export function allHeavySessions(nowMs: number): ThreadsFixtureSession[] {
  return HEAVY_SESSIONS.map((id, i) => buildHeavySession(id, `0e4ea${i}`, nowMs, ON_ORG.has(id) ? 6 : 4, ON_ORG.has(id) ? 4 : 3))
}
