/**
 * Each of the four speed budgets (src/core/usage-watch/client-budgets.ts) is measured at its real
 * entry point, and the page reports them: a budget nobody measures would read as "met" by its
 * silence. Fails when a measure is removed, moved off its start or end, or a new budget is added
 * to the table with no measure.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BUDGET_NAMES } from '../../src/core/usage-watch/client-budgets';

const WEB = path.resolve(__dirname, '../../web/src');
const read = (f: string) => fs.readFileSync(path.join(WEB, f), 'utf8');

/** Where each budget starts and ends, and the line that measures it there. */
const WIRING: Record<(typeof BUDGET_NAMES)[number], { file: string; has: RegExp[] }> = {
  // The keydown's own time, ended by the `input` that changed the box.
  key: { file: 'utils/input-latency-monitor.ts', has: [/clientBudgets\(\)\.start\('key', k\.at, keyDetail\(k\)\)\.done\(\)/, /addEventListener\('input', onInput, true\)/, /if \(pendingKey === key\) pendingKey = null/, /e\.isTrusted !== true/] },
  // The Cmd+N keydown's own time, until the composer is focused and on screen.
  // (the check itself, keyboard/new-task-ready.ts, is tested in client-budgets.test.ts)
  newTask: { file: 'keyboard/KeyboardCommandsHost.tsx', has: [/clientBudgets\(\)\.until\('newTask', e\.timeStamp, newTaskComposerReady\(document\.activeElement\)\)/] },
  // The click (beginSessionOpen) to the first painted rows.
  chatOpen: { file: 'utils/session-open-latency.ts', has: [/clientBudgets\(\)\.record\('chatOpen', performance\.now\(\) - attempt\.at\)/] },
  // The same start to the frame that drew the open's full read, after its first content; an open
  // left over the budget is its wait so far. A click's open, and the page's own mount or restore.
  chatCurrent: { file: 'utils/session-open-latency.ts', has: [/\[\[isPersonsOpen\(wait\.entry\) \? 'chatCurrent' : 'chatCurrentMount', ms\]\]/, /counted\.push\(\[person \? 'chatCurrent' : 'chatCurrentMount', waited\]\)/, /clientBudgets\(\)\.afterPaint\(\(at\) => \{/] },
  chatCurrentMount: { file: 'utils/session-open-latency.ts', has: [/'chatCurrent' : 'chatCurrentMount'/, /startAttempt\(sessionId, 'mount'\)/] },
  // An open nothing shows any more (its panel gone once the tick ends) before it was current.
  chatLeft: { file: 'utils/session-open-latency.ts', has: [/person \? \[\['chatLeft', waited\]\] : \[\]/, /if \(wait && !wait\.done\) endLeft\(wait, wait\.firstMs === undefined \? 'before-content' : 'before-current'\)/] },
  // Enter or the click to the server's answer: started in the handler, ended after the RPC answered.
  // The click or key that moved the address to another page, until that page's box is drawn; its
  // stages (from, to, commit, filled) go on the line of a switch over the budget.
  pageSwitch: { file: 'utils/page-switch-latency.ts', has: [/clientBudgets\(\)\.until\('pageSwitch', plan\.at, readyFor\(page\), \{/, /filled: filledFor\(page\)/, /addEventListener\('pointerdown', note, true\)/, /addEventListener\('click', watch, true\)/, /addEventListener\('popstate'/] },
  // Every trusted click, from its own time: its first frame drawn (recorded with its parts, which
  // client-budgets.ts recordClick files under `click`), then its work settled.
  click: { file: 'utils/click-latency.ts', has: [/document\.addEventListener\('click', \(e\) => c\.onClick\(e\), true\)/, /m\.paintMs = painted - m\.t0;\n\s*m\.parts = clickParts\([^\n]*\);\n\s*deps\.recordClick\(m\.paintMs, m\.parts\)/, /const t0 = inputPressedAt\(e, now\)/] },
  clickSettled: { file: 'utils/click-latency.ts', has: [/deps\.record\('clickSettled', settledMs\)/] },
  // A box the reader's wheel moved, from the wheel's own time until its frames show it still.
  scroll: { file: 'utils/scroll-latency.ts', has: [/addEventListener\('wheel', [^\n]*s\.onWheel\(e\.target as Node, inputPressedAt\(e\)\)[^\n]*, on\)/, /addEventListener\('scroll', [^\n]*s\.onScroll\(e\.target as Element\)[^\n]*, on\)/, /record: \(sample\) => clientBudgets\(\)\.recordScroll\(sample\)/] },
  send: { file: 'hooks/useSessionSend.ts', has: [/clientBudgets\(\)\.start\('send', eventStart\(\)\)/, /await sendSessionMessage\([^\n]*\n\s*acked\?\.mark\('rpc'\);\n\s*(\/\/[^\n]*\n\s*)?acked\?\.done\(\)/] },
};

describe('the speed budgets are wired', () => {
  it('every budget in the table has its measure', () => {
    expect(Object.keys(WIRING).sort()).toEqual([...BUDGET_NAMES].sort());
  });

  for (const name of BUDGET_NAMES) {
    it(`${name} is measured at its start and end`, () => {
      const { file, has } = WIRING[name];
      const src = read(file);
      for (const re of has) expect(src, `${file} should match ${re}`).toMatch(re);
    });
  }

  it('both session sends (plain and interrupt) end at their answer', () => {
    const src = read('hooks/useSessionSend.ts');
    expect(src.match(/clientBudgets\(\)\.start\('send'/g)?.length).toBe(2);
    expect(src.match(/acked\?\.done\(\)/g)?.length).toBe(2);
    // Each times its own message from the commit that holds it, not from the state set before it.
    // Only for a caller known to draw it (tests/web/queue-read-once.test.ts).
    expect(src.match(/if \(acked && \(autoResend \|\| inChat\)\) ownWords\.current\.set\(tempId, acked\);/g)?.length).toBe(1);
    expect(src.match(/if \(acked && autoResend\) ownWords\.current\.set\(tempId, acked\);[^\n]*\n\s*setOptimisticMsgs\(/g)?.length).toBe(1);
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{[^}]*for \(const \{ queueId \} of optimisticMsgs\) \{\s*ownWords\.current\.get\(queueId\)\?\.drew\('ownWords'\);/);
  });

  it('an open is current at the commit of its full read: each read is bound when sent, and every answer waits for its commit', () => {
    const hook = read('hooks/useSessionHistory.ts');
    const answers = [...hook.matchAll(/\bcurrent(?:\.held)?\((?:rowsChange|change\b|\{)[^;]*;/g)].map((m) => m[0]);
    // Four that kept the rows they had, and the two of landed(): a read from the host, and one from
    // a page held before the click. Both of the hook's whole reads end in landed().
    expect(answers.length).toBe(6);
    expect(hook.match(/\blanded\(current, result, before, folded\);/g)?.length).toBe(2);
    expect(hook).toMatch(/const change = rowsChange\(before, folded\.messages, 'current'\);/);
    // A held page's repair is drawn when its commit is, like any answer.
    expect(hook).toMatch(/heldPageRef\.current\?\.read\(changed, afterRowsCommit\)/);
    for (const call of answers) expect(call, call).toMatch(/, afterRowsCommit\);$/);
    expect(hook).not.toMatch(/const current = sessionOpenCurrentRecorder\(sessionId\)/);
    expect(hook.match(/const current = sentFor\(\);/g)?.length).toBe(2);
    expect(hook).toMatch(/useLayoutEffect\(\(\) => \{\s*committedRowsRef\.current = messagesRef\.current;[\s\S]{0,200}\}, \[messages\]\);/);
    // The load's two cleanups, and the network load giving way to IndexedDB's copy (dropped then).
    expect(hook.match(/dropRecorders\(\);/g)?.length).toBe(3);
    expect(hook).toMatch(/networkDropped = true;\n(?:\s*\/\/[^\n]*\n)*\s*dropRecorders\(\);/);
  });

  it("an open is current when its chat's rows stop changing: the history view says so in its commits", () => {
    const view = read('components/sessions/SessionChatHistory.tsx');
    expect(view).toMatch(/const rowsSettled = !loading && !phase2Pending && \(heldRows <= 0 \|\| olderWanted === false\) && !writtenUnread\.current;/);
    // Each view for itself, where it draws (a panel's reader pane is a second view of its chat).
    expect(view).toMatch(/useLayoutEffect\(\(\) => \{ noteSessionRowsSettled\(sessionId, rowsView, rowsSettled, containerRef\.current\); \}, \[sessionId, rowsView, rowsSettled\]\);/);
    expect(view).toMatch(/useLayoutEffect\(\(\) => \(\) => \{ noteSessionRowsSettled\(sessionId, rowsView, null\); \}, \[sessionId, rowsView\]\);/);
    // An open starts at the person's own click or key (it may have waited for the page).
    expect(read('utils/session-open-latency.ts')).toMatch(/const at = eventStart\(OPENING_EVENTS\);/);
    // An open left for another page is timed to that moment: the panel tells the measure its page.
    expect(read('components/sessions/SessionPanel.tsx')).toMatch(/observeSessionOpen\(panel, sessionId, \(\) => openEngineRef\.current \?\? 'unknown', firstMount, shownSignal\)/);
  });

  it('the page reports them: boot starts the reporter with the logger as its sender', () => {
    expect(read('main.tsx')).toMatch(/initClickLatency\(\);/);
    expect(read('main.tsx')).toMatch(/initScrollLatency\(\);/);
    expect(read('main.tsx')).toMatch(/initClientBudgets\(\(budgets, how\) => sendBrowserReport\(\{ entries: \[\], budgets: \{ \.\.\.budgets, \.\.\.browserLogIdentity\(\) \} \}, how\)\)/);
    const reporter = read('utils/client-budgets.ts');
    expect(reporter).toMatch(/setInterval\(\(\) => b\.flush\('live'\), FLUSH_MS\)/);
    // What still waits is counted first (a slow open left by a reload), then the last report goes.
    expect(reporter).toMatch(/addEventListener\('pagehide', \(\) => \{\s*for \(const then of lastWords\)[^\n]*\n\s*b\.flush\('beacon'\);/);
    expect(reporter).toMatch(/const FLUSH_MS = 60_000/);
  });

  it('the server takes the report on both paths and logs it', () => {
    const route = fs.readFileSync(path.resolve(__dirname, '../../src/web/routes/browser-logs.ts'), 'utf8');
    expect(route.match(/writeBudgets\((data\.budgets|budgets), /g)?.length).toBe(2);
    expect(route).toMatch(/log\.browser\.info\('client budgets'/);
  });

  it('the message box counts its draws: a key held in its handlers says whether the box or the panel drew', () => {
    expect(read('components/chat/ChatInput.tsx')).toMatch(/^function ChatInputBody\([^\n]*\{\n\s*countRender\('ChatInput'\);/m);
  });
});
