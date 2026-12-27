import type { Page } from '@playwright/test';

/** The find key, as this engine's machine has it. */
export function findChord(page: Page): Promise<void> {
  return page.evaluate(() => /Mac|iP/.test(navigator.platform))
    .then((apple) => page.keyboard.press(apple ? 'Meta+f' : 'Control+f'));
}
