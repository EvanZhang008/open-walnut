/**
 * The approval card's two quiet lines (web/src/components/approvals/approval-marks.tsx), in the
 * exact words of the design page "card marks": four sentences, each with the condition it shows on.
 * A line shows only when the record carries its fact; the phone's card uses the same words, so a
 * change here must be made there too.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from '../../web/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js';
import type { Approval } from '../../web/src/api/approvals';

const { ASKED_AGAIN_GONE, ASKED_AGAIN_OPEN, ASKED_AGAIN_WORDS, AskedAgainLine, HostWordLine, hostWordText } = await import('../../web/src/components/approvals/approval-marks');

function approval(over: Partial<Approval> = {}, requester: Partial<Approval['requester']> = {}): Approval {
  return {
    id: 'apr-old', what: 'Deploy the preview build', mode: 'tap', status: 'approved',
    createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-01T00:10:00.000Z',
    requester: { host: 'build-box', taskId: 't-1', taskTitle: 'Preview deploy', sessionId: 's-1', ...requester },
    ...over,
  } as Approval;
}

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

describe('the fixed words of the card marks', () => {
  it('are the four sentences of the design, exactly', () => {
    expect(hostWordText('build-box')).toBe('Task name from build-box (not verified by Walnut)');
    expect(ASKED_AGAIN_WORDS).toBe('Asked again while your Mac was away. Your approval did not apply to the new request.');
    expect(ASKED_AGAIN_OPEN).toBe('Open the new request');
    expect(ASKED_AGAIN_GONE).toBe('The new request is no longer waiting.');
  });
});

describe('HostWordLine', () => {
  it('shows only on an ask taken on its host\'s word, naming that host', () => {
    expect(html(createElement(HostWordLine, { a: approval({}, { hostWord: true }), hostName: 'build-box' })))
      .toContain('>Task name from build-box (not verified by Walnut)<');
    expect(html(createElement(HostWordLine, { a: approval(), hostName: 'build-box' }))).toBe('');
  });
});

describe('AskedAgainLine', () => {
  const onOpen = vi.fn();
  it('leads to the new request while it waits', () => {
    const out = html(createElement(AskedAgainLine, { a: approval({ askedAgainAs: 'apr-new' }), waiting: true, onOpen }));
    expect(out).toContain(ASKED_AGAIN_WORDS);
    expect(out).toContain('data-testid="approval-asked-again-open"');
    expect(out).toContain(ASKED_AGAIN_OPEN);
    expect(out).not.toContain(ASKED_AGAIN_GONE);
  });
  it('says the new request waits no more, with no link, once it is gone', () => {
    const out = html(createElement(AskedAgainLine, { a: approval({ askedAgainAs: 'apr-new' }), waiting: false, onOpen }));
    expect(out).toContain(`${ASKED_AGAIN_WORDS} ${ASKED_AGAIN_GONE}`);
    expect(out).not.toContain('approval-asked-again-open');
  });
  it('says the sentence alone while the window has not read what waits (a cold start)', () => {
    const out = html(createElement(AskedAgainLine, { a: approval({ askedAgainAs: 'apr-new' }), waiting: null, onOpen }));
    expect(out).toContain(ASKED_AGAIN_WORDS);
    expect(out).not.toContain(ASKED_AGAIN_GONE);
    expect(out).not.toContain('approval-asked-again-open');
  });
  it('draws nothing on an ask that was not asked again', () => {
    expect(html(createElement(AskedAgainLine, { a: approval(), waiting: true, onOpen }))).toBe('');
  });
});

describe('the word under an answered ask', () => {
  it('says a yes that waits for the Mac has run nothing yet, and only while it waits', async () => {
    const { settledWord } = await import('../../web/src/components/approvals/ApprovalPrompts')
    expect(settledWord(approval({ waitsForMac: true }))).toBe('Approved. It runs when your Mac is back')
    expect(settledWord(approval())).toBe('Approved')
    expect(settledWord(approval({ status: 'denied', waitsForMac: true }))).toBe('Denied')
  })
})
