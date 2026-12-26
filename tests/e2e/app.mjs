// What Folio's browser-test runner needs to know about PokeProxy (folio/e2e/README.md). From development/:
//   node folio/e2e/run.mjs pokeproxy            [--grep words] [--browser webkit]
// Local only, never in CI. A small made-up catalogue stands in for TCGSL's, one picture for every card, and
// pasted links are answered here: nothing is asked of TCGSL, TCGdex or any other site.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';

const PICTURE = readFileSync(new URL('../../public/icons/apple-touch-icon.png', import.meta.url));

// Twelve sets of a hundred cards (the server refuses a catalogue of fewer than a thousand).
const NAMES = ['Charizard ex', 'Pikachu', 'Umbreon VMAX', 'Mewtwo', 'Snorlax', 'Gengar', 'Eevee', 'Lugia', 'Bulbasaur', 'Gardevoir ex'];
const SETS = Array.from({ length: 12 }, (_, i) => ({ id: `tt${i + 1}`, name: `Test Set ${String.fromCharCode(65 + i)}`, code: `T${i + 1}`, series: 'Test', date: `20${10 + i}-05-01`, printed: 100, pics: true }));
const cardsOf = (set) => Array.from({ length: 100 }, (_, k) => [String(k + 1), String(k + 1), NAMES[k % NAMES.length], 'Rare', 1, set.id]);
let gone = false;
const tcgsl = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  // One set's pictures come from the site every time, until a test takes the site away.
  if (pathname.startsWith('/img/card-hd/tt9/')) return gone ? res.destroy() : res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(PICTURE);
  if (pathname.startsWith('/img/')) return res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' }).end(PICTURE);
  const set = SETS.find((s) => pathname === `/data/sets/${s.id}.json`);
  const body = pathname === '/data/sets.json' ? { built: 'test', sets: SETS } : pathname === '/data/sets-ja.json' ? { built: 'test', sets: [] } : set ? { cards: cardsOf(set) } : null;
  res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body));
});
await new Promise((done) => tcgsl.listen(0, '127.0.0.1', done));
tcgsl.unref();
const PICTURES = `http://127.0.0.1:${tcgsl.address().port}`;

const card = (n, more = {}) => ({ uid: `card-${n}`, source: 'catalog', name: `Card ${n}`, meta: `Test Set A · ${n}/100 · 2010`, image: `/img/card-hd/tt1/${n}-734.webp`, thumb: `/img/card/tt1/${n}-240.webp`, ref: `tt1/${n}`, lang: 'en', style: null, ...more });
const SETUP = { paper: 'letter', landscape: false, custom: false, w: 63, h: 88, gap: 1, marks: true, ruler: true, style: 'grey', label: { look: 'band', size: 6, angle: 15, x: 0.5, y: 0.3 } };
const saved = (slots, setup = {}) => ({ 'pokeproxy:sheet': JSON.stringify({ setup: { ...SETUP, ...setup }, slots }) });

const slot = (page, i) => page.locator(`[data-slot="${i}"]`);
const sheetOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('pokeproxy:sheet')));
/** The names on the sheet, slot by slot, without the empty ones at the end. */
const names = async (page) => {
  const all = (await sheetOf(page)).slots.map((c) => c?.name ?? null);
  while (all.length && !all.at(-1)) all.pop();
  return all;
};
async function open(t, slots, options = {}) {
  const page = await t.page({ ...t.DESK, ...options, storage: slots ? saved(slots) : {} });
  await page.goto(t.base);
  await slot(page, 0).waitFor();
  return page;
}
const search = (page) => page.locator('input[type=search]');
const file = (name) => ({ name, mimeType: 'image/png', buffer: PICTURE });

export default {
  start: {
    env: ({ port }) => ({ PORT: String(port), POKEPROXY_TCGSL: `http://127.0.0.1:${tcgsl.address().port}`, POKEPROXY_TCGSL_IMAGES: PICTURES, POKEPROXY_TCGDEX: `http://127.0.0.1:${tcgsl.address().port}/none` }),
  },
  context: async (context) => {
    await context.route('**/img/**', (route) => route.fulfill({ contentType: 'image/png', body: PICTURE }));
    await context.route('**/api/local?*', (route) => route.fulfill({ json: /lang=all/.test(route.request().url()) ? { langs: ['de'] } : { local: null } }));
  },
  align: 'an editor over the whole screen',
  pages: [{ name: 'sheet', path: '/', ready: '[data-slot="0"]' }],
  storage: [
    { key: 'pokeproxy:sheet', value: { setup: SETUP, slots: [card(1), card(2, { tag: 'de', note: '1st Edition' }), null, card(3, { style: 'light' })] }, id: (entry) => entry?.uid, precious: true },
    { key: 'pokeproxy:prefs', value: { language: 'de', lang: 'en', tab: 'link' } },
    { key: 'pokeproxy:theme', value: 'dark' },
  ],
  // Pictures in other languages come from TCGdex (answered here).
  others: [/^https:\/\/assets\.tcgdex\.net\//, new RegExp(`^${PICTURES}/img/`)],
  sheets: [
    { name: 'settings', opener: (page) => page.locator('ewo-settings-button button') },
    { name: 'setup', phone: true, opener: (page) => page.locator('.bar button.ghost').first() },
    { name: 'cards', phone: true, opener: (page) => slot(page, 0) },
  ],
  // Paper sizes, languages by their own name and units are the same in both languages.
  sameWords: /^(PokeProxy|A\d|Letter|Legal|\d.*mm|mm|50 mm|[A-Z]{2} · .*|Upload|Link|Name|Standard|Band|JP)$/,
  quiet: [/Failed to load resource.*404.*\/img\//],

  tests: {
    'on a phone a double tap on a found card places it once': async (t) => {
      const page = await open(t, null, { ...t.PHONE, reducedMotion: 'no-preference' });
      await slot(page, 0).click();
      await search(page).fill('pikachu');
      await page.locator('.result').first().waitFor();
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        const result = document.querySelector('.result');
        result.click();
        setTimeout(() => result.click(), 120);
      });
      await page.waitForTimeout(900);
      assert.deepEqual(await names(page), ['Pikachu']);
      // And the next one goes in as usual.
      await slot(page, 1).click();
      await page.locator('.result').first().click();
      await page.waitForTimeout(600);
      assert.deepEqual(await names(page), ['Pikachu', 'Pikachu']);
    },
    'Enter places the card of this search, not of the last one': async (t) => {
      const page = await open(t);
      await search(page).fill('pikachu');
      await page.locator('.result').first().waitFor();
      await search(page).fill('snorlax');
      await search(page).press('Enter');
      await t.until(async () => (await names(page)).length, 'a card on the sheet');
      await page.waitForTimeout(500);
      assert.deepEqual(await names(page), ['Snorlax']);
    },
    'a held Enter places one card': async (t) => {
      const page = await open(t);
      await search(page).fill('pikachu');
      await page.locator('.result').first().waitFor();
      for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await page.locator('.result').nth(2).focus();
      for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await page.waitForTimeout(200);
      assert.equal((await names(page)).length, 2);
    },
    'two tabs show one sheet': async (t) => {
      const a = await open(t, [card(1)]);
      const b = await a.context().newPage();
      await b.goto(t.base);
      await slot(b, 0).waitFor();
      await search(b).fill('pikachu');
      await b.locator('.result').first().click();
      await t.until(async () => (await slot(a, 1).getAttribute('aria-label')).includes('Pikachu'), 'the card in the first tab');
      await slot(a, 0).focus();
      await a.keyboard.press('Delete');
      await a.waitForTimeout(300);
      assert.deepEqual(await names(b), [null, 'Pikachu']);
    },
    'Undo brings back the card it speaks of, whatever came after': async (t) => {
      const page = await open(t, [card(1), card(2)]);
      await slot(page, 0).focus();
      await page.keyboard.press('Delete');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.slot), '0');
      await search(page).fill('pikachu');
      await page.locator('.result').first().click();
      await page.getByRole('button', { name: 'Undo' }).last().click();
      await t.until(async () => (await names(page)).includes('Card 1'), 'the card is back');
      assert.deepEqual(await names(page), ['Pikachu', 'Card 2', 'Card 1']);
    },
    'the × leaves the keyboard on its slot': async (t) => {
      const page = await open(t, [card(1), card(2)]);
      await slot(page, 1).click();
      await page.locator('.slot .remove').focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.slot), '1');
    },
    'a damaged setup or card costs only itself': async (t) => {
      const page = await t.page({ ...t.DESK, storage: saved([card(1), { name: 'No picture', image: 7 }, card(2)], { paper: 'constructor', gap: 'x', label: 'none' }) });
      await page.goto(t.base);
      await slot(page, 0).waitFor();
      assert.match(await slot(page, 0).getAttribute('aria-label'), /Card 1/);
      assert.match(await slot(page, 2).getAttribute('aria-label'), /Card 2/);
      assert.equal(await page.locator('#paper').inputValue(), 'a4');
    },
    'a card larger than the paper and back keeps the sheet usable': async (t) => {
      const page = await open(t);
      await page.locator('.setup ewo-segmented option[value=custom]').waitFor({ state: 'attached' });
      await page.getByRole('radio', { name: 'Custom' }).click();
      const width = page.locator('.dims input').first();
      await width.fill('400');
      await width.press('Tab');
      await page.locator('.toobig').waitFor();
      assert.equal(await page.locator('.target .where').innerText(), 'Pick a slot on the sheet');
      // What isn't a size leaves the last one standing in the field.
      await width.fill('3');
      await width.press('Tab');
      assert.equal(await width.inputValue(), '400');
      await width.fill('63');
      await width.press('Tab');
      await slot(page, 0).waitFor();
      await search(page).fill('pikachu');
      await page.locator('.result').first().click();
      await page.waitForTimeout(100);
      assert.deepEqual(await names(page), ['Pikachu']);
    },
    'an uploaded picture is there after a reload, also after its card was taken off and brought back': async (t) => {
      const page = await open(t);
      await page.getByRole('radio', { name: 'Upload' }).click();
      await page.locator('.zone input').setInputFiles([file('One.png'), file('Two.png')]);
      await t.until(async () => (await names(page)).length === 2, 'both pictures');
      await slot(page, 0).focus();
      await page.keyboard.press('Delete');
      await page.getByRole('button', { name: 'Undo' }).last().click();
      await page.waitForTimeout(200);
      await page.reload();
      await t.until(() => page.evaluate(() => [...document.querySelectorAll('.paper img')].filter((i) => i.naturalWidth).length === 2), 'the pictures');
    },
    'a pasted link goes past a slot that was filled meanwhile': async (t) => {
      const page = await open(t);
      let release;
      const held = new Promise((done) => (release = done));
      await page.route('**/api/link', async (route) => {
        await held;
        await route.fulfill({ contentType: 'image/png', headers: { 'x-card-name': 'Linked' }, body: PICTURE });
      });
      await slot(page, 0).focus();
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData('text/plain', 'https://cards.example/one');
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await search(page).fill('pikachu');
      await page.locator('.result').first().click();
      release();
      await t.until(async () => (await names(page)).length === 2, 'both cards');
      assert.deepEqual(await names(page), ['Pikachu', 'Linked']);
    },
    'a picture in the card’s language that didn’t come is asked for again': async (t) => {
      const page = await open(t, [card(1, { tag: 'de' })]);
      await page.route('**/api/local?*', (route) => route.fulfill({ json: /lang=all/.test(route.request().url()) ? { langs: ['de'] } : { local: { name: 'Glurak', image: 'https://assets.tcgdex.net/de/x/high.webp' } } }));
      await page.route('https://assets.tcgdex.net/**', (route) => route.fulfill({ contentType: 'image/png', body: PICTURE }));
      await slot(page, 0).click();
      await t.until(async () => (await sheetOf(page)).slots[0].local?.name === 'Glurak', 'the German picture');
    },
    'without a connection the cards on the sheet still show, and what left it isn’t kept for ever': async (t) => {
      const far = (n) => card(n, { image: `${PICTURES}/img/card-hd/tt9/${n}-734.webp` });
      const gate = await t.gate();
      const page = await t.page({ ...t.DESK, worker: true, base: gate.base, storage: saved([far(1), far(2)]) });
      await page.context().unroute('**/img/**');
      gone = false;
      await page.goto(gate.base);
      const kept = () => page.evaluate(async () => (await (await caches.open('pokeproxy-cards')).keys()).map((r) => r.url.match(/tt9\/(\d+)/)[1]).sort().join());
      const shown = () => page.evaluate(() => [...document.querySelectorAll('.paper img')].filter((i) => i.naturalWidth > 0).length);
      await t.until(async () => (await kept()) === '1,2', 'the pictures kept');
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      t.quiet(/Failed to load resource|ERR_|Could not connect|network connection was lost/);
      gone = true;
      gate.cut();
      await page.goto(gate.base);
      await t.until(async () => (await shown()) === 2, 'the pictures without a connection', 6000);
      gate.restore();
      gone = false;
      await page.goto(gate.base);
      await slot(page, 0).focus();
      await page.keyboard.press('Delete');
      await t.until(async () => (await sheetOf(page)).slots[0] === null, 'the card gone');
      assert.equal(await kept(), '1,2', 'Undo needs it still');
      await page.waitForTimeout(1500); // past the tidying at the start of the visit
      assert.equal(await kept(), '1,2', 'Undo needs it still');
      await page.goto(gate.base);
      await t.until(async () => (await kept()) === '2', 'the picture of the card taken off gone');
    },
    'printing waits for a picture’s second try': async (t) => {
      const page = await t.page({ ...t.DESK, storage: saved([card(1)]) });
      let asked = 0;
      await page.route('**/img/card-hd/**', (route) => (asked++ ? route.fulfill({ contentType: 'image/png', body: PICTURE }) : route.fulfill({ status: 500 })));
      t.quiet(/500/);
      await page.addInitScript(() => (window.print = () => (window.printed = [...document.querySelectorAll('.paper img')].every((i) => i.naturalWidth > 0))));
      await page.goto(t.base);
      await slot(page, 0).waitFor();
      await page.locator('.bar .print').click();
      await t.until(() => page.evaluate(() => 'printed' in window), 'the print');
      assert.equal(await page.evaluate(() => window.printed), true);
    },
    'a picture that never comes doesn’t hold the print for long, and it says so': async (t) => {
      const page = await t.page({ ...t.DESK, storage: saved([card(1)]) });
      t.quiet(/500/);
      await page.route('**/img/card-hd/**', (route) => route.fulfill({ status: 500 }));
      await page.addInitScript(() => (window.print = () => (window.printed = true)));
      await page.goto(t.base);
      await slot(page, 0).waitFor();
      await page.locator('.bar .print').click();
      await page.waitForFunction(() => window.printed, null, { timeout: 5000 });
      await page.getByText('A picture didn’t load; its slot prints empty.').waitFor();
    },
    'a picture dropped beside the slots doesn’t take the page away': async (t) => {
      const page = await open(t);
      const kept = await page.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(new File(['x'], 'a.png', { type: 'image/png' }));
        const event = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
        document.querySelector('.bar').dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.ok(kept);
    },
    'the browser’s own keys pass the grid': async (t) => {
      const page = await open(t, [card(1), card(2)]);
      await slot(page, 1).focus();
      const taken = await page.evaluate(() => {
        const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', metaKey: true, bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.equal(taken, false);
    },
    'a label whose drag the system takes away stays where it was': async (t) => {
      const page = await open(t, [card(1, { tag: 'de' })]);
      await slot(page, 0).click();
      const before = (await sheetOf(page)).setup.label;
      const box = await page.locator('.handles').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 20, box.y + 60, { steps: 4 });
      await page.evaluate(() => dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
      await page.mouse.up();
      await page.waitForTimeout(100);
      assert.deepEqual((await sheetOf(page)).setup.label, before);
    },
    'a second finger doesn’t take the carried card': {
      only: 'chromium',
      run: async (t) => {
        const page = await open(t, [card(1), card(2), card(3)], t.PHONE);
        const touch = await t.touches(page);
        const at = async (i) => {
          const b = await slot(page, i).boundingBox();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        };
        const [one, two, four] = [await at(0), await at(1), await at(3)];
        await touch('touchStart', [{ ...one, id: 1 }]);
        await page.waitForTimeout(450);
        await page.locator('.ghost img').waitFor();
        await touch('touchStart', [{ ...one, id: 1 }, { ...two, id: 2 }]);
        await page.waitForTimeout(450);
        await touch('touchMove', [{ ...four, id: 1 }, { ...two, id: 2 }]);
        await page.waitForTimeout(100);
        await touch('touchEnd', []);
        await page.waitForTimeout(200);
        assert.deepEqual(await names(page), [null, 'Card 2', 'Card 3', 'Card 1']);
      },
    },
    'a sheet survives the way through a file, pictures included': async (t) => {
      const page = await open(t, [card(1)]);
      await page.getByRole('radio', { name: 'Upload' }).click();
      await page.locator('.zone input').setInputFiles([file('Mine.png')]);
      await t.until(async () => (await names(page)).length === 2, 'the picture');
      await page.locator('[popovertarget=share-menu]').click();
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#share-menu .item').nth(1).click()]);
      const body = readFileSync(await download.path());
      const other = await open(t);
      await other.locator('#share-menu input[type=file]').setInputFiles({ name: 'sheet.json', mimeType: 'application/json', buffer: body });
      await t.until(async () => (await names(other)).join() === 'Card 1,Mine', 'the sheet');
      await t.until(() => other.evaluate(() => [...document.querySelectorAll('.paper img')].filter((i) => i.naturalWidth).length === 2), 'the pictures');
    },
  },
};
