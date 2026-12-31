/**
 * What an org node's move must keep, measured with real servers (org-follow-rehearsal.ts; design: leader switch,
 * section 11, acceptance items 3, 5 and 11):
 *
 *   (3)  its Brief, Threads, Board and the requests still open for it: seeded through the API on the old leader,
 *        read back on the new one after the node moved (they travel with the data; the counts and ids must match)
 *   (5)  the folder's durable cron fires on one machine at a time and no occurrence runs twice (the mock CLI's
 *        emulation of Claude Code's: replica-mock-cli.cjs logs each fire per machine)
 *   (11) the move's text transcript holds the last turn and as many turns as the original, and the raw transcript
 *        in the move's archive is the original's bytes (sha256)
 */
import path from 'node:path'
import type { Machine } from './world.js'
import type { OrgKit } from './org-follow-rehearsal.js'

/** A browser's fetch metadata on the person's own console (local-person-proof.ts): the Mac app's web page sends it. */
export const consoleHeaders = (m: Machine): Record<string, string> => ({ 'sec-fetch-site': 'same-origin', origin: `http://localhost:${m.port}` })
const asSession = (sid: string) => ({ 'x-walnut-caller-sid': sid })

export interface NodeRecords {
  brief: { text: string; chars: number } | null
  threads: string[]
  board: { html: string; projects: string[] } | null
  /** Requests still open for the node (asked of it, overdue included), and the ones it waits on. */
  asked: string[]
  waiting: string[]
  why: string
}

/**
 * Seed a node's Brief, three Threads, a Board with two projects, and two requests asked of it (from `askerSid`'s
 * task) that stay open: the node itself waits on `busySid`'s task (mid-turn), so its turns on them are no answer yet
 * (request-progress.ts: it waits on another task's answer). What did not take, in words.
 */
export async function seedNodeRecords(k: OrgKit, m: Machine, o: { taskId: string; sid: string; askerSid: string; busyTaskId: string; tag: string }): Promise<{ requests: string[]; threads: string[]; why: string[] }> {
  const { w } = k
  const why: string[] = []
  const ok = (what: string, r: { status: number; json: any }) => { if (r.status >= 300) why.push(`${what} ${r.status} ${JSON.stringify(r.json)?.slice(0, 160)}`); return r.status < 300 }
  ok('brief', await w.api(m, 'PUT', `/api/v1/tasks/${o.taskId}/brief`, { content: `## Working\n- The rehearsal brief ${o.tag}: the board and the asks below.` }))
  const threads: string[] = []
  for (const subject of ['the seed list', 'the oven timer', 'the shelf labels']) {
    const r = await w.api(m, 'POST', `/api/v1/tasks/${o.taskId}/threads`, { text: `About ${subject} (${o.tag}): what is the plan?` })
    if (ok(`thread ${subject}`, r)) threads.push(String(r.json?.thread?.id ?? r.json?.id ?? ''))
  }
  ok('board', await w.api(m, 'PUT', `/api/v1/tasks/${o.taskId}/board`, { html: `<h2>Rehearsal board ${o.tag}</h2><p>Two projects.</p>` }))
  for (const p of ['p-garden', 'p-library']) ok(`board project ${p}`, await w.api(m, 'PUT', `/api/v1/tasks/${o.taskId}/board/projects/${p}`, { title: `Project ${p} ${o.tag}` }))
  // The node asks the busy task something and waits for its answer.
  ok('the node\'s own request', await w.api(m, 'POST', '/api/v1/messages', { to: o.busyTaskId, text: `ROUND node asks ${o.tag}`, expect_reply: true }, undefined, asSession(o.sid)))
  const requests: string[] = []
  for (const n of [1, 2]) {
    const r = await w.api(m, 'POST', '/api/v1/messages', { to: o.taskId, text: `ROUND ask ${n} ${o.tag}`, expect_reply: true }, undefined, asSession(o.askerSid))
    if (ok(`request ${n}`, r)) requests.push(String(r.json?.requestId ?? ''))
  }
  // Each ask is read and answered by the node's turn (the mock's echo), which is no reply to the request.
  for (const n of [1, 2]) {
    const seen = await k.waitFor(`the node's turn on ask ${n}`, async () => (await k.echoes(m, o.sid, `ROUND ask ${n} ${o.tag}`)).length > 0 || null, 120_000).then(() => true).catch(() => false)
    if (!seen) why.push(`ask ${n} got no turn`)
  }
  return { requests, threads, why }
}

/** The node's records as machine `m`'s server answers them; `sid` its session there (its open requests are read as it). */
export async function nodeRecords(k: OrgKit, m: Machine, taskId: string, sid: string): Promise<NodeRecords> {
  const { w } = k
  const [brief, threads, board, open] = await Promise.all([
    w.api(m, 'GET', `/api/v1/tasks/${taskId}/brief`), w.api(m, 'GET', `/api/v1/tasks/${taskId}/threads`),
    w.api(m, 'GET', `/api/v1/tasks/${taskId}/board`), w.api(m, 'GET', '/api/v1/me/open', undefined, undefined, asSession(sid)),
  ].map((p) => p.catch((err: Error) => ({ status: 0, json: { error: err.message } }))))
  const ids = (xs: unknown): string[] => (Array.isArray(xs) ? xs.map((x) => String((x as { id?: unknown })?.id ?? '')).sort() : [])
  const o = open!.json?.open ?? open!.json ?? {}
  return {
    brief: brief!.json?.brief ? { text: String(brief!.json.brief.text ?? ''), chars: Number(brief!.json.chars ?? brief!.json.brief.text?.length ?? 0) } : null,
    threads: ids(threads!.json?.threads),
    board: board!.json?.board ? { html: String(board!.json.board.html ?? ''), projects: Object.keys(board!.json.projects ?? {}).sort() } : null,
    asked: [...ids(o.askedOfYou), ...ids(o.overdueIn)].sort(),
    waiting: [...ids(o.waitingOn), ...ids(o.overdueOut)].sort(),
    why: `brief ${brief!.status}, threads ${threads!.status}, board ${board!.status}, open ${open!.status}`,
  }
}

/** One line for a node's records: what a check prints. */
export const describeRecords = (r: NodeRecords) =>
  `brief ${r.brief ? `${r.brief.chars} chars` : 'none'}; ${r.threads.length} thread(s); board ${r.board ? `${r.board.projects.length} project(s), ${r.board.html.length} B of html` : 'none'}; ${r.asked.length} open request(s) for it, it waits on ${r.waiting.length} (${r.why})`

// ---- (5) the folder's cron, the mock CLI's emulation ----

export interface CronFire { at: string; slot: number; id: string; sid: string; pid: number; cwd: string }

/** The emulated fires of cron `id` on machine `m` (the mock CLI's log in its account home). */
export async function cronFires(m: Machine, id: string): Promise<CronFire[]> {
  const { ioAt } = await import('./machine-io.js')
  return ((await ioAt(m.dir).op('cronFires', m.dir)) as unknown as CronFire[]).filter((f) => f.id === id)
}

/**
 * The cron ran on `to` only from `since` on (fires there, from the session `toSid`), none on `from` after `since`,
 * and no occurrence (slot) ran twice on the two machines together. Waits for `n` fires on `to`.
 */
export async function cronOnOneMachine(k: OrgKit, o: { id: string; from: Machine; to: Machine; toSid: string; since: number; n?: number }): Promise<{ ok: boolean; detail: string }> {
  const n = o.n ?? 2
  await k.waitFor(`${n} fires of ${o.id} on ${o.to.id}`, async () => (await cronFires(o.to, o.id)).filter((f) => f.sid === o.toSid && Date.parse(f.at) >= o.since).length >= n || null, 60_000, 500).catch(() => null)
  const onTo = await cronFires(o.to, o.id)
  const onFrom = await cronFires(o.from, o.id)
  const toNew = onTo.filter((f) => Date.parse(f.at) >= o.since)
  const fromNew = onFrom.filter((f) => Date.parse(f.at) >= o.since)
  const slots = [...onTo, ...onFrom].map((f) => f.slot)
  const twice = slots.filter((s, i) => slots.indexOf(s) !== i)
  // The moved session's first fire comes after the last one on the old machine: never both at once.
  const firstTo = Math.min(...onTo.filter((f) => f.sid === o.toSid).map((f) => Date.parse(f.at)))
  const lastFrom = Math.max(...onFrom.map((f) => Date.parse(f.at)))
  const ok = toNew.length >= n && toNew.every((f) => f.sid === o.toSid) && fromNew.length === 0 && twice.length === 0 && lastFrom < firstTo
  const iso = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString() : 'none')
  return { ok, detail: `since the move: ${toNew.length} fire(s) on ${o.to.id} (sessions ${[...new Set(toNew.map((f) => f.sid.slice(0, 8)))].join(', ') || 'none'}), ${fromNew.length} on ${o.from.id}; in all ${onTo.length} on ${o.to.id}, ${onFrom.length} on ${o.from.id}; last on ${o.from.id} ${iso(lastFrom)}, first of the moved session ${iso(firstTo)}; occurrences run twice: ${twice.length ? twice.join(', ') : 'none'}` }
}

// ---- (11) the move's transcripts ----

/** The user and assistant rows of a Claude Code transcript (its JSONL), and the last of each with text. */
function rowsOf(jsonl: string): { users: number; assistants: number; lastUser: string; lastAnswer: string } {
  let users = 0
  let assistants = 0
  let lastUser = ''
  let lastAnswer = ''
  const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && (b as { type?: string }).type === 'text' ? String((b as { text?: string }).text ?? '') : '')).join('') : '')
  for (const line of jsonl.split('\n')) {
    let r: { type?: string; message?: { content?: unknown } }
    try { r = JSON.parse(line) } catch { continue }
    const t = textOf(r.message?.content)
    if (r.type === 'user' && t.trim()) { users++; lastUser = t }
    if (r.type === 'assistant' && t.trim()) { assistants++; lastAnswer = t }
  }
  return { users, assistants, lastUser, lastAnswer }
}

/**
 * The move's two transcripts against the original on the old machine: the text one (`transcript_path`, the
 * conversation as markdown) holds the last turn and the same number of user and assistant messages; the raw one in
 * the move's archive (`records.transcript.path`) has the original's sha256.
 */
export async function checkMoveTranscripts(k: OrgKit, o: { from: Machine; to: Machine; taskId: string; sid: string; cwd: string; lastWords: string }): Promise<Array<{ name: string; ok: boolean; detail: string }>> {
  const { ioAt } = await import('./machine-io.js')
  const task = (await k.w.api(o.to, 'GET', `/api/tasks/${o.taskId}`)).json?.task
  const sw = task?.engine_switch as { transcript_path?: string; records?: { transcript?: { path: string; bytes: number }; archive?: string } } | undefined
  const original = path.join(o.from.dir, '.claude', 'projects', o.cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${o.sid}.jsonl`)
  const orig = rowsOf((await k.text(original)) ?? '')
  const md = sw?.transcript_path ? (await k.text(sw.transcript_path)) ?? '' : ''
  const count = (re: RegExp) => (md.match(re) ?? []).length
  const mdUsers = count(/^\*\*(User|Context \(not typed by the user\)):\*\*/gm)
  const mdAnswers = count(/^\*\*Assistant:\*\*/gm)
  const header = /^Turns: (\d+)\./m.exec(md)?.[1]
  const lastTurn = md.includes(o.lastWords) && md.includes(`echo: ${o.lastWords}`) && orig.lastAnswer === `echo: ${o.lastWords}`
  const raw = sw?.records?.transcript?.path
  const [shaA, shaB] = await Promise.all([ioAt(o.from.dir).op('sha256', original), raw ? ioAt(raw).op('sha256', raw) : Promise.resolve(null)])
  return [
    {
      name: `the move's text transcript on ${o.to.id} holds the last turn on ${o.from.id} ("${o.lastWords}" and its answer)`,
      ok: !!md && lastTurn, detail: `${sw?.transcript_path ?? 'no transcript_path'}; the original's last answer: ${orig.lastAnswer.slice(0, 120)}`,
    },
    {
      name: `and as many turns as the original transcript on ${o.from.id} (its user and assistant messages)`,
      ok: !!md && mdUsers === orig.users && mdAnswers === orig.assistants && orig.users > 2,
      detail: `text: ${mdUsers} user message(s) (its header says ${header ?? '?'} typed by the user), ${mdAnswers} answer(s); original: ${orig.users} user row(s), ${orig.assistants} answer(s) (${original})`,
    },
    {
      name: `the raw transcript in the move's archive on ${o.to.id} is the original's bytes (sha256)`,
      ok: !!shaA && shaA === shaB, detail: `${raw ?? 'no archive copy'} ${shaB?.slice(0, 16) ?? 'none'}; ${o.from.id}'s ${shaA?.slice(0, 16) ?? 'none'}`,
    },
  ]
}
