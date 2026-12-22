/** The time as a sign-in letter prints it: UTC, to the minute. */
export function certTimeWords(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
