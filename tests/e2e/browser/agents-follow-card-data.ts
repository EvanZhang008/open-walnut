/**
 * The design's examples for the "Agent move progress" card (agents-follow-card.spec.ts), as the records the server
 * writes: local/leader-switch/promoted.json (the switch that made this machine the leader) and agents-follow.json
 * (how each VP and lead moved, src/core/org/agents-follow.ts). Its server (agents-follow-card-server.ts) seeds the
 * tasks AGENTS names. Neutral names only: the old leader is "Marina’s Mac" (host marina-mac).
 *
 *   A  in progress: Walnut VP refused at the start (its model is not offered here), one moved, four to go;
 *      then done: all but Walnut VP moved.
 *   B  all six moved, Claude Code's records four ways (all came, some stayed, none came, not known).
 *   C  every outcome at once: not known, not moved twice, still being checked, moved, no move needed twice.
 */
import fs from 'node:fs/promises'
import path from 'node:path'

export const OLD_HOST = 'marina-mac'
export const OLD_LABEL = 'Marina’s Mac'
/** The name the switch gave this machine (promoted.json `to`): a server that is not a Mac goes by it. */
export const NEW_NAME = 'devbox'
export const OTHER_HOST = 'studio-mac'
export const OTHER_LABEL = 'Studio Mac'

/** The VPs and leads of the examples: task id, title. */
export const AGENTS = {
  walnutVp: { id: 'af-walnut-vp', title: 'Walnut VP' },
  research: { id: 'af-research-lead', title: 'Research lead' },
  calendar: { id: 'af-calendar-lead', title: 'Calendar lead' },
  homeVp: { id: 'af-home-vp', title: 'Home VP' },
  mail: { id: 'af-mail-lead', title: 'Mail lead' },
  finance: { id: 'af-finance-lead', title: 'Finance lead' },
  notes: { id: 'af-notes-lead', title: 'Notes lead' },
  travel: { id: 'af-travel-lead', title: 'Travel lead' },
} as const

type Agent = keyof typeof AGENTS
type Node = Record<string, unknown>

const node = (agent: Agent, at: string, over: Node): Node => ({ taskId: AGENTS[agent].id, title: AGENTS[agent].title, at, tries: 0, ...over })
const allCame = { memory: 4, missed: [], stayed: [] }

export interface Example { switchId: string; at: string; doneAt?: string; nodes: Node[] }

export function exampleA(at: string): Example {
  return {
    switchId: 'sw-example-a', at,
    nodes: [
      node('walnutVp', at, { state: 'stayed', outcome: 'not_moved', errorCode: 'model_not_offered', host: OLD_HOST, tries: 1, why: 'the model this agent uses is not offered on this machine' }),
      node('research', at, { state: 'moving', tries: 1 }),
      node('calendar', at, { state: 'waiting', wait: 'turn', tries: 1 }),
      node('homeVp', at, { state: 'moving', wait: 'retry', errorCode: 'server_restarting', tries: 1 }),
      node('mail', at, { state: 'queued' }),
      node('finance', at, { state: 'moved', tries: 1, session: 'continued', host: '__local__', records: allCame }),
    ],
  }
}

export function exampleADone(at: string, doneAt: string): Example {
  const a = exampleA(at)
  return {
    ...a, doneAt,
    nodes: a.nodes.map((n) => (n.state === 'stayed' ? n : {
      ...n, state: 'moved', wait: undefined, errorCode: undefined, tries: 1, session: 'text', host: '__local__', records: { memory: 2, missed: [], stayed: [] },
    })),
  }
}

export function exampleB(at: string, doneAt: string): Example {
  return {
    switchId: 'sw-example-b', at, doneAt,
    nodes: [
      node('walnutVp', at, { state: 'moved', tries: 1, session: 'continued', host: '__local__', records: allCame }),
      node('calendar', at, { state: 'moved', tries: 1, session: 'text', host: '__local__', records: {
        memory: 2, missed: ['memory note notes/trip.md', 'plan calendar-cleanup.md'],
        stayed: [{ kind: 'memory', name: 'notes/trip.md' }, { kind: 'plan', name: 'calendar-cleanup.md' }],
      } }),
      node('homeVp', at, { state: 'moved', tries: 2, session: 'continued', host: '__local__', records: { memory: 3, missed: ['its scheduled tasks'], stayed: [{ kind: 'scheduled' }] } }),
      node('mail', at, { state: 'moved', tries: 1, session: 'text', host: '__local__', recordsNotCarried: 'host_lost' }),
      // An older record: it says it moved, nothing about its session or records.
      node('research', at, { state: 'moved', tries: 1 }),
      node('finance', at, { state: 'moved', tries: 1, session: 'text', host: '__local__', records: { memory: 0, missed: [], stayed: [] } }),
    ],
  }
}

export function exampleC(at: string): Example {
  return {
    switchId: 'sw-example-c', at,
    nodes: [
      node('finance', at, { state: 'moved', tries: 1, session: 'continued', host: '__local__', records: allCame }),
      node('walnutVp', at, { state: 'stayed', outcome: 'not_moved', errorCode: 'model_not_offered', host: OLD_HOST, tries: 1 }),
      node('homeVp', at, { state: 'stayed', outcome: 'not_moved', errorCode: 'transcript_not_written', oldStopped: true, host: OLD_HOST, tries: 1 }),
      node('mail', at, { state: 'stayed', outcome: 'not_known', reads: 3 }),
      node('research', at, { state: 'queued', wait: 'read', reads: 2 }),
      node('notes', at, { state: 'stayed', outcome: 'no_move' }),
      node('travel', at, { state: 'stayed', outcome: 'no_move', host: OTHER_HOST }),
    ],
  }
}

/** Writes the switch and its follow record into the server's home, each whole (a rename), as the server does. */
export async function writeExample(home: string, ex: Example): Promise<void> {
  const dir = path.join(home, 'local', 'leader-switch')
  await fs.mkdir(dir, { recursive: true })
  const put = async (name: string, body: unknown) => {
    const tmp = path.join(dir, `.${name}.tmp`)
    await fs.writeFile(tmp, JSON.stringify(body, null, 2))
    await fs.rename(tmp, path.join(dir, name))
  }
  await put('promoted.json', { switchId: ex.switchId, state: 'led', from: 'machine-old', to: NEW_NAME, oldMachineHost: OLD_HOST, at: ex.at })
  await put('agents-follow.json', {
    switchId: ex.switchId, oldMachine: OLD_HOST, startedAt: ex.at, ...(ex.doneAt ? { doneAt: ex.doneAt } : {}), nodes: ex.nodes,
  })
}
