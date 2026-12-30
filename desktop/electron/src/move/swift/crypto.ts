/** `node:crypto` of the move in the Swift app. */
import { native } from './host'

export const randomUUID = (): string => native().uuid().toLowerCase()
export function createHash(_kind: 'sha256'): { update(text: string): { digest(as: 'hex'): string } } {
  return { update: (text) => ({ digest: () => native().sha256(text) }) }
}
