/**
 * Acknowledge on a decision goes as one fixed sentence, which the server knows letter for letter (src/core/org/decision-ack.ts).
 * The phone holds its own copy (OrgDecisionAck.swift): one other letter and his press reads as words he wrote.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../..');
const server = join(root, 'src/core/org/decision-ack.ts');
const phone = readFileSync(join(root, 'ios-native/Walnut/Views/Org/OrgDecisionAck.swift'), 'utf8');
const literal = (source: string, name: string, quote: string): string | undefined => source.match(new RegExp(`${name} = ${quote}([^${quote}]+)${quote}`))?.[1];

describe('the phone acknowledges a decision in the server\'s words', () => {
  // The server's side lands on its own: until then there is nothing to compare with.
  it.skipIf(!existsSync(server))('the sentence it sends, and the one a letter shows for it', () => {
    const source = readFileSync(server, 'utf8');
    for (const [name, his] of [['DECISION_ACK_TEXT', 'text'], ['DECISION_ACK_OUTCOME', 'outcome']] as const) {
      const sent = literal(phone, `static let ${his}`, '"');
      expect(sent, his).toBeTruthy();
      expect(sent, his).toBe(literal(source, name, "'"));
    }
  });

  // The second tap of a double tap lands on the Undo that came where the key stood (OrgAckStay.undoTakes).
  it('every Undo that takes the pressed key\'s place waits out a double tap', () => {
    const app = join(root, 'ios-native/Walnut');
    // OrgThreadUndoable's takes back what an agent did: no key he pressed stood there.
    const undo = (readdirSync(app, { recursive: true }) as string[]).filter((f) => f.endsWith('.swift') && !f.endsWith('OrgThreadUndoable.swift'))
      .flatMap((f) => readFileSync(join(app, f), 'utf8').split('\n').filter((l) => /(Button|key|Text)\(OrgAckStay\.undoWord/.test(l)).map((l) => `${f}: ${l.trim()}`));
    expect(undo.length).toBeGreaterThan(4);
    expect(undo.filter((l) => !/action: \$0|press: \$0|Text\(OrgAckStay\.undoWord\)/.test(l))).toEqual([]);
    expect(undo.filter((l) => /Button\(action: (?!press\))/.test(l))).toEqual([]);
  });
});
