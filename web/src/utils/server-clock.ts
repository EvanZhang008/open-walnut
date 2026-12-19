/**
 * The Walnut server's clock as best this tab knows it: the browser's clock plus the skew the host
 * status store measures from every frame it takes (useHostStatus noteClock). A module with no
 * imports, so pure code (the stream reducer) can stamp server times without loading the store.
 * 0 skew until the first frame.
 */
let skewMs = 0;

export function serverClockNow(): number {
  return Date.now() + skewMs;
}

export function setServerClockSkew(ms: number): void {
  skewMs = ms;
}
