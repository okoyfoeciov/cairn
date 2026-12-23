/**
 * tools/newest-asar.mjs -- which of the asars that Obsidian has downloaded it
 * would load: the newest.  Its own file, because obsidian-live.mjs starts
 * Obsidian as soon as it is imported.
 */

/** Compared as numbers: as text, 1.13.10 would be older than 1.13.7. */
export function newestAsar(names) {
  let best = null
  for (const name of names) {
    const m = /^obsidian-(\d+)\.(\d+)\.(\d+)\.asar$/.exec(name)
    if (!m) continue
    const version = m.slice(1).map(Number)
    if (best === null || isNewer(version, best.version)) best = { name, version }
  }
  return best?.name ?? null
}

function isNewer(a, b) {
  const i = a.findIndex((n, k) => n !== b[k])
  return i >= 0 && a[i] > b[i]
}
