/**
 * Playwright: pasting rich text into the composer keeps its list structure.
 *
 * The text/plain flavour of a nested numbered list copied from a wiki editor
 * has no markers, no nesting, and blank lines between every block, so the
 * composer rebuilds markdown from the text/html flavour. Prose-only HTML must
 * still go through the browser's native paste so nothing changes for ordinary
 * text.
 */
import { test, expect, type Page } from '@playwright/test';

const WIKI_HTML = `<meta charset='utf-8'><p></p><p>Garden</p>
<ol>
  <li><p>Why beans over peas</p>
    <ol>
      <li><p>The main reasons</p>
        <ol><li><p>Peas are hard to reach</p></li><li><p>Longer harvest</p></li></ol>
      </li>
      <li><p>The downside is watering</p></li>
    </ol>
  </li>
  <li><p>Seed list</p></li>
  <li><p></p></li>
</ol>
<p></p><p>Not this year :</p><ol><li><p>12 pots</p></li></ol>`;

// What the same selection looks like as text/plain: every marker gone.
const WIKI_PLAIN = '\n\nGarden\n\nWhy beans over peas\n\nThe main reasons\n\nPeas are hard to reach\n\nLonger harvest\n\nThe downside is watering\n\nSeed list\n\n\n\nNot this year :\n\n12 pots\n';

const EXPECTED_MD = [
  'Garden',
  '',
  '1. Why beans over peas',
  '   1. The main reasons',
  '      1. Peas are hard to reach',
  '      2. Longer harvest',
  '   2. The downside is watering',
  '2. Seed list',
  '',
  'Not this year :',
  '',
  '1. 12 pots',
].join('\n');

/**
 * Paste through a ClipboardEvent carrying both flavours, exactly what the
 * browser hands the handler on Cmd+V. (Headless Chromium has no system
 * clipboard to press Cmd+V against, so the event is dispatched directly; a
 * synthetic paste has no default action, which is also why the plain-text
 * control below asserts the handler left the event alone.)
 */
async function paste(page: Page, selector: string, flavours: Record<string, string>, withImageFile = false) {
  return page.evaluate(({ selector, flavours, withImageFile }) => {
    const el = document.querySelector(selector) as HTMLTextAreaElement;
    el.focus();
    const dt = new DataTransfer();
    for (const [type, data] of Object.entries(flavours)) dt.setData(type, data);
    // Office also puts a rendered picture of the selection on the clipboard.
    if (withImageFile) dt.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' }));
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return { defaultPrevented: ev.defaultPrevented, value: el.value };
  }, { selector, flavours, withImageFile });
}

/**
 * Home with a composer to paste into. Home opens on the task list with no chat beside it, so
 * the Quick question slot is opened from the side bar when no composer shows: its panel is the
 * regular session composer, the one every paste below goes through.
 */
async function openComposer(page: Page) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const textarea = page.locator('.chat-input-textarea').first();
  if ((await textarea.count()) === 0) {
    await page.getByRole('group', { name: 'Home panels' }).getByRole('button', { name: 'Quick question', exact: true }).click();
  }
  await expect(textarea).toBeVisible({ timeout: 30_000 });
  return textarea;
}

test.describe('Composer: rich paste keeps list structure', () => {
  test('nested numbered list from a wiki editor pastes as markdown, and undo removes it', async ({ page }) => {
    const textarea = await openComposer(page);
    await expect(textarea).toBeVisible();
    await textarea.click();

    const result = await paste(page, '.chat-input-textarea', { 'text/html': WIKI_HTML, 'text/plain': WIKI_PLAIN });
    expect(result.defaultPrevented).toBe(true);
    await expect(textarea).toHaveValue(EXPECTED_MD);
    await page.screenshot({ path: '/tmp/composer-rich-paste/pasted-list.png', clip: { x: 0, y: 0, width: 1280, height: 900 } });

    // Native undo still covers the paste (execCommand path).
    await page.keyboard.press('ControlOrMeta+z');
    await expect(textarea).toHaveValue('');
  });

  test('prose-only HTML is left to the native paste', async ({ page }) => {
    const textarea = await openComposer(page);
    await textarea.click();

    const result = await paste(page, '.chat-input-textarea', {
      'text/html': '<meta charset="utf-8"><p>Just a <b>sentence</b>.</p>',
      'text/plain': 'Just a sentence.',
    });
    expect(result.defaultPrevented).toBe(false);
    expect(result.value).toBe('');
  });

  test('typing after the paste appends at the caret', async ({ page }) => {
    const textarea = await openComposer(page);
    await textarea.click();
    await paste(page, '.chat-input-textarea', { 'text/html': '<ul><li>one</li><li>two</li></ul>', 'text/plain': 'one\ntwo' });
    await expect(textarea).toHaveValue('- one\n- two');
    await page.keyboard.type(' three');
    await expect(textarea).toHaveValue('- one\n- two three');
  });
});

/**
 * Cells copied out of Excel must paste as text, not as a picture: Office puts a
 * rendered picture on the clipboard next to the real HTML, so the sniff for
 * Office HTML must win over the composer's image branch.
 */
test.describe('Composer: Excel cells paste as text, not a picture', () => {
  const EXCEL_HTML = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=Generator content="Microsoft Excel 15">`
    + `<style>.xl65 { mso-number-format:General; }</style></head><body><table>`
    + `<tr><td class=xl65>Plant</td><td class=xl65>Seeds</td></tr><tr><td>bean-row-2</td><td>120</td></tr></table></body></html>`;

  test('an Excel range becomes a markdown table and attaches no image', async ({ page }) => {
    const textarea = await openComposer(page);
    await expect(textarea).toBeVisible();
    await textarea.click();

    const result = await paste(page, '.chat-input-textarea', {
      'text/html': EXCEL_HTML,
      'text/plain': 'Plant\tSeeds\nbean-row-2\t120',
    }, true);
    expect(result.defaultPrevented).toBe(true);
    await expect(textarea).toHaveValue('| Plant | Seeds |\n| --- | --- |\n| bean-row-2 | 120 |');
    await expect(page.locator('.chat-image-preview')).toHaveCount(0);
    await page.screenshot({ path: '/tmp/composer-rich-paste/excel-as-table.png', clip: { x: 0, y: 0, width: 1280, height: 900 } });
  });

  test('a plain screenshot (image only, no Office HTML) still attaches as an image', async ({ page }) => {
    const textarea = await openComposer(page);
    await textarea.click();

    await paste(page, '.chat-input-textarea', {}, true);
    await expect(page.locator('.chat-image-preview')).toHaveCount(1);
    await expect(textarea).toHaveValue('');
  });
});
