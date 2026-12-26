// Without a connection the sheet still shows and prints its cards: the catalogue's pictures of the
// cards on it (about 100 KB each) are kept on this device, and the service worker answers with them
// when the network can't (public/sw.js). Pictures of cards taken off go at the next visit, so Undo finds them.

import { pictureOf, sheet } from './sheet.svelte.ts';

const CACHE = 'pokeproxy-cards';
/** A browser may count a picture from another site as several MB: enough for 22 pages, no more. */
const MOST = 200;

const wanted = () =>
  [...new Set(sheet.slots.flatMap((c) => (c && !c.file ? (pictureOf(c) ?? []) : [])))].map((src) => new URL(src, location.href)).filter((url) => url.origin !== location.origin).map((url) => url.href).slice(0, MOST);

/** What was on the sheet as the page opened: only what wasn't then may go now. */
let opened: string[] | null = null;
let running: Promise<void> = Promise.resolve();

async function keep() {
  const urls = wanted();
  const cache = await caches.open(CACHE);
  const kept = new Set((await cache.keys()).map((r) => r.url));
  if (opened) {
    for (const url of kept) if (!urls.includes(url) && !opened.includes(url)) await cache.delete(url);
    opened = null;
  }
  for (const url of urls) {
    if (kept.has(url)) continue;
    try {
      // The answer from another site can't be looked into, so the picture proves itself first; the
      // second request comes out of the browser's own cache.
      const img = new Image();
      img.src = url;
      await img.decode();
      await cache.put(url, await fetch(url, { mode: 'no-cors', credentials: 'omit' }));
    } catch {
      // Offline, no such picture, or no space: that card has none offline, nothing more.
    }
  }
}

/** Keeps the pictures of what's on the sheet, a moment after each change. */
export function keepPictures() {
  if (!('caches' in window)) return;
  opened = wanted();
  $effect.root(() => {
    $effect(() => {
      wanted();
      const timer = setTimeout(() => (running = running.then(keep).catch(() => {})), 1200);
      return () => clearTimeout(timer);
    });
  });
}
