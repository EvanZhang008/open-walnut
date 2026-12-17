/**
 * How much compositing memory a long session chat costs in macOS WebKit, and which layers hold it.
 *
 * 2026-12-01: the Mac app's page held 1 GB of graphics as soon as a fresh page process drew Home
 * with three long session columns (about 200 tiles of 4 MB, 800 layers), and 2.9 GB after a
 * reload in the same process. That is several times what the visible area plus WebKit's tile
 * margins should cost. Linux WebKit composites a chat differently (it does not scroll overflow on
 * its own layers), so only macOS WebKit can say which layers hold the memory; this spec runs on
 * GitHub's macOS runners (.github/workflows/webkit-macos-trial.yml) and prints, through the Web
 * Inspector's LayerTree domain, every composited layer: its size, backing memory, the reasons
 * WebKit composites it and the element it belongs to. Report only for now: it fails only when the
 * inspector cannot be read, and its numbers name the layers a fix must reach. It rides
 * code-block-hscroll-overlap.webkit.spec.ts, a spec the macOS trial already runs (the trial's
 * workflow stays as it is), and prints its report as `[chat-layers]` lines in the run's log.
 *
 * Harness: mock-session-harness.ts (mocked history, captured WebSocket; no daemon, no CLI).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { MOCK_SESSION_ID, injectEvent, mockSession, streamTools, waitForStream } from './mock-session-harness';

const TURNS = 40;

/** A reply as Evan's agents write them: prose, a fenced block wider than the column and a wide table. */
function longReply(n: number): string {
  const line = (i: number) => `const row_${n}_${i} = compute(${Array.from({ length: 10 }, (_, k) => `"value-${n}-${i}-${k}"`).join(', ')}); // wider than the column`;
  const code = Array.from({ length: 24 }, (_, i) => line(i)).join('\n');
  const cols = Array.from({ length: 9 }, (_, k) => `Column ${k} heading`);
  const rows = Array.from({ length: 8 }, (_, r) => `| ${cols.map((_, k) => `cell ${n}.${r}.${k} text`).join(' | ')} |`).join('\n');
  return `Reply ${n}: what changed in part ${n} and why.\n\n\`\`\`ts\n${code}\n\`\`\`\n\n| ${cols.join(' | ')} |\n|${' --- |'.repeat(cols.length)}\n${rows}\n\nEnd ${n}.`;
}
const at = (i: number) => new Date(1700000000000 + i * 60_000).toISOString();

interface LayerRow { mem: number; w: number; h: number; reasons: string; node: string }

type Session = { send(method: string, params?: unknown): Promise<any> };
function inspector(page: Page): Session {
  return (page as any)._connection.toImpl(page).delegate._session as Session;
}

async function layerRows(page: Page): Promise<LayerRow[]> {
  const s = inspector(page);
  await s.send('LayerTree.enable').catch(() => {});
  const doc = await s.send('DOM.getDocument');
  const { layers } = await s.send('LayerTree.layersForNode', { nodeId: doc.root.nodeId });
  const rows: LayerRow[] = [];
  for (const l of layers as any[]) {
    const reasons = Object.keys((await s.send('LayerTree.reasonsForCompositingLayer', { layerId: l.layerId }).catch(() => ({}))).compositingReasons ?? {}).join('+') || '?';
    let node = l.pseudoElement ? `::${l.pseudoElement}` : '';
    try {
      const o = await s.send('DOM.resolveNode', { nodeId: l.nodeId });
      const c = await s.send('Runtime.callFunctionOn', { objectId: o.object.objectId, returnByValue: true,
        functionDeclaration: 'function(){return (this.tagName||"#")+"."+String(this.className||"").trim().split(/\\s+/).slice(0,2).join(".")}' });
      node = `${c.result.value}${node}`;
    } catch { /* a node gone */ }
    rows.push({ mem: l.memory ?? 0, w: Math.round(l.bounds.width), h: Math.round(l.bounds.height), reasons, node });
  }
  return rows;
}

const MB = (b: number) => Math.round(b / 104857.6) / 10;

/**
 * What macOS itself charges the page processes, the number the Mac app's watchdog acts on: each
 * WebContent process's footprint and its graphics and WebKit malloc rows, and how many IOSurfaces
 * the browser's UI process maps. The inspector's layer memory leaves out surfaces a layer no longer
 * uses but the UI process still holds (2026-12-01: 358 tiles mapped by the Mac app against 212 the
 * page's layers had). Elsewhere than macOS: 'n/a'.
 */
function processMemory(): string {
  if (process.platform !== 'darwin') return 'n/a';
  const run = (cmd: string, args: string[]) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 30_000 }); } catch { return ''; } };
  const procs = run('ps', ['-ax', '-o', 'pid=', '-o', 'comm=']).split('\n').map((l) => l.trim().split(/\s+(.*)/)).filter((p) => p[1]);
  const parts: string[] = [];
  for (const [pid, comm] of procs) {
    if (/WebContent/.test(comm)) {
      const fp = run('footprint', ['-p', pid]);
      const keep = fp.split('\n').filter((l) => /phys_footprint:|\(graphics\)|WebKit malloc/.test(l)).map((l) => l.trim().replace(/\s+/g, ' '));
      if (keep.length) parts.push(`web ${pid}: ${keep.join(' | ')}`);
    } else if (/Playwright|MiniBrowser|pw_run/.test(comm) && !/Networking|GPU|WebContent/.test(comm)) {
      const n = run('footprint', ['-v', '-p', pid]).split('\n').filter((l) => /IOSurface/.test(l)).length;
      if (n) parts.push(`ui ${pid}: ${n} IOSurfaces`);
    }
  }
  return parts.join('\n  ') || 'none found';
}

async function report(page: Page, label: string, out: Record<string, unknown>, topN = 15) {
  const rows = await layerRows(page);
  const total = rows.reduce((a, r) => a + r.mem, 0);
  const byReason: Record<string, { n: number; mb: number }> = {};
  for (const r of rows) { const k = r.reasons; byReason[k] ??= { n: 0, mb: 0 }; byReason[k].n++; byReason[k].mb += MB(r.mem); }
  const top = [...rows].sort((a, b) => b.mem - a.mem).slice(0, topN).map((r) => `${MB(r.mem)} MB ${r.w}x${r.h} ${r.reasons} ${r.node}`);
  const proc = processMemory();
  const entry = { layers: rows.length, totalMB: MB(total), byReason, top, proc };
  out[label] = entry;
  console.log(`[chat-layers] ${label}: ${rows.length} layers, ${MB(total)} MB\n  ${top.join('\n  ')}\n  by reason ${JSON.stringify(byReason)}\n  ${proc}`);
}

/**
 * The layers an action makes, read every 150 ms while it runs: on Evan's Mac the page's graphics
 * grew about 480 MB an hour of use (2026-12-01, 20:43 to 00:12) while its live layers stayed near
 * 400, and the app process mapped 1,296 surfaces against 85 layers with contents. A layer that is
 * made and torn down leaves its surfaces held by the app (the full-screen sheet, 2026-11-29), so
 * what grows is the count of layers made, not the count alive. Per action: how many layers it made,
 * how many of those are gone again by its end, and their largest backing memory.
 */
async function layerChurn(page: Page, label: string, action: () => Promise<void>, out: Record<string, unknown>) {
  const s = inspector(page);
  await s.send('LayerTree.enable').catch(() => {});
  const snap = async () => {
    const doc = await s.send('DOM.getDocument');
    return (await s.send('LayerTree.layersForNode', { nodeId: doc.root.nodeId })).layers as any[];
  };
  const before = new Set((await snap()).map((l) => l.layerId));
  const made = new Map<string, { mem: number; w: number; h: number; what: string }>();
  let done = false;
  const poll = (async () => {
    while (!done) {
      for (const l of await snap().catch(() => [])) {
        if (before.has(l.layerId)) continue;
        const seen = made.get(l.layerId);
        if (seen) { seen.mem = Math.max(seen.mem, l.memory ?? 0); continue; }
        const reasons = Object.keys((await s.send('LayerTree.reasonsForCompositingLayer', { layerId: l.layerId }).catch(() => ({}))).compositingReasons ?? {}).join('+') || '?';
        let node = l.pseudoElement ? `::${l.pseudoElement}` : '';
        try {
          const o = await s.send('DOM.resolveNode', { nodeId: l.nodeId });
          const c = await s.send('Runtime.callFunctionOn', { objectId: o.object.objectId, returnByValue: true,
            functionDeclaration: 'function(){return (this.tagName||"#")+"."+String(this.className||"").trim().split(/\\s+/).slice(0,2).join(".")}' });
          node = `${c.result.value}${node}`;
        } catch { /* a node gone */ }
        made.set(l.layerId, { mem: l.memory ?? 0, w: Math.round(l.bounds.width), h: Math.round(l.bounds.height), what: `${reasons} ${node}` });
      }
      await page.waitForTimeout(150);
    }
  })();
  await action();
  await page.waitForTimeout(1500);
  done = true;
  await poll;
  const after = new Set((await snap()).map((l) => l.layerId));
  const rows = [...made.entries()].map(([id, r]) => ({ ...r, gone: !after.has(id) }));
  const gone = rows.filter((r) => r.gone);
  const kinds: Record<string, { n: number; mb: number }> = {};
  for (const r of gone) { kinds[r.what] ??= { n: 0, mb: 0 }; kinds[r.what].n++; kinds[r.what].mb = Math.round((kinds[r.what].mb + MB(r.mem)) * 10) / 10; }
  const top = Object.entries(kinds).sort((a, b) => b[1].mb - a[1].mb || b[1].n - a[1].n).slice(0, 8).map(([k, v]) => `${v.n}x ${v.mb} MB ${k}`);
  const entry = { made: rows.length, gone: gone.length, goneMB: MB(gone.reduce((a, r) => a + r.mem, 0)), madeMB: MB(rows.reduce((a, r) => a + r.mem, 0)), top };
  out[label] = entry;
  console.log(`[layer-churn] ${label}: made ${entry.made} layers (${entry.madeMB} MB at their largest), ${entry.gone} gone again (${entry.goneMB} MB)\n  ${top.join('\n  ')}`);
}

/**
 * Registers the report in the spec that calls it (a WebKit spec, at a Retina scale), on macOS only:
 * Linux WebKit composites a chat differently, so its numbers say nothing, and the report's six
 * runs took about 1,100 s of a Linux CI browser leg (2026-12-05) that the leg's timing never budgeted.
 */
export function chatLayerMemoryReport(): void {
  if (process.platform !== 'darwin') return;
  test.describe('chat layer memory report', () => {
    test.use({ deviceScaleFactor: 2 });
    test('a long session chat: its composited layers and their memory', async ({ page, browserName }) => {
  test.setTimeout(300_000);
  expect(browserName).toBe('webkit');
  const msgs: unknown[] = [];
  for (let i = 0; i < TURNS; i++) {
    msgs.push({ role: 'user', text: `Question ${i}: look at part ${i}.`, msgId: `u-${i}`, timestamp: at(i * 2) });
    msgs.push({ role: 'assistant', text: longReply(i), msgId: `a-${i}`, timestamp: at(i * 2 + 1) });
  }
  await mockSession(page, msgs, 'idle');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
  const hist = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`);
  await hist.waitFor({ timeout: 60_000 });
  await page.getByText(`End ${TURNS - 1}.`).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  const out: Record<string, unknown> = {
    geometry: await hist.evaluate((el) => ({ clientWidth: el.clientWidth, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight })),
  };
  await report(page, 'at the end', out);
  // Read back up through the history and return, as a reader does.
  for (let k = 0; k < 30; k++) { await hist.evaluate((el) => { el.scrollTop -= 800; }); await page.waitForTimeout(100); }
  await page.waitForTimeout(1500);
  await report(page, 'scrolled to the top', out);
  for (let k = 0; k < 60; k++) { await hist.evaluate((el) => { el.scrollTop += 800; }); await page.waitForTimeout(100); }
  await page.waitForTimeout(1500);
  await report(page, 'back at the end', out);
  // The glass edges experiment (chat_glass_edges): the panel class it sets.
  await page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`).evaluate((el) => el.classList.add('is-glass-chat'));
  await page.waitForTimeout(1500);
  await report(page, 'glass edges on', out);
  // Working task links, as agents cite tasks: each breathes (working-pulse.css).
  await page.evaluate(() => {
    for (const [i, r] of Array.from(document.querySelectorAll('.session-msg')).entries()) {
      const a = document.createElement('a');
      a.className = 'task-link'; a.dataset.userState = 'working'; a.href = '#'; a.textContent = ` task ${i} `;
      (r.querySelector('p') ?? r).appendChild(a);
    }
  });
  await page.waitForTimeout(1500);
  await report(page, 'with working task links', out);
  // Does the dot breathe in this engine? In WebKit it animates its color; the mask is Blink's alone
  // (working-pulse.css). Shots of one dot in view over a breath and more; one picture alone means it
  // stands still. Linux WebKit and Chromium are judged in working-dots-idle.spec.ts; this is macOS's reading.
  try {
    const box = await page.evaluate(() => {
      for (const a of Array.from(document.querySelectorAll('a.task-link[data-user-state="working"]'))) {
        const r = a.getClientRects()[0];
        if (r && r.top > 0 && r.bottom < innerHeight && document.elementFromPoint(r.left + 3, r.top + r.height / 2) === a) {
          return { x: Math.max(0, Math.floor(r.left) - 2), y: Math.floor(r.top), width: 24, height: Math.ceil(r.height) };
        }
      }
      return null;
    });
    const pictures = new Set<string>();
    for (let i = 0; box && i < 40; i++) {
      pictures.add((await page.screenshot({ clip: box })).toString('base64'));
      await page.waitForTimeout(60);
    }
    out['working link dot pictures'] = box ? pictures.size : 'no dot in view';
    console.log(`[chat-layers] a working link's dot drew ${box ? pictures.size : 'no'} different pictures in 40 shots (1: it stands still)`);
  } catch (e) {
    console.log(`[chat-layers] a working link's dot was not read: ${String(e).slice(0, 160)}`);
  }
  const file = path.join('test-results', 'chat-layer-memory.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(out, null, 2));
  expect(Object.keys(out).length).toBeGreaterThan(4);
});
    // 2026-12-01 on Evan's Mac: Home at 2560x1378 held 1.4 to 1.8 GB of graphics while its
    // scrollers' content added up to 25 to 100 CSS megapixels, and each in-place reload added
    // more (1565 -> 1848 MB). One chat at 1440x900 costs 79 MB (the test above). So this walks
    // what he does that the test above does not: his window size, reading up a long chat with
    // the wheel, moving the window to the laptop screen and back, a visit to Org, and the
    // watchdog's reload in place, three times; each step prints the layers and what macOS charges.
    test('Home at the Mac app window size: resize, a visit to Org and reloads in place', async ({ page, browserName }) => {
      test.setTimeout(600_000);
      expect(browserName).toBe('webkit');
      const msgs: unknown[] = [];
      for (let i = 0; i < 60; i++) {
        msgs.push({ role: 'user', text: `Question ${i}: look at part ${i}.`, msgId: `u-${i}`, timestamp: at(i * 2) });
        msgs.push({ role: 'assistant', text: longReply(i), msgId: `a-${i}`, timestamp: at(i * 2 + 1) });
      }
      await mockSession(page, msgs, 'idle');
      await page.setViewportSize({ width: 2560, height: 1378 });
      await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
      const hist = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`);
      const settled = async () => { await hist.waitFor({ timeout: 60_000 }); await page.getByText('End 59.').waitFor({ timeout: 60_000 }); await page.waitForTimeout(2500); };
      await settled();
      const out: Record<string, unknown> = {};
      await report(page, 'home 2560x1378', out, 6);
      await hist.hover();
      for (let k = 0; k < 60; k++) { await page.mouse.wheel(0, -1200); await page.waitForTimeout(60); }
      for (let k = 0; k < 70; k++) { await page.mouse.wheel(0, 1200); await page.waitForTimeout(60); }
      await page.waitForTimeout(2000);
      await report(page, 'read up and back with the wheel', out, 6);
      await page.setViewportSize({ width: 1312, height: 790 });
      await page.waitForTimeout(2500);
      await report(page, 'window on the laptop screen 1312x790', out, 6);
      await page.setViewportSize({ width: 2560, height: 1378 });
      await page.waitForTimeout(2500);
      await report(page, 'back on the big screen', out, 6);
      await page.getByTestId('sidebar-org').click();
      await page.waitForTimeout(3000);
      await report(page, 'on Org', out, 6);
      await page.getByTestId('sidebar-core-app-home').click();
      await page.waitForTimeout(3000);
      await report(page, 'back on Home', out, 6);
      for (let r = 1; r <= 3; r++) {
        await page.reload();
        await settled();
        await report(page, `reload in place ${r}`, out, 6);
      }
      const file = path.join('test-results', 'home-layer-memory.json');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(out, null, 2));
      expect(Object.keys(out).length).toBe(9);
    });

    test('layers made per action at the Mac app window size: reading, streaming, tools, hover, working links', async ({ page, browserName }) => {
      test.setTimeout(600_000);
      expect(browserName).toBe('webkit');
      const msgs: unknown[] = [];
      for (let i = 0; i < TURNS; i++) {
        msgs.push({ role: 'user', text: `Question ${i}: look at part ${i}.`, msgId: `u-${i}`, timestamp: at(i * 2) });
        msgs.push({ role: 'assistant', text: longReply(i), msgId: `a-${i}`, timestamp: at(i * 2 + 1) });
      }
      await mockSession(page, msgs, 'running');
      await page.setViewportSize({ width: 2560, height: 1378 });
      await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
      const hist = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`);
      await hist.waitFor({ timeout: 60_000 });
      await page.getByText(`End ${TURNS - 1}.`).waitFor({ timeout: 60_000 });
      await waitForStream(page);
      await page.waitForTimeout(2500);
      const out: Record<string, unknown> = {};
      await layerChurn(page, 'read up a long chat and back with the wheel', async () => {
        await hist.hover();
        for (let k = 0; k < 40; k++) { await page.mouse.wheel(0, -1200); await page.waitForTimeout(80); }
        for (let k = 0; k < 50; k++) { await page.mouse.wheel(0, 1200); await page.waitForTimeout(80); }
      }, out);
      await layerChurn(page, 'a reply streams in (prose, a code block, a table)', async () => {
        const parts = ['Streaming reply: checking the parts.\n\n', '```ts\n', ...Array.from({ length: 20 }, (_, i) => `const streamed_${i} = compute("a long argument that is wider than the column ${i}");\n`), '```\n\n',
          '| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n', ...Array.from({ length: 10 }, (_, i) => `| cell ${i} | cell | cell | cell | cell | cell |\n`), '\nDone.'];
        for (const delta of parts) { await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: 'churn-stream' }); await page.waitForTimeout(120); }
      }, out);
      await layerChurn(page, 'ten tool calls run', async () => {
        await streamTools(page, Array.from({ length: 10 }, (_, i) => [`churn-tool-${i}`, `ls -la /tmp/part-${i}`, `file-${i}\n`.repeat(20)] as const));
        await page.waitForTimeout(1000);
      }, out);
      // 2026-12-03 03:52 to 04:04 on Evan's Mac: idle, window shown, two sessions working with up
      // to ten tool dots pulsing at once; graphics 1908 -> 2315 MB and the app's layers 851 -> 1105.
      // Tools that run for a while, several at a time, each with its pulsing dot, then finish.
      await layerChurn(page, 'tools run a while, five at a time', async () => {
        for (let round = 0; round < 4; round++) {
          const ids = Array.from({ length: 5 }, (_, i) => `slow-tool-${round}-${i}`);
          for (const id of ids) await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: id, input: { command: `sleep 5 # ${id}` } });
          await page.waitForTimeout(1500);
          for (const id of ids) await injectEvent(page, 'session:tool-result', { sessionId: MOCK_SESSION_ID, toolUseId: id, result: `done ${id}` });
          await page.waitForTimeout(500);
        }
      }, out);
      // Each turn's end takes the working line (its sweeping band is an animated layer) away,
      // and the next turn's first words bring it back.
      await layerChurn(page, 'turns end and start again, ten times', async () => {
        for (let t = 0; t < 10; t++) {
          await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done' });
          await page.waitForTimeout(400);
          await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: `Turn ${t} starts.`, msgId: `turn-${t}` });
          await page.waitForTimeout(600);
        }
      }, out);
      await layerChurn(page, 'the pointer moves over the chat', async () => {
        const box = await hist.boundingBox();
        if (!box) return;
        for (let k = 0; k < 40; k++) { await page.mouse.move(box.x + 40 + (k % 5) * 200, box.y + 30 + k * (box.height - 60) / 40); await page.waitForTimeout(60); }
      }, out);
      await layerChurn(page, 'cited tasks start working, then stop', async () => {
        await page.evaluate(() => {
          for (const [i, r] of Array.from(document.querySelectorAll('.session-msg')).slice(-12).entries()) {
            const a = document.createElement('a');
            a.className = 'task-link churn-link'; a.dataset.userState = 'working'; a.href = '#'; a.textContent = ` task ${i} `;
            (r.querySelector('p') ?? r).appendChild(a);
          }
        });
        await page.waitForTimeout(2000);
        await page.evaluate(() => { for (const a of Array.from(document.querySelectorAll('a.churn-link'))) (a as HTMLElement).dataset.userState = 'done'; });
      }, out);
      // 2026-12-02, macOS: a streamed reply made and dropped 16 code-block layers (overlap, 9 MB
      // each) in under two seconds, a new <div.md-code> per delta, while the history's message
      // boxes were static; positioned (chat-layer-order.css) it drops none. The same reply
      // with that rule and without it, every run.
      const variants: [string, string][] = [
        ['as shipped', ''],
        ['message boxes static again', '.session-msg, .session-msg .markdown-body, .session-msg-actions, .chat-message, .chat-message .markdown-body { position: static !important; }'],
      ];
      for (const [i, [name, css]] of variants.entries()) {
        await page.evaluate(({ css }) => {
          document.getElementById('churn-variant')?.remove();
          const st = document.createElement('style'); st.id = 'churn-variant'; st.textContent = css; document.head.appendChild(st);
        }, { css });
        await page.waitForTimeout(800);
        await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done' });
        await page.waitForTimeout(800);
        await layerChurn(page, `streamed code block, ${name}`, async () => {
          for (const delta of ['Variant reply.\n\n', '```ts\n', ...Array.from({ length: 20 }, (_, k) => `const v${i}_${k} = compute("a long argument that is wider than the column ${k}");\n`), '```\n\nDone.']) {
            await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: `churn-variant-${i}` });
            await page.waitForTimeout(120);
          }
        }, out);
      }
      const shipped = out['streamed code block, as shipped'] as { goneMB: number };
      const file = path.join('test-results', 'layer-churn.json');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(out, null, 2));
      expect(Object.keys(out).length).toBe(9);
      // The guard: a streamed code block leaves no dropped layers worth a frame's tiles.
      expect(shipped.goneMB, 'MB of layers a streamed code block makes and drops').toBeLessThan(2);
      const working = out['cited tasks start working, then stop'] as { goneMB: number };
      expect(working.goneMB, 'MB of layers cited tasks starting and stopping make and drop').toBeLessThan(2);
    });

    // 2026-12-02 19:03 to 19:06 on Evan's Mac, the build with the rule above: loading one more
    // session's history into Home took the app's layers from 467 to 1205 and the page's graphics
    // from 877 to 1356 MB at 2560x1378, and the memory notice came at 19:20. A positioned message
    // box that lies over an earlier composited layer is an "overlap" layer of its own, its backing
    // drawn again over the history's tiles. Per rule: the layers a long chat keeps (by reason, in
    // paint order up to the first overlap) and what a streamed code block makes and drops, so the
    // report names the composited layer the messages overlap and the cheapest rule that keeps a
    // streamed block from leaving layers behind.
    test('which rule makes a long chat\'s messages overlap layers, at the Mac app window size', async ({ page, browserName }) => {
      test.setTimeout(900_000);
      expect(browserName).toBe('webkit');
      const msgs: unknown[] = [];
      for (let i = 0; i < TURNS; i++) {
        msgs.push({ role: 'user', text: `Question ${i}: look at part ${i}.`, msgId: `u-${i}`, timestamp: at(i * 2) });
        msgs.push({ role: 'assistant', text: longReply(i), msgId: `a-${i}`, timestamp: at(i * 2 + 1) });
      }
      await mockSession(page, msgs, 'running');
      await page.setViewportSize({ width: 2560, height: 1378 });
      await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
      await page.getByText(`End ${TURNS - 1}.`).waitFor({ timeout: 60_000 });
      await waitForStream(page);
      await page.waitForTimeout(2500);
      const rows = await layerRows(page);
      const first = rows.findIndex((r) => r.reasons === 'overlap');
      console.log(`[overlap-order] ${rows.length} layers; up to the first overlap:\n  ${rows.slice(0, Math.max(0, first) + 3).map((r) => `${r.reasons} ${r.node} ${r.w}x${r.h} ${MB(r.mem)} MB`).join('\n  ')}`);
      const out: Record<string, unknown> = {};
      const variants: [string, string][] = [
        ['as shipped', ''],
        ['action strip static', '.session-msg-actions { position: static !important; }'],
        ['markdown body static', '.session-msg .markdown-body { position: static !important; }'],
        ['message contains its paint', '.session-msg { contain: paint; }'],
        ['message isolated', '.session-msg { isolation: isolate; }'],
        ['code and tables do not scroll', '.session-msg pre, .session-msg .md-code, .session-msg table, .session-msg .table-wrap { overflow: visible !important; }'],
        ['no sticky inside messages', '.session-msg * { position: static !important; }'],
        ['all static, scrollers kept', '.session-msg, .session-msg .markdown-body, .session-msg-actions { position: static !important; }'],
      ];
      for (const [i, [name, css]] of variants.entries()) {
        await page.evaluate(({ css }) => {
          document.getElementById('overlap-variant')?.remove();
          const st = document.createElement('style'); st.id = 'overlap-variant'; st.textContent = css; document.head.appendChild(st);
        }, { css });
        await page.waitForTimeout(1500);
        await report(page, `kept, ${name}`, out, 4);
        await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done' });
        await page.waitForTimeout(800);
        await layerChurn(page, `streamed, ${name}`, async () => {
          for (const delta of ['Variant reply.\n\n', '```ts\n', ...Array.from({ length: 20 }, (_, k) => `const o${i}_${k} = compute("a long argument that is wider than the column ${k}");\n`), '```\n\nDone.']) {
            await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: `overlap-variant-${i}` });
            await page.waitForTimeout(120);
          }
        }, out);
      }
      expect(Object.keys(out).length).toBe(variants.length * 2);
    });

    // 2026-12-03 03:52 to 04:04 on Evan's Mac: he was idle with Home shown while agents worked,
    // and the page's graphics grew 400 MB with no session streaming much. Home also lists his
    // tasks under sticky group headers, and each change of a task (its phase, its title) redraws
    // its row. A list of tasks that agents keep changing, and the layers that makes and drops.
    test('Home\'s task list while agents change tasks: layers made and dropped', async ({ page, browserName }) => {
      test.setTimeout(900_000);
      expect(browserName).toBe('webkit');
      const stamp = Date.now().toString(36);
      const ids: string[] = [];
      for (let i = 0; i < 120; i++) {
        const res = await page.request.post('/api/tasks', { data: { title: `Layer list task ${stamp} ${i}`, source: 'local', project: `Layer list ${stamp} ${i % 6}` } });
        expect(res.status()).toBe(201);
        ids.push(((await res.json()) as { task: { id: string } }).task.id);
      }
      try {
        await page.setViewportSize({ width: 2560, height: 1378 });
        await page.goto('/');
        await page.getByText(`Layer list task ${stamp} 0`, { exact: true }).first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(2500);
        const out: Record<string, unknown> = {};
        await report(page, 'home task list kept', out, 8);
        const phases = ['IN_PROGRESS', 'NEED_ACTION', 'IN_PROGRESS', 'WAITING'];
        await layerChurn(page, 'agents change thirty tasks', async () => {
          for (let k = 0; k < 30; k++) {
            await page.request.patch(`/api/tasks/${ids[(k * 7) % ids.length]}`, { data: { phase: phases[k % phases.length] } });
            await page.waitForTimeout(400);
          }
        }, out);
        await layerChurn(page, 'agents rename thirty tasks', async () => {
          for (let k = 0; k < 30; k++) {
            await page.request.patch(`/api/tasks/${ids[(k * 11) % ids.length]}`, { data: { title: `Layer list task ${stamp} ${(k * 11) % ids.length} r${k}` } });
            await page.waitForTimeout(400);
          }
        }, out);
        expect(Object.keys(out).length).toBe(3);
      } finally {
        for (const id of ids) await page.request.delete(`/api/tasks/${id}?force=true`).catch(() => {});
      }
    });

    // Evan's Home has three session columns of about 840 px at 2560x1378, where agents' code lines
    // and tables overflow and each overflowing block is a scroller WebKit composites on its own
    // (overflowScrollingTouch, 21 MB for one block at 2x in an earlier run). One such column, read
    // with the wheel, per rule: the layers it keeps and what reading makes and drops.
    test('one of his Home columns: what code and table scrollers keep and drop', async ({ page, browserName }) => {
      test.setTimeout(900_000);
      expect(browserName).toBe('webkit');
      const msgs: unknown[] = [];
      for (let i = 0; i < TURNS; i++) {
        msgs.push({ role: 'user', text: `Question ${i}: look at part ${i}.`, msgId: `u-${i}`, timestamp: at(i * 2) });
        msgs.push({ role: 'assistant', text: longReply(i), msgId: `a-${i}`, timestamp: at(i * 2 + 1) });
      }
      await mockSession(page, msgs, 'idle');
      await page.setViewportSize({ width: 900, height: 1378 });
      await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
      const hist = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`);
      await page.getByText(`End ${TURNS - 1}.`).waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2500);
      const out: Record<string, unknown> = {};
      const variants: [string, string][] = [
        ['as shipped', ''],
        ['code and tables do not scroll', '.session-msg pre, .session-msg .md-code, .session-msg table, .session-msg .table-wrap { overflow: visible !important; }'],
        ['code wraps', '.session-msg pre, .session-msg pre code { white-space: pre-wrap !important; overflow-wrap: anywhere !important; }'],
      ];
      for (const [name, css] of variants) {
        await page.evaluate(({ css }) => {
          document.getElementById('column-variant')?.remove();
          const st = document.createElement('style'); st.id = 'column-variant'; st.textContent = css; document.head.appendChild(st);
        }, { css });
        await page.waitForTimeout(1500);
        await report(page, `column kept, ${name}`, out, 8);
        await layerChurn(page, `column read with the wheel, ${name}`, async () => {
          await hist.hover();
          for (let k = 0; k < 40; k++) { await page.mouse.wheel(0, -1200); await page.waitForTimeout(80); }
          for (let k = 0; k < 50; k++) { await page.mouse.wheel(0, 1200); await page.waitForTimeout(80); }
        }, out);
      }
      expect(Object.keys(out).length).toBe(variants.length * 2);
    });
  });
}
