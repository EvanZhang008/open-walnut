/**
 * A reader who stopped in a session chat and touches nothing keeps the line in view at the same place on the screen in
 * every painted frame, whatever comes in: saving a turn's rows can change heights above that line, and new content must
 * not disturb reading. Every kind of update a running turn sends is played while the reader stands in the middle of the
 * chat, then a scroll no part of the page owns: a writer added later is held to the same rule in one place
 * (web/src/utils/still-watch.ts `far`), so it needs no entry here.
 *
 * And what must move still does: following the newest message, older rows drawn above, and a jump the reader makes.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createEnvelopeKit } from '../../../src/core/peers/envelope-kit'
import { MOCK_SESSION_ID as SID, injectEvent, mockSession, open, streamTools, waitForStream, waitForWs } from './mock-session-harness'
import { at, pinExperiment } from './chat-late-growth-helpers'

type Row = Record<string, unknown>
const kit = createEnvelopeKit()
const para = (k: string, n: number) => Array.from({ length: n }, (_, i) => `RS ${k}.${i} the seedlings are up and the netting holds against the birds until the end of the month, so nothing moves before then.`).join('\n\n')
let n = 0
const ask = (): Row => ({ role: 'user', text: `RS_ASK ${++n} which bed is next?`, msgId: `u${n}`, timestamp: at(n) })
const said = (len: number): Row => ({ role: 'assistant', text: para(`t${++n}`, len), msgId: `a${n}`, timestamp: at(n) })
const call = (): Row => ({ role: 'assistant', text: '', msgId: `c${++n}`, timestamp: at(n), tools: [{ name: 'Bash', toolUseId: `toolu_rs_${n}`, input: { command: `echo ${n}` }, result: `out ${n}` }] })
const note = (): Row => ({ role: 'user', msgId: `n${++n}`, timestamp: at(n), text: kit.buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', 'about-task': 'abcd1234', outcome: 'status', title: `RS note ${n}` }, body: para(`n${n}`, 3) }) })
const ack = (): Row => ({ role: 'assistant', msgId: `k${++n}`, timestamp: at(n), text: '<walnut-turn status="agent-ack"/>' })

async function stream(page: Page, r: Row) {
  for (const t of (r.tools ?? []) as { toolUseId: string; input: { command: string }; result: string }[]) await streamTools(page, [[t.toolUseId, t.input.command, t.result, r.msgId as string]])
  if (r.text) await injectEvent(page, 'session:text-delta', { sessionId: SID, delta: r.text, msgId: r.msgId })
}
const saved = (page: Page) => injectEvent(page, 'session:batch-completed', { sessionId: SID, count: 1 })

/**
 * Watches the line at the middle of the chat in every frame, from now on: where it stood, and the farthest it was painted
 * from there. Read where a frame ends (a ResizeObserver made last, told of a speck that changes size every frame), after
 * the chat's own observers: a frame callback runs before them and sees what they put back before it is painted.
 */
const watch = (hist: Locator) => hist.evaluate((b) => {
  const w = window as unknown as { __rs?: { frames: number; far: number; line: string; stop: boolean } }
  if (w.__rs) w.__rs.stop = true
  const r = b.getBoundingClientRect()
  const line = [...b.querySelectorAll('p')].find((p) => p.getBoundingClientRect().bottom > r.top + r.height / 2)!
  const words = line.textContent!, stood = line.getBoundingClientRect().top
  const s = w.__rs = { frames: 0, far: 0, line: words.slice(0, 12), stop: false }
  const speck = document.body.appendChild(document.createElement('i'))
  speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden'
  const look = () => {
    if (s.stop) { ro.disconnect(); speck.remove(); return }
    s.frames++
    const p = line.isConnected ? line : [...b.querySelectorAll('p')].find((x) => x.textContent === words)
    const by = p ? p.getBoundingClientRect().top - stood : 9999
    if (Math.abs(by) > Math.abs(s.far)) s.far = by
    requestAnimationFrame(() => { speck.style.width = `${1 + (s.frames % 2)}px` })
  }
  const ro = new ResizeObserver(look)
  ro.observe(speck)
})
const seen = (page: Page) => page.evaluate(() => { const s = (window as unknown as { __rs: { frames: number; far: number } }).__rs; return { frames: s.frames, far: Math.round(s.far) } })
/** After `frames` more frames, the line was painted nowhere else. */
async function stood(page: Page, what: string, frames = 60) {
  const from = (await seen(page)).frames
  await expect.poll(async () => (await seen(page)).frames, { timeout: 60_000 }).toBeGreaterThan(from + frames)
  expect(Math.abs((await seen(page)).far), `${what}: the line he reads was painted elsewhere (px)`).toBeLessThanOrEqual(1)
}

const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => { let k = 60; const on = () => { if (k-- > 0) requestAnimationFrame(on); else done() }; on() }))

/** The box stands where his last wheel took it, at the size it will have: a wheel is heard some frames after it is sent. */
const still = (hist: Locator) => hist.evaluate((b) => new Promise<void>((done) => {
  let was = '', same = 0
  const look = () => {
    const now = `${b.scrollTop} ${b.clientHeight} ${b.scrollHeight}`
    same = now === was ? same + 1 : 0
    was = now
    if (same >= 20) done(); else requestAnimationFrame(look)
  }
  look()
}))

async function reading(page: Page) {
  test.setTimeout(240_000)
  await pinExperiment(page, true, { chat_render_window_bound: true })
  const rows: Row[] = []
  for (let t = 0; t < 10; t++) rows.push(ask(), call(), said(7), note(), call(), ack())
  rows.push(ask())
  await mockSession(page, rows, 'running')
  const hist = await open(page)
  await waitForWs(page)
  await waitForStream(page)
  await expect(hist).toContainText('RS_ASK', { timeout: 60_000 })
  const b = (await hist.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  const fromEnd = () => hist.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)
  await still(hist)
  await expect.poll(async () => { await page.mouse.wheel(0, -500); await still(hist); return fromEnd() }, { timeout: 30_000 }).toBeGreaterThan(2200)
  // The middle of the chat stands on the fifth line of a message: what lands at that message's top lands above his line.
  await hist.evaluate((b) => {
    const mid = b.getBoundingClientRect().top + b.clientHeight / 2
    const off = (p: Element) => p.getBoundingClientRect().top + 8 - mid
    const line = [...b.querySelectorAll('p')].filter((p) => /^RS t\d+\.4 /.test(p.textContent ?? '')).sort((x, y) => Math.abs(off(x)) - Math.abs(off(y)))[0]!
    b.dispatchEvent(new Event('walnut:reader-scroll'))
    b.scrollTop += off(line)
  })
  // Not at the very top of the chat, where what comes over it pushes the rows down: they are never covered.
  expect(await hist.evaluate((b) => b.scrollTop), 'he reads mid chat').toBeGreaterThan(0)
  // His last input is over: from here on nothing on the page is his doing (still-watch.ts ACT_MS).
  await page.evaluate(() => new Promise((done) => setTimeout(done, 3800)))
  await watch(hist)
  return { hist, rows, fromEnd }
}

test('he reads mid chat: no update of a running turn moves the line he looks at, in any frame', async ({ page }) => {
  const { rows } = await reading(page)
  const live: Row[] = []
  const go = async (r: Row) => { live.push(r); await stream(page, r) }
  await go(call()); await go(said(3)); await stood(page, 'a call and words stream in')
  rows.push(...live.splice(0)); await saved(page); await stood(page, 'the rows are saved mid turn')
  await go(call()); await go(call()); rows.push(live.shift()!); await saved(page); await stood(page, 'a part of the rows is saved')
  await go(said(5)); rows.push(...live.splice(0)); await injectEvent(page, 'session:result', { sessionId: SID, result: 'done', isError: false }); await saved(page); await stood(page, 'the turn ends')
  rows.push(note()); await saved(page); await go(call()); await go(ack()); rows.push(...live.splice(0)); await injectEvent(page, 'session:result', { sessionId: SID, result: 'done', isError: false }); await saved(page); await stood(page, 'a quiet turn of another task')
})

// Words a session says on the way to a call go into the turn's one fold once more comes after them. They must not fold while the reader looks at them.
for (const kept of ['still streaming', 'saved'] as const) {
  test(`he reads the running turn's own short words, ${kept}: what comes after them folds nothing he looks at`, async ({ page }) => {
    const { hist, rows } = await reading(page)
    const go = async (r: Row) => { live.push(r); await stream(page, r) }, live: Row[] = []
    const save = async () => { rows.push(...live.splice(0)); await saved(page) }
    // Room under the end, so the newest words can stand at the middle of his view.
    await hist.evaluate((b) => { (b.lastElementChild as HTMLElement).style.marginBottom = '900px' })
    const words: Row = { role: 'assistant', msgId: `a${++n}`, timestamp: at(n), text: `RS short ${n}, five steps wide with the edge.\n\nThe edge takes half a step on both sides ${n}.` }
    const last = `on both sides ${n}`
    await go(call()); await go(words)
    if (kept === 'saved') await save()
    await expect(hist).toContainText(last)
    const line = hist.locator('p', { hasText: last })
    await line.evaluate((p) => { const b = p.closest('.session-history')!; b.dispatchEvent(new Event('walnut:reader-scroll')); b.scrollTop += p.getBoundingClientRect().top + 8 - b.getBoundingClientRect().top - b.clientHeight / 2 })
    await page.evaluate(() => new Promise((done) => setTimeout(done, 3800)))
    await watch(hist)
    expect(await page.evaluate(() => (window as unknown as { __rs: { line: string } }).__rs.line), 'he reads them').toBe('The edge tak')
    // The call of their own message: saved, the two are one row.
    const step = { ...call(), msgId: words.msgId }
    await stream(page, step)
    if (live.length) live[live.length - 1] = { ...words, tools: step.tools }
    else rows[rows.length - 1] = { ...words, tools: step.tools }
    await stood(page, 'a step comes after them')
    await go(said(6)); await stood(page, 'the next answer comes')
    await save(); await stood(page, 'it is saved')
    rows.push(note()); await saved(page); await go(call()); await stood(page, 'a message comes in and the turn goes on')
    await go(said(5)); await save(); await injectEvent(page, 'session:result', { sessionId: SID, result: 'done', isError: false }); await saved(page); await stood(page, 'the turn ends')
    await expect(line).toBeVisible()
  })
}

test('he reads mid chat: a row above him that grows, shrinks or goes, and a scroll no part owns, leave his line', async ({ page }) => {
  const { hist } = await reading(page)
  await hist.evaluate((b) => { (b.children[2] as HTMLElement).style.paddingBottom = '240px' }); await stood(page, 'a row above grows')
  await hist.evaluate((b) => { (b.children[2] as HTMLElement).style.paddingBottom = '' }); await stood(page, 'and shrinks')
  // A row above the line can grow in the same frame a strip leaves the top of the chat: the line must hold through both changes at once.
  await hist.evaluate((b) => { b.before(Object.assign(document.createElement('div'), { id: 'strip', style: 'height:36px;flex:none' })) }); await stood(page, 'a strip comes over the chat')
  await hist.evaluate((b) => { document.getElementById('strip')!.remove(); (b.children[2] as HTMLElement).style.paddingBottom = '259px' }); await stood(page, 'the strip goes as a row above grows')
  await hist.evaluate((b) => { b.after(Object.assign(document.createElement('div'), { id: 'strip', style: 'height:40px;flex:none' })); (b.children[2] as HTMLElement).style.paddingBottom = '' }); await stood(page, 'the chat gets shorter as a row above shrinks')
  await hist.evaluate(() => document.getElementById('strip')!.remove()); await stood(page, 'and taller again')
  // The same with the row in his view, under the line at the top edge: that line stands, and his alone would go.
  const inView = (px: string, strip: boolean) => hist.evaluate((b, { px, strip }) => {
    const r = b.getBoundingClientRect(), had = b.querySelector<HTMLElement>('[data-grew]')
    const row = had ?? [...b.children].filter((x) => x.getBoundingClientRect().height > 0 && x.getBoundingClientRect().bottom < r.top + r.height / 2).pop() as HTMLElement
    row.dataset.grew = ''
    row.style.paddingBottom = px
    if (strip) b.before(Object.assign(document.createElement('div'), { id: 'strip', style: 'height:36px;flex:none' }))
    else document.getElementById('strip')?.remove()
  }, { px, strip })
  await inView('150px', true); await stood(page, 'a row in his view grows as a strip comes')
  await inView('', false); await stood(page, 'it shrinks as the strip goes')
  await inView('150px', false); await stood(page, 'it grows alone')
  await inView('', true); await stood(page, 'it shrinks as a strip comes')
  await inView('150px', false); await stood(page, 'it grows as the strip goes')
  await inView('', false); await stood(page, 'and shrinks')
  // A banner over all of Walnut (an update to install) pushes the whole chat down by its height, and back up as it goes.
  await page.evaluate(() => {
    const root = document.getElementById('root')!, app = root.firstElementChild as HTMLElement
    document.body.style.cssText += ';display:flex;flex-direction:column;height:100vh'
    root.style.cssText += ';flex:1;min-height:0;height:auto;overflow:hidden'
    app.style.height = '100%'
  })
  await frames(page); await watch(hist)
  const top = () => hist.evaluate((b) => Math.round(b.getBoundingClientRect().top)), was = await top()
  await page.evaluate(() => { document.getElementById('root')!.before(Object.assign(document.createElement('div'), { id: 'banner', style: 'height:41px;flex:none' })) }); await stood(page, 'a banner comes over all of Walnut')
  expect(await top(), 'the chat itself went down').toBe(was + 41)
  await inView('150px', false); await stood(page, 'a row grows under it')
  await page.evaluate(() => document.getElementById('banner')!.remove()); await stood(page, 'the banner goes')
  await inView('', false); await stood(page, 'and the row shrinks')
  await hist.evaluate((b) => {
    const mid = b.getBoundingClientRect().top + b.clientHeight / 2
    const line = [...b.querySelectorAll('p')].find((p) => p.getBoundingClientRect().bottom > mid)!
    line.parentElement!.prepend(Object.assign(document.createElement('div'), { style: 'height:300px' }))
  }); await stood(page, 'a picture lands in the message he reads, above his line')
  await hist.evaluate((b) => { b.scrollTop -= 1700 }); await stood(page, 'a writer nobody listed scrolls up')
  await hist.evaluate((b) => { b.scrollTop = b.scrollHeight }); await stood(page, 'and one to the end')
  // He types on as he reads: a letter in the composer takes no hold away.
  await page.locator('.main-page-session-column textarea').first().focus()
  await page.evaluate(() => new Promise((done) => setTimeout(done, 3800)))
  await watch(hist)
  await page.keyboard.press('a')
  await page.evaluate(() => new Promise((done) => setTimeout(done, 900)))
  await hist.evaluate((b) => { b.scrollTop -= 1700 }); await stood(page, 'a writer while he types')
})

test('a press beside the chat that sends it off and back is said in the page log, with what wrote it', async ({ page }) => {
  const { hist } = await reading(page)
  const said: string[] = []
  page.on('console', (m) => { if (m.text().includes('what his press moved')) void m.args().at(-1)!.jsonValue().then((v) => said.push(JSON.stringify(v))) })
  await page.locator('.main-page-session-column textarea').first().click()
  await hist.evaluate(async (b) => {
    const frame = () => new Promise((r) => requestAnimationFrame(r)), was = b.scrollTop
    // Brought into view by its element, as a jump of the page does (scroll-jump.ts): no scrollTop is written on the way there.
    // A page of it further down: the first line may stand a few px off, which is no flash to say, and at the end he would follow it.
    const top = b.getBoundingClientRect().top, far = [...b.querySelectorAll('p')].find((p) => p.getBoundingClientRect().top - top > 900)!
    far.dispatchEvent(new Event('walnut-scroll-jump', { bubbles: true })); far.scrollIntoView()
    await frame(); await frame(); await frame(); b.scrollTop = was
  })
  await expect.poll(() => said.join('\n'), { timeout: 20_000 }).toMatch(/"outside":true/)
  expect(said.join('\n')).toMatch(/"flashed":-?\d{3,}/)
  expect(said.join('\n')).toMatch(/to p\./)
})

test('what must move still moves: his wheel, and the newest message once he is back at the end', async ({ page }) => {
  const { hist, rows, fromEnd } = await reading(page)
  // A find or a jump whose rows came slowly says so first, and lands however late.
  const first = await fromEnd()
  await hist.evaluate((b) => { b.dispatchEvent(new Event('walnut:reader-scroll')); b.scrollTop += 400 })
  const was = await fromEnd()
  expect(was).toBeLessThan(first - 390)
  await page.mouse.wheel(0, 300)
  await expect.poll(fromEnd).toBeLessThan(was - 200)
  await expect.poll(async () => { await page.mouse.wheel(0, 1500); return fromEnd() }, { timeout: 30_000 }).toBeLessThan(3)
  const r = said(6)
  await stream(page, r); rows.push(r); await saved(page)
  await expect(hist).toContainText(`RS t${n}.5`)
  await expect.poll(fromEnd, { timeout: 20_000 }).toBeLessThan(3)
})

// Measuring the composer after each deleted letter can set it to one line for a moment: that must not leave the chat off its end.
test('he stands at the end and takes back a long draft, letter by letter: the newest line stays at the end', async ({ page }) => {
  const { hist, fromEnd } = await reading(page)
  await expect.poll(async () => { await page.mouse.wheel(0, 1500); return fromEnd() }, { timeout: 30_000 }).toBeLessThan(3)
  const field = page.locator('.main-page-session-column .chat-input-textarea').last()
  await field.click()
  // Four lines or so with no break of his: each letter less may take one away, so the box is measured again.
  await page.keyboard.insertText('the seedlings are up and the netting holds against the birds, '.repeat(6))
  await expect.poll(fromEnd).toBeLessThan(3)
  await hist.evaluate((b) => {
    const w = window as unknown as { __off: number }
    w.__off = 0
    const look = () => { w.__off = Math.max(w.__off, b.scrollHeight - b.scrollTop - b.clientHeight); requestAnimationFrame(look) }
    requestAnimationFrame(look)
  })
  for (let i = 0; i < 12; i++) await page.keyboard.press('Backspace', { delay: 30 })
  await frames(page)
  expect(await page.evaluate(() => (window as unknown as { __off: number }).__off), 'the farthest the chat stood from its end (px)').toBeLessThanOrEqual(3)
})

test('following the newest message, the view stands at the end in every painted frame as the chat gets another width', async ({ page }) => {
  test.setTimeout(240_000)
  await pinExperiment(page, true, { chat_render_window_bound: true })
  const rows: Row[] = []
  for (let t = 0; t < 20; t++) { rows.push(ask()); for (let k = 0; k < 4; k++) rows.push(call(), said(3)) }
  rows.push(ask())
  await mockSession(page, rows, 'running')
  const hist = await open(page)
  await waitForWs(page)
  await waitForStream(page)
  await expect(hist).toContainText('RS_ASK', { timeout: 60_000 })
  for (let k = 0; k < 10; k++) { await stream(page, call()); await stream(page, said(3)) }
  const gap = () => hist.evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)
  await expect.poll(gap, { timeout: 30_000 }).toBeLessThanOrEqual(2)
  await frames(page)
  // How far from the end the chat was painted, in every frame (see `watch`: read after the chat's own observers).
  await hist.evaluate((b) => {
    const s = (window as unknown as { __end: { far: number } }).__end = { far: 0 }
    const speck = document.body.appendChild(document.createElement('i'))
    speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden'
    let k = 0
    new ResizeObserver(() => {
      s.far = Math.max(s.far, Math.round(b.scrollHeight - b.scrollTop - b.clientHeight))
      requestAnimationFrame(() => { speck.style.width = `${1 + (++k % 2)}px` })
    }).observe(speck)
  })
  const step = async (what: string, act: () => Promise<unknown>) => {
    await act()
    await frames(page)
    const far = await page.evaluate(() => { const s = (window as unknown as { __end: { far: number } }).__end, is = s.far; s.far = 0; return is })
    expect.soft(far, `${what}: painted this far above the newest message (px)`).toBeLessThanOrEqual(2)
    expect.soft(await gap(), `${what}: and stands there after it`).toBeLessThanOrEqual(2)
  }
  const width = (w: string) => hist.evaluate((b, w) => { b.style.width = w; }, w)
  const wide = await hist.evaluate((b) => b.clientWidth)
  for (const round of [1, 2, 3]) {
    await step(`narrower, ${round}`, () => width(`${Math.round(wide * 0.6)}px`))
    expect(await hist.evaluate((b) => b.clientWidth), 'the chat is narrower').toBeLessThan(wide * 0.7)
    await step(`wider, ${round}`, () => width(''))
  }
  // A press in the chat (a link that opens beside it) just before the rows wrap anew is no leaving of the end.
  const press = async () => { const b = (await hist.boundingBox())!; await page.mouse.click(b.x + 40, b.y + b.height / 2) }
  await step('wider and narrower right after a press', async () => { await width(`${Math.round(wide * 0.6)}px`); await frames(page); await press(); await width(''); await frames(page); await press(); await width(`${Math.round(wide * 0.5)}px`) })
  await step('back', () => width(''))
  // The same with both widths in one task, the first laid out: what full screen with a view beside the chat does.
  await step('wide for a moment, then narrower, right after a press', async () => {
    await width(`${Math.round(wide * 0.6)}px`); await frames(page); await press()
    await hist.evaluate((b, w) => { b.style.width = ''; void b.scrollHeight; b.style.width = w }, `${Math.round(wide * 0.5)}px`)
  })
  await step('back again', () => width(''))
  await injectEvent(page, 'session:text-delta', { sessionId: SID, delta: 'RS_LINK the plan is in /tmp/rs-plan/notes.md now.', msgId: 'rs-link' })
  await expect.poll(gap, { timeout: 30_000 }).toBeLessThanOrEqual(2)
  await frames(page)
  await page.evaluate(() => { (window as unknown as { __end: { far: number } }).__end.far = 0 })
  await step('a file link in the chat opens beside it', () => hist.locator('a.file-link').last().click())
  const files = page.locator('.main-page-session-column').getByRole('button', { name: 'Files', exact: true })
  await step('Files goes to its root', () => files.first().click())
  await step('Files closes', () => files.first().click())
  await stream(page, said(3))
  await expect.poll(gap, { timeout: 30_000 }).toBeLessThanOrEqual(2)
})
