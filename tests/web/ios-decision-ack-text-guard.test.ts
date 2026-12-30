/**
 * Acknowledge on a decision goes as one fixed sentence, which the server knows letter for letter (src/core/org/decision-ack.ts).
 * The phone holds its own copy (OrgDecisionAck.swift): one other letter and his press reads as words he wrote.
 */
import { existsSync, readFileSync } from 'node:fs';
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
});
