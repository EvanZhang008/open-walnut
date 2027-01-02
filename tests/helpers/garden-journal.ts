/**
 * Made-up journals of an absence for the tests of its drain: the records a host and the companion keep of a garden's
 * rows, and a link that hands them over to the real drain (src/core/offline-handover.ts) and answers for its sessions.
 */
export const HOST = 'devbox'
const JOB = { kind: 'plugin-job', plugin: 'acme-worker', job: 'worker' }
/** A write the person made through the companion, as its record says so (offline-merge/companion-op.ts). */
export const PERSON = { actor: undefined, person: true }

let n = 0
const next = (width: number): string => (++n).toString(16).padStart(width, '0')
export const sid = (): string => `abababab-5555-4555-8555-${next(12)}`
export const minted = (): string => `mtaskrow${next(13)}`
export const ago = (s: number): number => Date.now() - s * 1_000

export const created = (taskId: string, at: number) => ({
  v: 2, seq: ++n, at, kind: 'task-create', opId: `op-row-${next(12)}`, rev: 1, actor: JOB, taskId, fields: { title: 'Count the beds' }, placement: { project: 'Garden' },
})
export const started = (s: string, taskId: string, at: number) => ({
  v: 2, seq: ++n, at, kind: 'session', opId: `op-row-${next(12)}`, rev: 1, actor: JOB, sid: s, taskId, host: HOST, cwd: '/srv/garden',
  mode: 'auto', title: 'Count the beds', startedAt: at, firstMessage: 'Count the beds', run: 'task',
})
export const moved = (taskId: string, from: string, to: string, at: number, by: Record<string, unknown> = { actor: JOB }) => ({
  v: 2, seq: ++n, at, kind: 'task-fields', opId: `op-row-${next(12)}`, rev: 1, ...by, op: 'task_update', taskId, fields: { phase: { base: from, value: to } },
})
/** The host's word of a session whose turn ended well and whose process is gone. */
export const ended = { v: 900, cliState: 'dead', turnActive: false, pendingPermission: null, gatingBgCount: 0, teamActive: false, cronActive: false, lastResult: { isError: false, endOffset: 900 }, pid: null, exitCode: 0, streamEpoch: '1:2:3' } as const
/** The same session while its turn still ran. */
export const atWork = { ...ended, v: 400, cliState: 'running', turnActive: true, lastResult: null, pid: 4242, exitCode: null } as const

export function host(records: Array<Record<string, unknown>>, state: (s: string) => Promise<Record<string, unknown>> = async () => ({ ok: true, snapshot: ended }), hostKey = HOST) {
  const pending = [...records]
  const order: string[] = []
  return {
    pending, order,
    conn: {
      hostKey, journalV2: true,
      send: async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'offline.drain') return { ok: true, records: pending.slice(), now: Date.now() }
        if (cmd === 'offline.ack') { for (const s of (p?.seqs as number[]) ?? []) { const i = pending.findIndex((r) => r.seq === s); if (i !== -1) pending.splice(i, 1) } return { ok: true } }
        if (cmd !== 'getState') return { ok: true }
        order.push(`asked ${String(p?.sid)}`)
        return state(String(p?.sid))
      },
      rescue: async (ids: string[]) => { for (const id of ids) order.push(`looked at ${id}`) },
    },
  }
}
