import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The route line is 12px text. A tone has a fill (--error, --warning, --accent, --success: for a
 * mark or a button face) and a text twin that reads 4.5:1 on the page. The fills measured 3.55:1
 * (red), 2.2:1 (orange) and 4.0:1 (blue) as words (2026-12-09), so no rule of the line may use one
 * as its text colour. A new state that needs a tone takes the twin.
 */
const SHEET = path.resolve(__dirname, '../../web/src/apps/mail/mail-route.css');
const FILL = /var\(--(?:error|warning|accent|success)\)/;

describe('mail route line: words never take a fill colour', () => {
  it('no text colour of the route line is the fill of a tone', () => {
    const css = fs.readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const offenders: string[] = [];
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const declaration of rule[2].split(';')) {
        const [property, ...value] = declaration.split(':');
        if (property.trim() === 'color' && FILL.test(value.join(':'))) offenders.push(`${rule[1].trim()} { ${declaration.trim()} }`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // On a mail row a filled blue dot is the unread dot. A route state in blue is a ring.
  it('no mark of the route line is a filled blue dot', () => {
    const css = fs.readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const offenders = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((rule) => rule[1].includes('.mail-route-mark') && /background(?:-color)?\s*:[^;]*var\(--accent\)/.test(rule[2]))
      .map((rule) => rule[1].trim());
    expect(offenders).toEqual([]);
    expect(css).toMatch(/\.mail-route-mark\[data-route-status='routing'\][^{]*\{ background: none; box-shadow: inset 0 0 0 1\.5px var\(--accent\)/);
  });

  it('the marks still take the fills, so a state keeps its tone', () => {
    const css = fs.readFileSync(SHEET, 'utf8');
    expect(css).toMatch(/\.mail-route-mark\[data-route-status='failed'\] \{ background: var\(--error\)/);
    expect(css).toMatch(/\.mail-route-mark\[data-route-status='unknown'\] \{ background: var\(--warning\)/);
  });
});
