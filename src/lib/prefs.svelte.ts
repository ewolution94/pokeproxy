// This device's preferences (the theme lives in theme.svelte.ts, which boot.js mirrors before
// first paint), and what's open right now.

import type { Lang } from './api.ts';

export type Language = 'system' | 'en' | 'de';
export type Tab = 'search' | 'link' | 'upload';

interface Prefs {
  language: Language;
  /** Which cards the search finds: all, the English ones or the Japanese ones. */
  lang: Lang;
  tab: Tab;
}

const KEY = 'pokeproxy:prefs';
const DEFAULTS: Prefs = { language: 'system', lang: 'all', tab: 'search' };

/** What's saved, entry by entry: one that isn't what it should be falls back on its own. */
function load(): Prefs {
  let saved: Partial<Record<keyof Prefs, unknown>> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {}
  const { language, lang, tab } = saved;
  return {
    language: language === 'en' || language === 'de' ? language : DEFAULTS.language,
    lang: lang === 'en' || lang === 'ja' ? lang : DEFAULTS.lang,
    tab: tab === 'link' || tab === 'upload' ? tab : DEFAULTS.tab,
  };
}

export const prefs = $state<Prefs>(load());

/** What's open: the settings, and on narrower screens the sheet's setup and the card picker
 *  (`landing`: it slides away after a card was placed, and takes no second one). */
export const ui = $state({ settings: false, setup: false, picker: false, landing: false, query: '' });

$effect.root(() => {
  $effect(() => {
    const snapshot = JSON.stringify(prefs);
    try {
      localStorage.setItem(KEY, snapshot);
    } catch {}
  });
});
