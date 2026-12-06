/**
 * The kanban specs' ticket link rule (`ticket:*` opens tickets.example.test): held while any
 * kanban spec file runs, and put back as the server had it when the last one ends.
 *
 * The rule is a user tag rule on the ONE fixture server every spec file shares. Nothing took it
 * away, so a spec reading a ticket pill after a kanban file found it a link (2026-12-05, CI:
 * task-tag-pills read the chip's title as "ticket:V1234567890 (opens tickets.example.test)").
 * It cannot be one file's to take away either: kanban files run in parallel workers, and the
 * first to end would take the rule from the others mid-test. So each worker holds it
 * (server-holds.ts), and the last holder to let go puts the server's own link back.
 *
 * No @playwright/test import at runtime: test-server.ts imports board-kanban-fixture.ts.
 */
import { holderId, withServerHolds } from './server-holds'

export const KANBAN_TICKET_LINK = 'https://tickets.example.test/{value}'
const PATTERN = 'ticket:*'
/** One hold per worker: a file holds it in beforeAll and lets go in afterAll, one file at a time. */
const ME = holderId('kanban-ticket-link')

interface LeaseApi { base: string; fixtureRoot: string }

async function putLink(api: LeaseApi, body: { pattern: string; link: string | null }): Promise<void> {
  const res = await fetch(`${api.base}/api/v1/tasks/meta/tag-display`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`PUT tag-display ${body.pattern}: ${res.status} ${await res.text()}`)
}

/** The user's own link for `ticket:*` on the server, or null when it has none. */
async function userLink(api: LeaseApi): Promise<string | null> {
  const res = await fetch(`${api.base}/api/v1/tasks/meta/tag-display`)
  if (!res.ok) throw new Error(`GET tag-display: ${res.status} ${await res.text()}`)
  const { links = [] } = (await res.json()) as { links?: Array<{ pattern: string; link: string; source?: string }> }
  return links.find((l) => l.pattern === PATTERN && l.source === 'user')?.link ?? null
}

/** This worker needs the ticket link rule: it is set and held until releaseTicketLinkRule. */
export async function holdTicketLinkRule(api: LeaseApi): Promise<void> {
  await withServerHolds<string, void>('tag-link', api.fixtureRoot, async (holds) => {
    // A hold whose holders all died keeps the link it recorded: the server's now is theirs.
    const held = holds[PATTERN] ?? { value: KANBAN_TICKET_LINK, was: await userLink(api), holders: [] }
    holds[PATTERN] = { ...held, holders: [...held.holders.filter((h) => h !== ME), ME] }
    await putLink(api, { pattern: PATTERN, link: KANBAN_TICKET_LINK })
  })
}

/** This worker is done with the rule; the last live holder puts the server's own link back. */
export async function releaseTicketLinkRule(api: LeaseApi): Promise<void> {
  await withServerHolds<string, void>('tag-link', api.fixtureRoot, async (holds) => {
    const held = holds[PATTERN]
    if (!held) return
    held.holders = held.holders.filter((h) => h !== ME)
    if (held.holders.length) return
    await putLink(api, held.was === null ? { pattern: PATTERN, link: null } : { pattern: PATTERN, link: held.was })
    delete holds[PATTERN]
  })
}

/** A kanban file's afterAll: its team's Boards and tasks go, then its hold on the link rule. */
export async function cleanKanbanTeam(api: LeaseApi | undefined, litter: readonly string[]): Promise<void> {
  if (!api) return
  try {
    for (const id of [...litter].reverse()) {
      await fetch(`${api.base}/api/v1/tasks/${id}/board`, { method: 'DELETE' }).catch(() => undefined)
      await fetch(`${api.base}/api/tasks/${id}?force=true`, { method: 'DELETE' }).catch(() => undefined)
    }
  } finally {
    await releaseTicketLinkRule(api)
  }
}
