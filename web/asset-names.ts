/**
 * The hash in a built file's name (`assets/App-3f09c2ab51de.js`) is written in hex digits. Rollup's own
 * alphabet is base64, letters of both cases, and eight of those spell a real word now and then: a
 * chunk's name read as a private word to the leak scan (2026-12-27), in the log of every build for as
 * long as that chunk did not change, and in the published package, whose release the scan would stop.
 *
 * Twelve digits carry the 48 bits eight base64 characters did: a name is cached for a year, and builds
 * share one folder of files (static-mirror.ts), so two contents under one name would mix two builds.
 * A worker is a build of its own (`worker.rollupOptions`), so vite.config.ts gives this to both.
 */
const js = 'assets/[name]-[hash:12].js';
export const hexAssetNames = {
  output: {
    hashCharacters: 'hex' as const,
    entryFileNames: js,
    chunkFileNames: js,
    assetFileNames: 'assets/[name]-[hash:12][extname]',
  },
};
