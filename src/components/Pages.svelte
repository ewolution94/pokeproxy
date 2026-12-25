<!--
  The pages as they will print: white paper at the real proportions, the cards where they'll be,
  the cut marks and the scale check. Everything is placed in millimetres times --mm, which is a
  screen scale here (the page fits the column) and exactly 1mm in print (app.css), so what you see
  is what comes out of the printer.

  A slot takes a click (select it), a card dragged from another slot (swap), and pictures dropped
  from the desktop (placed from that slot on). The arrow keys move between slots, Delete removes.
  Cards move with the pointer's own drag, not the browser's drag and drop, so the cursor can say
  what's happening: an open hand over a card, a closed one while it's carried (the browser draws
  its own cursor during drag and drop, which stays for files only).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import X from '@lucide/svelte/icons/x';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash from '@lucide/svelte/icons/trash-2';
  import { pictureOf, sheet, type Card } from '../lib/sheet.svelte.ts';
  import { labelLines } from '../lib/languages.ts';
  import { retry } from '../lib/retry.ts';
  import { LABEL_ANGLE, LABEL_SIZE, PAPERS, cleanLabel, filterFor, snapAngle, type Label } from '../lib/layout.ts';
  import { fileUrl } from '../lib/files.svelte.ts';
  import { t } from '../lib/i18n/index.svelte.ts';
  import { toast } from '../../vendor/ewo/elements/toaster.js';

  let {
    onpick,
    ondropfiles,
    width = 0,
    height = 0,
    fit = 'both',
  }: {
    onpick?: (index: number) => void;
    ondropfiles?: (files: File[], at: number) => void;
    /** The room the pages have (their scrolling column). */
    width?: number;
    height?: number;
    fit?: 'both' | 'width';
  } = $props();

  const g = $derived(sheet.geometry);
  const pages = $derived(Array.from({ length: sheet.pageCount }, (_, p) => p));

  // Pixels per millimetre: the whole page in view where there's room, never larger than ~A4 at
  // 820 px wide.
  const PAD = 24;
  const HEAD = 34;
  const scale = $derived.by(() => {
    if (!width || !g.pw) return 2.4;
    const byWidth = (width - PAD * 2) / g.pw;
    const byHeight = (height - PAD * 2 - HEAD) / g.ph;
    return Math.max(0.8, Math.min(3.9, fit === 'width' ? byWidth : Math.min(byWidth, byHeight)));
  });

  const srcOf = (c: Card) => (c.file ? fileUrl(c.file) : pictureOf(c));

  // Carrying a card: where it came from, the slot under the pointer, and the picture that follows
  // the pointer (`carry`, moved by transform once per frame). A mouse or pen picks a card up by
  // moving a few pixels; a finger by holding it still for a moment (a quick swipe scrolls the page,
  // a quick tap selects). Near the top or bottom edge the sheet scrolls along.
  let dragFrom = $state<number | null>(null);
  let dropAt = $state<number | null>(null);
  let carry = $state<{ src?: string; filter: string; w: number; h: number; x: number; y: number } | null>(null);
  let ghost: HTMLElement | undefined = $state();
  let press: {
    from: number;
    id: number;
    touch: boolean;
    x0: number;
    y0: number;
    dx: number;
    dy: number;
    x: number;
    y: number;
    el: HTMLElement;
  } | null = null;
  let frame = 0;
  let hold: ReturnType<typeof setTimeout> | undefined;
  let swallowClick = false;
  /** How far a mouse moves before a press becomes a drag; a click stays a click. */
  const SLOP = 5;
  /** How long a finger holds a card still to pick it up, and how far it may wander meanwhile. */
  const HOLD = 320;
  const HOLD_SLOP = 10;
  /** How close to the scroller's edge the pointer has to be to scroll it, and the fastest step. */
  const EDGE = 64;
  const SPEED = 18;

  function pointerDown(e: PointerEvent, i: number) {
    const card = sheet.slots[i];
    // One card at a time: a second finger neither takes over nor starts another.
    if (!card || e.button !== 0 || !e.isPrimary || dragFrom != null) return;
    const el = e.currentTarget as HTMLElement;
    const box = el.getBoundingClientRect();
    const touch = e.pointerType === 'touch';
    press = { from: i, id: e.pointerId, touch, x0: e.clientX, y0: e.clientY, dx: e.clientX - box.left, dy: e.clientY - box.top, x: e.clientX, y: e.clientY, el };
    addEventListener('pointermove', pointerMove);
    addEventListener('pointerup', pointerUp);
    addEventListener('pointercancel', pointerCancel);
    addEventListener('keydown', escape);
    if (touch) {
      // Registered now, so once the card is up the finger's moves can be kept from scrolling.
      addEventListener('touchmove', holdPage, { passive: false });
      clearTimeout(hold);
      hold = setTimeout(pickUp, HOLD);
    }
  }

  /** While a card is carried by a finger, the page doesn't scroll under it. */
  function holdPage(e: TouchEvent) {
    if (dragFrom != null && e.cancelable) e.preventDefault();
  }

  function pickUp() {
    if (!press) return;
    const card = sheet.slots[press.from];
    if (!card) return endDrag();
    const box = press.el.getBoundingClientRect();
    dragFrom = press.from;
    carry = { src: srcOf(card), filter: filterFor(sheet.styleOf(card)), w: box.width, h: box.height, x: box.left, y: box.top };
    document.documentElement.classList.add('carrying');
    if (press.touch) navigator.vibrate?.(12);
    follow();
  }

  function pointerMove(e: PointerEvent) {
    if (!press || e.pointerId !== press.id) return;
    press.x = e.clientX;
    press.y = e.clientY;
    if (dragFrom == null) {
      const moved = Math.hypot(e.clientX - press.x0, e.clientY - press.y0);
      // A finger that moves before the card is up is scrolling: let it.
      if (press.touch) {
        if (moved > HOLD_SLOP) endDrag();
        return;
      }
      if (moved < SLOP) return;
      pickUp();
    }
  }

  /** The scroller the pages sit in: their column on wider screens, the page itself on a phone. */
  function scroller(): Element {
    const col = document.querySelector('.pages-col');
    return col && getComputedStyle(col).overflowY === 'auto' ? col : (document.scrollingElement ?? document.documentElement);
  }

  /** Every frame while a card is carried: the picture follows, the slot beneath is marked, and the
   *  sheet scrolls when the pointer is near an edge. */
  function follow() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(function step() {
      if (!press || dragFrom == null) return;
      const { x, y } = press;
      if (ghost) ghost.style.transform = `translate3d(${x - press.dx}px, ${y - press.dy}px, 0) rotate(-3deg) scale(${press.touch ? 1.06 : 1})`;
      const box = scroller();
      const rect = box === document.scrollingElement || box === document.documentElement ? { top: 0, bottom: innerHeight } : box.getBoundingClientRect();
      const top = Math.max(rect.top, document.querySelector('.bar')?.getBoundingClientRect().bottom ?? 0);
      const near = y < top + EDGE ? -(1 - (y - top) / EDGE) : y > rect.bottom - EDGE ? 1 - (rect.bottom - y) / EDGE : 0;
      if (near) box.scrollTop += Math.round(Math.max(-1, Math.min(1, near)) * SPEED);
      // The picture follows the pointer with pointer-events off, so this finds the slot beneath it.
      const under = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-slot]');
      dropAt = under ? Number(under.dataset.slot) : null;
      frame = requestAnimationFrame(step);
    });
  }

  function pointerUp(e: PointerEvent) {
    if (!press || e.pointerId !== press.id) return;
    if (dragFrom != null) {
      const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-slot]');
      const to = under ? Number(under.dataset.slot) : null;
      if (to != null && to !== dragFrom) sheet.move(dragFrom, to);
      // A card picked up and put back where it was is simply selected.
      else sheet.select(dragFrom);
      // The release over a slot still clicks whatever is under it; that isn't a pick.
      swallowClick = true;
      setTimeout(() => (swallowClick = false));
    }
    endDrag();
  }

  function pointerCancel(e: PointerEvent) {
    if (e.pointerId === press?.id) endDrag();
  }

  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape' && dragFrom != null) endDrag();
  }

  function endDrag() {
    cancelAnimationFrame(frame);
    clearTimeout(hold);
    press = null;
    dragFrom = null;
    dropAt = null;
    carry = null;
    document.documentElement.classList.remove('carrying');
    removeEventListener('pointermove', pointerMove);
    removeEventListener('pointerup', pointerUp);
    removeEventListener('pointercancel', pointerCancel);
    removeEventListener('keydown', escape);
    removeEventListener('touchmove', holdPage);
  }

  $effect(() => endDrag);

  // A label being moved, turned or sized on the selected card: drawn from here until the pointer
  // lets go, then kept. While it follows the sheet's look, every such label moves with it.
  let live = $state<{ uid: string; shared: boolean; look: Label } | null>(null);
  let box = $state({ w: 0, h: 0 });

  const labelFor = (card: Card): Label =>
    live && (live.shared ? !card.label : card.uid === live.uid) ? live.look : sheet.labelOf(card);

  /** Reports the selected card's label size (unturned), for its handles. */
  function measure(node: HTMLElement, on: boolean) {
    let active = on;
    const ro = new ResizeObserver(() => active && (box = { w: node.offsetWidth, h: node.offsetHeight }));
    ro.observe(node);
    if (active) box = { w: node.offsetWidth, h: node.offsetHeight };
    return {
      update(next: boolean) {
        active = next;
        if (active) box = { w: node.offsetWidth, h: node.offsetHeight };
      },
      destroy: () => ro.disconnect(),
    };
  }

  function labelDown(e: PointerEvent, i: number, mode: 'move' | 'turn' | 'size') {
    const card = sheet.slots[i];
    if (!card || e.button !== 0 || live) return;
    e.preventDefault();
    e.stopPropagation();
    const slot = (e.currentTarget as HTMLElement).closest<HTMLElement>('.slot');
    if (!slot) return;
    const r = slot.getBoundingClientRect();
    const start = sheet.labelOf(card);
    const centre = () => [r.left + (live?.look.x ?? start.x) * r.width, r.top + (live?.look.y ?? start.y) * r.height];
    const [cx0, cy0] = centre();
    const d0 = Math.max(8, Math.hypot(e.clientX - cx0, e.clientY - cy0));
    live = { uid: card.uid, shared: !card.label, look: { ...start } };
    const id = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id || !live) return;
      let look: Label;
      if (mode === 'move') {
        look = { ...live.look, x: start.x + (ev.clientX - e.clientX) / r.width, y: start.y + (ev.clientY - e.clientY) / r.height };
      } else if (mode === 'turn') {
        const [cx, cy] = centre();
        const deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
        const wrapped = ((deg + 540) % 360) - 180;
        look = { ...live.look, angle: Math.max(-LABEL_ANGLE, Math.min(LABEL_ANGLE, snapAngle(wrapped))) };
      } else {
        const [cx, cy] = centre();
        const ratio = Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0;
        look = { ...live.look, size: Math.max(LABEL_SIZE.min, Math.min(LABEL_SIZE.max, Math.round(start.size * ratio * 2) / 2)) };
      }
      live = { ...live, look: cleanLabel(look) };
    };
    const end = (ev: PointerEvent | KeyboardEvent) => {
      if ('pointerId' in ev && ev.pointerId !== id) return;
      if ('key' in ev && ev.key !== 'Escape') return;
      // Taken away by the system, the move never happened.
      if (live && ev.type === 'pointerup') {
        const at = sheet.slots.findIndex((c) => c?.uid === live!.uid);
        if (at >= 0) sheet.setLabel(at, live.look);
      }
      live = null;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      removeEventListener('keydown', end);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    addEventListener('keydown', end);
  }

  // Pictures from the desktop still come by the browser's drag and drop.
  function fileOver(e: DragEvent, i: number) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dropAt = i;
  }

  function fileDrop(e: DragEvent, i: number) {
    e.preventDefault();
    dropAt = null;
    if (e.dataTransfer?.files.length) ondropfiles?.([...e.dataTransfer.files], i);
  }

  function remove(i: number) {
    const undo = sheet.remove(i);
    toast(t('toast.removed'), { duration: 6000, action: { label: t('toast.undo'), run: undo } });
    // The × is gone with its card: the keyboard stays on the slot.
    focusSlot(i);
  }

  function removePage(p: number) {
    const had = sheet.page(p).some(Boolean);
    sheet.removePage(p);
    if (had) toast(t('toast.pageRemoved'), { duration: 8000, action: { label: t('toast.undo'), run: () => sheet.undo() } });
  }

  function addPage() {
    const first = sheet.addPage();
    sheet.select(first);
    requestAnimationFrame(() => focusSlot(first, true));
  }

  function focusSlot(i: number, scroll = false) {
    const el = document.querySelector<HTMLElement>(`[data-slot="${i}"]`);
    el?.focus({ preventScroll: !scroll });
    if (scroll) el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** Arrow keys walk the grid (on to the next page past the last row), Delete empties a slot. */
  function key(e: KeyboardEvent, i: number) {
    // ⌘← is the browser's Back.
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const { cols, perPage } = g;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = i + 1;
    else if (e.key === 'ArrowLeft') next = i - 1;
    else if (e.key === 'ArrowDown') next = i + cols;
    else if (e.key === 'ArrowUp') next = i - cols;
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sheet.slots[i]) {
      e.preventDefault();
      remove(i);
      return;
    } else if (e.key === 'Home') next = Math.floor(i / perPage) * perPage;
    else if (e.key === 'End') next = Math.floor(i / perPage) * perPage + perPage - 1;
    if (next == null) return;
    e.preventDefault();
    if (next < 0 || next >= sheet.slots.length) return;
    sheet.select(next);
    focusSlot(next, true);
  }

  // A card that was just placed eases in; the rest of the sheet stays still.
  let fresh = $state<Set<string>>(new Set());
  let known = new Set<string>();
  $effect(() => {
    const now = new Set(sheet.slots.filter(Boolean).map((c) => c!.uid));
    untrack(() => {
      const added = [...now].filter((u) => !known.has(u));
      if (known.size && added.length) {
        fresh = new Set(added);
        setTimeout(() => (fresh = new Set()), 400);
      }
      known = now;
    });
  });

  /** Pages with a card are printed; the first of them starts without a page break before it. */
  const printed = $derived(pages.filter((p) => sheet.page(p).some(Boolean)));
</script>

<div class="pages" style:--mm="{scale}px">
  {#if !g.perPage}
    <p class="toobig">{t('setup.tooBig', { paper: PAPERS[sheet.setup.paper].label })}</p>
  {/if}
  {#each pages as p (p)}
    {@const slots = sheet.page(p)}
    <section class="page" class:blank={!printed.includes(p)} class:first-printed={printed[0] === p} style:--pw={g.pw} style:--ph={g.ph}>
      <header class="page-head">
        <span class="ewo-mono">{t('page.label', { n: p + 1, total: pages.length })}</span>
        {#if pages.length > 1}
          <button type="button" class="icon" title={t('page.remove', { n: p + 1 })} aria-label={t('page.remove', { n: p + 1 })} onclick={() => removePage(p)}>
            <Trash size={14} aria-hidden="true" />
          </button>
        {/if}
      </header>
      <div class="paper">
        <svg class="guides" viewBox="0 0 {g.pw} {g.ph}" aria-hidden="true">
          {#each g.marks as m, k (k)}
            <line x1={m.x1} y1={m.y1} x2={m.x2} y2={m.y2} />
          {/each}
          {#if g.ruler}
            {@const r = g.ruler}
            <g class="ruler">
              <line x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} />
              <line x1={r.x1} y1={r.y1 - 0.9} x2={r.x1} y2={r.y1 + 0.9} />
              <line x1={r.x2} y1={r.y1 - 0.9} x2={r.x2} y2={r.y1 + 0.9} />
              <text x={(r.x1 + r.x2) / 2} y={r.y1 + 3.1}>50 mm</text>
            </g>
          {/if}
        </svg>
        {#each g.cells as cell, c (c)}
          {@const i = p * g.perPage + c}
          {@const card = slots[c]}
          <div
            role="presentation"
            class="slot"
            class:filled={!!card}
            class:selected={sheet.selected === i}
            class:dragging={dragFrom === i}
            class:over={dropAt === i && dragFrom !== i}
            class:fresh={!!card && fresh.has(card.uid)}
            class:flash={sheet.flash === i}
            style:left="calc({cell.x} * var(--mm))"
            style:top="calc({cell.y} * var(--mm))"
            style:width="calc({g.cw} * var(--mm))"
            style:height="calc({g.ch} * var(--mm))"
            ondragover={(e) => fileOver(e, i)}
            ondragleave={() => dropAt === i && (dropAt = null)}
            ondrop={(e) => fileDrop(e, i)}
          >
            <button
              type="button"
              class="hit"
              data-slot={i}
              tabindex={sheet.selected === i || (sheet.selected == null && i === 0) ? 0 : -1}
              aria-pressed={sheet.selected === i}
              aria-label={card ? t('slot.card', { name: card.name, n: c + 1 }) : t('slot.empty', { n: c + 1 })}
              onpointerdown={(e) => pointerDown(e, i)}
              oncontextmenu={(e) => card && e.preventDefault()}
              onclick={() => {
                if (swallowClick) return;
                sheet.select(i);
                onpick?.(i);
              }}
              onkeydown={(e) => key(e, i)}
            >
              {#if card}
                {@const src = srcOf(card)}
                {#if src}
                  <img src={src} alt="" draggable="false" use:retry style:filter={filterFor(sheet.styleOf(card))} />
                {/if}
                {#if card.tag || card.note}
                  {@const look = labelFor(card)}
                  <!-- The language the proxy stands for and its note, printed on its face so they
                       survive the cut; clipped to the card, so a band ends at its edges. -->
                  <span class="face" aria-hidden="true">
                    <span
                      class="sticker look-{look.look}"
                      style:left="{look.x * 100}%"
                      style:top="{look.y * 100}%"
                      style:--size={look.size}
                      style:--angle="{look.angle}deg"
                      style:--cw={g.cw}
                      use:measure={sheet.selected === i}
                    >
                      <span class="txt">{#each labelLines(card.tag, card.note) as line, n (n)}<span class="line">{line}</span>{/each}</span>
                    </span>
                  </span>
                {/if}
              {:else}
                <span class="empty" aria-hidden="true">
                  <Plus size={18} strokeWidth={1.5} />
                  <span class="n ewo-mono">{c + 1}</span>
                </span>
              {/if}
            </button>
            {#if card && sheet.selected === i && (card.tag || card.note)}
              {@const look = labelFor(card)}
              <!-- Handles for the selected card's label: drag it to move it, the round handle turns
                   it, the corner one sizes it. -->
              <span
                class="handles"
                class:busy={!!live}
                style:left="{look.x * 100}%"
                style:top="{look.y * 100}%"
                style:width="{look.look === 'band' ? Math.min(box.w, g.cw * scale) : box.w}px"
                style:height="{box.h}px"
                style:--angle="{look.angle}deg"
                role="presentation"
                onpointerdown={(e) => labelDown(e, i, 'move')}
              >
                <span class="turn" role="presentation" title={t('label.turn')} onpointerdown={(e) => labelDown(e, i, 'turn')}></span>
                <span class="grow" role="presentation" title={t('label.grow')} onpointerdown={(e) => labelDown(e, i, 'size')}></span>
              </span>
            {/if}
            {#if card && sheet.selected === i}
              <button type="button" class="remove" title={t('card.remove')} aria-label={t('card.remove')} onclick={() => remove(i)}>
                <X size={13} strokeWidth={2.4} aria-hidden="true" />
              </button>
            {/if}
          </div>
        {/each}
      </div>
    </section>
  {/each}
  {#if carry}
    <div
      class="ghost"
      bind:this={ghost}
      style:width="{carry.w}px"
      style:height="{carry.h}px"
      style:transform="translate3d({carry.x}px, {carry.y}px, 0) rotate(-3deg)"
      aria-hidden="true"
    >
      {#if carry.src}<img src={carry.src} alt="" style:filter={carry.filter} />{/if}
    </div>
  {/if}
  {#if g.perPage}
    <button type="button" class="add-page" onclick={addPage}>
      <Plus size={15} aria-hidden="true" />
      {t('page.add')}
    </button>
  {/if}
</div>

<style>
  .pages {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 1.75rem;
    padding: 24px 24px 3rem;
    min-height: 100%;
    box-sizing: border-box;
  }

  .page {
    display: grid;
    gap: 0.5rem;
    width: calc(var(--pw) * var(--mm));
  }

  .page-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 26px;
    color: var(--ewo-fg-3);
  }

  .page-head .ewo-mono {
    font-size: var(--ewo-text-2xs);
    font-weight: 500;
    letter-spacing: 0.02em;
  }

  .icon {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: var(--ewo-r-xs);
    background: none;
    color: var(--ewo-fg-3);
  }

  .icon:hover {
    background: var(--ewo-fill-2);
    color: var(--ewo-fg);
  }

  /* Paper is white whatever the theme: it's what comes out of the printer. */
  .paper {
    position: relative;
    width: calc(var(--pw) * var(--mm));
    height: calc(var(--ph) * var(--mm));
    background: #fff;
    border-radius: 2px;
    box-shadow:
      0 0 0 1px light-dark(rgb(0 0 0 / 0.06), rgb(255 255 255 / 0.04)),
      0 1px 2px light-dark(rgb(40 36 30 / 0.08), rgb(0 0 0 / 0.4)),
      0 12px 32px -8px light-dark(rgb(40 36 30 / 0.16), rgb(0 0 0 / 0.6));
    color: #111;
  }

  /* A touch less glare on a dark page. */
  .paper {
    background: light-dark(#fff, #f2f2ee);
  }

  .guides {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  .guides line {
    stroke: #8a8a8a;
    stroke-width: 1px;
    vector-effect: non-scaling-stroke;
  }

  .ruler text {
    font: 500 1.9px var(--ewo-mono);
    fill: #8a8a8a;
    text-anchor: middle;
  }

  .slot {
    position: absolute;
  }

  /* The selected slot (and one with keyboard focus) sits above its neighbours, so its outline isn't
     covered by the card beside it when two cards touch. */
  .slot.selected,
  .slot:focus-within,
  .slot.over {
    z-index: 2;
  }

  .slot.filled .hit {
    cursor: grab;
    /* A finger holds a card to pick it up: no image menu, no text selection, no magnifier. */
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
  }

  :global(html.carrying),
  :global(html.carrying *) {
    cursor: grabbing !important;
    user-select: none;
  }

  .hit {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: none;
    border-radius: 3.5% / 2.5%;
    cursor: pointer;
  }

  .slot:not(.filled) .hit {
    /* A hairline on the paper, inset so neighbours with no gap don't double it. */
    background: rgb(0 0 0 / 0.012);
    box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.09);
    border-radius: 2px;
    transition: background var(--ewo-dur-1) ease;
  }

  .slot:not(.filled) .hit:hover {
    background: rgb(0 0 0 / 0.035);
  }

  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: rgb(0 0 0 / 0.22);
  }

  .n {
    position: absolute;
    top: 6%;
    left: 8%;
    font-size: max(9px, calc(2.4 * var(--mm)));
    font-weight: 500;
  }

  .slot.selected:not(.filled) .hit {
    background: color-mix(in oklab, var(--ewo-project-pokeproxy) 9%, transparent);
    box-shadow: inset 0 0 0 2px var(--ewo-project-pokeproxy);
  }

  .slot.selected:not(.filled) .empty {
    color: var(--ewo-project-pokeproxy);
  }

  .slot.over .hit {
    background: color-mix(in oklab, var(--ewo-project-pokeproxy) 14%, transparent);
    box-shadow: inset 0 0 0 2px var(--ewo-project-pokeproxy);
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: inherit;
    user-select: none;
  }

  .slot.filled.selected .hit {
    outline: 2px solid var(--ewo-project-pokeproxy);
    outline-offset: 2px;
  }

  .face {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: inherit;
    pointer-events: none;
  }

  /* A label: its size and tilt in millimetres and degrees, centred on its place on the card. Large
     on purpose: it has to be read in the binder, not to match the artwork. */
  .sticker {
    position: absolute;
    display: grid;
    place-items: center;
    width: max-content;
    padding: calc(var(--size) * 0.24 * var(--mm)) calc(var(--size) * 0.62 * var(--mm));
    transform: translate(-50%, -50%) rotate(var(--angle));
    font: 700 calc(var(--size) * var(--mm)) / 1.12 var(--ewo-sans);
    letter-spacing: 0.005em;
    text-align: center;
  }

  /* The language on one line, the note on the next; neither breaks inside itself. */
  .txt {
    display: grid;
    justify-items: center;
  }

  .line {
    white-space: nowrap;
  }

  .look-dark {
    border-radius: calc(var(--size) * 0.75 * var(--mm));
    background: rgb(17 17 17 / 0.9);
    color: #fff;
  }

  .look-light {
    border-radius: calc(var(--size) * 0.75 * var(--mm));
    background: rgb(255 255 255 / 0.95);
    color: #111;
    box-shadow: 0 0 0 calc(0.3 * var(--mm)) rgb(17 17 17 / 0.7);
  }

  /* A band right across the card, ends cut off by the card's edge; tilted, a sash. */
  .look-band {
    width: calc(var(--cw) * 1.9 * var(--mm));
    max-width: none;
    padding-inline: 0;
    background: rgb(17 17 17 / 0.88);
    color: #fff;
  }

  .look-stamp {
    border: calc(var(--size) * 0.16 * var(--mm)) solid currentColor;
    border-radius: calc(var(--size) * 0.3 * var(--mm));
    background: rgb(255 255 255 / 0.84);
    color: #b3261e;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  /* The selected label's frame and handles, the same size and tilt as the label, never printed. */
  .handles {
    position: absolute;
    z-index: 3;
    box-sizing: border-box;
    transform: translate(-50%, -50%) rotate(var(--angle));
    border: 1.5px dashed var(--ewo-project-pokeproxy);
    border-radius: 6px;
    cursor: move;
    touch-action: none;
  }

  .turn,
  .grow {
    position: absolute;
    width: 14px;
    height: 14px;
    border: 2px solid var(--ewo-project-pokeproxy);
    background: #fff;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.3);
    touch-action: none;
  }

  /* The turn handle sits above the label on a short stem. */
  .turn {
    left: 50%;
    top: -26px;
    margin-left: -7px;
    border-radius: 50%;
    cursor: grab;
  }

  .turn::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 12px;
    width: 1.5px;
    height: 12px;
    margin-left: -0.75px;
    background: var(--ewo-project-pokeproxy);
  }

  .grow {
    right: -8px;
    bottom: -8px;
    border-radius: 3px;
    cursor: nwse-resize;
  }

  .handles.busy,
  .handles.busy .turn {
    cursor: grabbing;
  }

  /* A card placed from the phone's card sheet, lit up once the sheet is out of the way. */
  .slot.flash .hit {
    animation: placed 1.1s var(--ewo-ease) both;
  }

  @keyframes placed {
    0% {
      box-shadow: 0 0 0 0 color-mix(in oklab, var(--ewo-project-pokeproxy) 70%, transparent);
      scale: 0.96;
    }
    30% {
      box-shadow: 0 0 0 6px color-mix(in oklab, var(--ewo-project-pokeproxy) 55%, transparent);
      scale: 1.03;
    }
    100% {
      box-shadow: 0 0 0 12px transparent;
      scale: 1;
    }
  }

  .slot.dragging {
    opacity: 0.35;
  }

  /* A card carried onto another swaps with it. */
  .slot.filled.over .hit {
    outline: 2px dashed var(--ewo-project-pokeproxy);
    outline-offset: 2px;
  }

  .ghost {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 60;
    border-radius: 3.5% / 2.5%;
    overflow: hidden;
    pointer-events: none;
    box-shadow: 0 14px 32px -6px rgb(0 0 0 / 0.35);
    will-change: transform;
  }

  .ghost img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .slot.fresh img {
    animation: arrive 320ms var(--ewo-ease) both;
  }

  @keyframes arrive {
    from {
      opacity: 0;
      transform: scale(0.94);
    }
  }

  .remove {
    position: absolute;
    top: -9px;
    right: -9px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--ewo-fg);
    color: var(--ewo-bg);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.3);
    z-index: 2;
  }

  .remove:hover {
    background: var(--ewo-bad);
    color: #fff;
  }

  .hit:focus-visible {
    outline: 2px solid var(--ewo-fg-2);
    outline-offset: 2px;
  }

  .add-page {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    height: 2.25rem;
    padding: 0 0.9rem;
    border: 1px dashed var(--ewo-line-strong);
    border-radius: var(--ewo-r-pill);
    background: none;
    font-size: var(--ewo-text-sm);
    color: var(--ewo-fg-2);
  }

  .add-page:hover {
    border-style: solid;
    color: var(--ewo-fg);
  }

  .toobig {
    color: var(--ewo-bad);
    font-size: var(--ewo-text-sm);
  }

  @media (prefers-reduced-motion: reduce) {
    .slot.fresh img {
      animation: none;
    }

    /* Still marked, without the movement. */
    .slot.flash .hit {
      animation: none;
      box-shadow: 0 0 0 3px var(--ewo-project-pokeproxy);
    }
  }

  /* The printer's version: real millimetres, only the paper, only pages with a card. */
  @media print {
    .pages {
      --mm: 1mm !important;
      display: block;
      padding: 0;
      min-height: 0;
    }

    .page {
      display: block;
      width: auto;
      break-inside: avoid;
    }

    .page:not(.first-printed) {
      break-before: page;
    }

    .page.blank,
    .page-head,
    .add-page,
    .ghost,
    .handles,
    .remove,
    .toobig {
      display: none !important;
    }

    /* A hair under the paper's height, so rounding never spills a blank page after it. */
    .paper {
      height: calc((var(--ph) - 0.4) * 1mm);
      overflow: hidden;
      border-radius: 0;
      box-shadow: none !important;
      background: #fff !important;
    }

    .guides line {
      stroke: #666;
      stroke-width: 0.2;
      vector-effect: none;
    }

    .slot:not(.filled) {
      display: none;
    }

    .slot .hit {
      outline: none !important;
      box-shadow: none !important;
    }

    .slot.fresh img {
      animation: none;
    }
  }
</style>
