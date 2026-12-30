/**
 * The notes from a host that keeps no copy of them, with the real servers and a real process manager:
 * while the Mac answers it answers; while it is away the cloud companion does, and nobody picks.
 *
 * The dev box's row says `keep: {notes: false}`, what every host added now is written with
 * (src/core/hosts/new-host-keep.ts). For each of the three ways the Mac goes away (the world and the
 * ways: tests/helpers/live-twin-mac.ts), session S on the dev box:
 *   1. searches, reads, edits and creates a note, as its `walnut` command does; the phone reads the edit;
 *   2. the same notes change on the Mac's disk meanwhile: one in another line, one in the same line.
 * The Mac back: both changes of the first note are in it, both texts of the second are kept (the note
 * and its conflict copy), the new note is there, and no note text ever reached the dev box's disk.
 * All notes are made up here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { gatewayCall } from '../helpers/live-daemon.js'
import {
  KEEPER, S, WAYS, companionHearsMac, companionLeads, linkBothAliases, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone,
  setupTwinMac, teardownTwinMac, waitFor, world, type Way,
} from '../helpers/live-twin-mac.js'

const tagOf = (way: Way): string => way.replace(' ', '')
const names = (way: Way) => {
  const t = tagOf(way)
  return { plan: `Garden/Plan ${t}.md`, menu: `Garden/Menu ${t}.md`, fresh: `Garden/Fresh ${t}.md` }
}
/** A word only these notes hold, so a search and the look at the dev box's disk mean something. */
const WORD = 'quillfeather'
const planText = (way: Way) => `# Plan ${tagOf(way)}\n\nPlant the ${WORD} beds.\n\nWater them on Monday.\n\nPrune in the autumn.\n\nCall the nursery.\n`
const menuText = (way: Way) => `# Menu ${tagOf(way)}\n\n${WORD} soup for lunch.\n`

const notesDir = () => path.join(world.primary.data, 'notes')
const onMac = (rel: string): string | null => { try { return fs.readFileSync(path.join(notesDir(), rel), 'utf8') } catch { return null } }

function filesUnder(dir: string): string[] {
  let rows: fs.Dirent[]
  try { rows = fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  return rows.flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []))
}

/** The dev box's own log, and the last lines of a log about calls and who leads. */
const hostLog = (): string => fs.readdirSync(world.devbox.dir).filter((f) => /^daemon.*\.log$/.test(f)).map((f) => fs.readFileSync(path.join(world.devbox.dir, f), 'utf8')).join('\n')
const lastLines = (text: string): string => text.split('\n').filter((l) => /gateway|leader|forward/i.test(l)).slice(-14).map((l) => l.slice(0, 400)).join('\n')

/** A call S makes; what the companion or the Mac answered, or a throw that says what came back. */
async function asSession(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await gatewayCall(world.devbox, S, name, args) as { ok: boolean; result?: Record<string, any> }
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r)}\n--- dev box ---\n${lastLines(hostLog())}\n--- companion ---\n${lastLines(world.companion.log)}`)
  return r.result!
}

async function prepareMac(data: string): Promise<void> {
  const config = path.join(data, 'config.yaml')
  const row = `  ${KEEPER}:\n    hostname: devbox.invalid\n`
  const text = fs.readFileSync(config, 'utf8')
  if (!text.includes(row)) throw new Error('the world\'s config has no row for the dev box as this test expects it')
  fs.writeFileSync(config, text.replace(row, `${row}    keep:\n      notes: false\n`))
  fs.mkdirSync(path.join(data, 'notes', 'Garden'), { recursive: true })
  for (const way of WAYS) {
    fs.writeFileSync(path.join(data, 'notes', names(way).plan), planText(way))
    fs.writeFileSync(path.join(data, 'notes', names(way).menu), menuText(way))
  }
}

describe.skipIf(!liveWallsAvailable())('the notes from a host that keeps no copy, the Mac away (real servers, real process manager)', () => {
  beforeAll(() => setupTwinMac('wnh-', '', {
    prepareMac,
    // A stop says "restarting", and the companion leads only after that grace: the test's is short.
    macEnv: { WALNUT_LEADER_RESTART_GRACE_MS: '8000' },
  }), 400_000)
  afterAll(() => teardownTwinMac(), 600_000)

  it('the Mac is up: it answers S, and the companion holds the notes', async () => {
    await macIsUp()
    await linkBothAliases()
    expect((await asSession('note_read', { path: names('asleep').plan })).content).toContain(WORD)
    // Only an answer from the companion's own copy says how old it is: before the copy is whole, its
    // routes ask the Mac, which is up here, so a plain 200 proves nothing.
    const ownCopy = async (rel: string): Promise<boolean> => {
      const r = await fetch(`http://127.0.0.1:${world.companion.port}/api/notes-v2/content/${encodeURIComponent(rel)}`, { headers: { authorization: `Bearer ${world.tokens.mac}` } })
      return r.status === 200 && r.headers.get('x-walnut-copy-as-of') !== null
    }
    for (const way of WAYS) for (const rel of [names(way).menu, names(way).plan]) await waitFor(() => ownCopy(rel), 180_000, `the companion's copy of ${rel}`)
  }, 500_000)

  for (const way of WAYS) {
    const n = names(way)

    it(`the Mac is ${way}: S searches, reads, edits and creates notes, answered by the companion`, async () => {
      await macGoes(way)
      await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
      await waitFor(async () => (await companionLeads()).some((l) => l.host === KEEPER), 120_000, 'the companion to lead the dev box')

      const found = await asSession('note_search', { q: `${WORD} soup` })
      expect(found.results.map((r: { path: string }) => r.path.replace(/\.md$/, ''))).toContain(n.menu.replace(/\.md$/, ''))
      const read = await asSession('note_read', { path: n.plan })
      expect(read.content).toContain('Water them on Monday.')
      await asSession('note_edit', { path: n.plan, old_str: 'Water them on Monday.', new_str: 'Water them on Tuesday.' })
      expect((await asSession('note_read', { path: n.plan })).content).toContain('Water them on Tuesday.')
      const menu = await asSession('note_read', { path: n.menu })
      await asSession('note_write', { path: n.menu, content: menuText(way).replace('soup', 'stew'), expectedHash: menu.contentHash })
      await asSession('note_write', { path: n.fresh, content: `# Fresh\n\nWritten while the Mac was ${way}.\n` })
      expect((await phone(`/api/v1/notes/content/${encodeURIComponent(n.plan)}`)).text).toContain('Water them on Tuesday.')
      // A stale edit is refused, never written over what is there.
      await expect(asSession('note_write', { path: n.plan, content: 'gone', expectedHash: read.contentHash })).rejects.toThrow(/409|conflict|modified/i)

      // The Mac's own disk moves on meanwhile (an editor there, or a sync): another line, and the same line.
      // (Its files carry the id the Mac gave each note, so the text there is changed, never replaced.)
      expect(onMac(n.plan)).toContain('Water them on Monday.')
      for (const [rel, was, is] of [[n.plan, 'Call the nursery.', 'Call the nursery on Friday.'], [n.menu, `${WORD} soup`, `${WORD} salad`]] as const) {
        fs.writeFileSync(path.join(notesDir(), rel), onMac(rel)!.replace(was, is))
      }
    }, 400_000)

    it(`the Mac is back after being ${way}: every word of both sides is there`, async () => {
      await macReturns(way)
      await macHoldsDevboxAgain()
      await waitFor(() => onMac(n.fresh) !== null, 180_000, 'the new note on the Mac')
      const plan = await waitFor(() => { const t = onMac(n.plan); return t?.includes('Tuesday') ? t : null }, 180_000, 'the edit on the Mac')
      expect(plan).toContain('Call the nursery on Friday.')
      expect(plan).toContain('Prune in the autumn.')
      expect(onMac(n.fresh)).toContain(`Written while the Mac was ${way}.`)
      const both = await waitFor(() => {
        const texts = filesUnder(path.join(notesDir(), 'Garden')).filter((f) => path.basename(f).startsWith(`Menu ${tagOf(way)}`)).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
        return texts.includes(`${WORD} stew`) && texts.includes(`${WORD} salad`) ? texts : null
      }, 180_000, 'both texts of the line both sides changed')
      expect(both).not.toContain('soup for lunch')
      // The Mac answers S again, from its own notes.
      expect((await asSession('note_read', { path: n.plan })).content).toContain('Call the nursery on Friday.')
    }, 500_000)
  }

  it('no note text was ever kept on the dev box', () => {
    expect(filesUnder(world.devbox.dir).filter((f) => fs.readFileSync(f).includes(WORD))).toEqual([])
  })
})
