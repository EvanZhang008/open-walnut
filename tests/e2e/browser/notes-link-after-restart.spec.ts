/**
 * A note written while the server was down, and a [[link]] to its title in a page that was open all along.
 *
 * The server's index has rows at its start, so nothing is built, and its scan for changed files runs half
 * a minute later. A link pressed before that opened an empty page for a second note of the same name.
 *
 * Its own servers (plugin-restart-server.ts): the api process is stopped and started again under the page.
 */
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { reservePort } from './fixture-port'

let home = ''
let apiPort = 0
let vitePort = 0
const running = new Map<'api' | 'vite', ChildProcessWithoutNullStreams>()

/** Starts one of the two servers, and returns once it says that it serves. */
async function start(role: 'api' | 'vite'): Promise<void> {
  const child = spawn(bunRuntime(), ['tests/e2e/browser/plugin-restart-server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PW_RESTART_ROLE: role, PW_RESTART_HOME: home, PW_RESTART_API_PORT: String(apiPort), PW_RESTART_VITE_PORT: String(vitePort), PW_SLOW_BOOT_MS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  running.set(role, child)
  const marker = `RESTART_${role.toUpperCase()}_READY`
  await new Promise<void>((resolve, reject) => {
    let seen = ''
    let ready = false
    const read = (chunk: Buffer) => {
      if (ready) return
      seen += String(chunk)
      if (seen.includes(marker)) { ready = true; seen = ''; resolve() }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', (code) => reject(new Error(`${marker}: the server ended (${code})\n${seen.slice(-4_000)}`)))
  })
}

async function stop(role: 'api' | 'vite'): Promise<void> {
  const child = running.get(role)
  running.delete(role)
  if (!child || child.exitCode !== null) return
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGTERM')
  await ended
}

test.beforeAll(async () => {
  test.setTimeout(300_000)
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-notes-restart-'))
  apiPort = await reservePort()
  vitePort = await reservePort()
  await start('api')
  await start('vite')
})
test.afterAll(async () => {
  await stop('vite')
  await stop('api')
  if (home) await fs.rm(home, { recursive: true, force: true })
})

test('a link pressed right after a restart opens the note that came meanwhile, and makes no second one', async ({ page, request }) => {
  test.setTimeout(300_000)
  const api = (p: string) => `http://127.0.0.1:${apiPort}/api/notes-v2${p}`
  const titles = async () => ((await (await request.get(api('/list'))).json()).notes as Array<{ title: string }>).map((n) => n.title)
  expect((await request.put(api('/content/Links.md'), { data: { content: '---\ntitle: Links\n---\nSee [[Rose garden]].\n' } })).ok()).toBe(true)
  await expect.poll(titles).toContain('Links')
  await page.goto(`http://127.0.0.1:${vitePort}/notes?path=Links.md`)
  const editor = page.locator('.notes-editor-pane .notes-editor .tiptap').first()
  const link = editor.locator('.notes-wikilink-ref[data-wikilink-target="Rose garden"]')
  await expect(link).toBeVisible({ timeout: 180_000 })

  await stop('api')
  await fs.mkdir(path.join(home, 'notes', 'plants'), { recursive: true })
  await fs.writeFile(path.join(home, 'notes', 'plants', 'rg-1.md'), '---\nid: n_rose\ntitle: Rose garden\n---\nBy the south wall.\n')
  const listed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/notes-v2/list' && r.ok(), { timeout: 120_000 })
  await start('api')
  await listed // the page is connected again, and has asked for the list by itself
  expect(await titles(), 'the server has yet to find the note').not.toContain('Rose garden')

  await link.click()
  await expect(editor).toContainText('By the south wall.', { timeout: 30_000 })
  expect(new URL(page.url()).searchParams.get('path')).toBe('plants/rg-1.md')
  await expect(fs.access(path.join(home, 'notes', 'Rose garden.md'))).rejects.toThrow()
})
