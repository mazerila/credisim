<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { TopicId } from '../../lib/learn';
  import { isEmbed, siteHref } from '../../lib/embed';

  let { text, learn, label = 'More information' }: { text: string; learn?: TopicId; label?: string } = $props();
  let open = $state(false);
  let root: HTMLSpanElement;
  let bubble = $state<HTMLSpanElement>();
  // Bubble position relative to the button, kept inside the screen.
  let x = $state(0);
  let above = $state(false);

  const MARGIN = 12;
  const BUBBLE_WIDTH = 300;

  /** Horizontal position, computed before the bubble shows so it never sticks out of the screen (which makes phones zoom out). */
  function placeX() {
    const vw = document.documentElement.clientWidth;
    const r = root.getBoundingClientRect();
    const w = Math.min(BUBBLE_WIDTH, vw - 2 * MARGIN);
    x = Math.min(Math.max(r.left + r.width / 2 - w / 2, MARGIN), vw - MARGIN - w) - r.left;
  }

  /** Vertical side: the fixed header covers the top and, on phones, the summary bar the bottom. Open upwards when there is no room below. */
  function placeY() {
    if (!bubble || !root) return;
    const r = root.getBoundingClientRect();
    const h = bubble.offsetHeight;
    const vh = document.documentElement.clientHeight;
    const bottomBar = (document.querySelector('.bar.no-print') as HTMLElement | null)?.offsetHeight ?? 0;
    const header = (document.querySelector('header') as HTMLElement | null)?.offsetHeight ?? 0;
    above = r.bottom + 8 + h > vh - bottomBar && r.top - 8 - h > header;
  }

  function place() {
    placeX();
    placeY();
  }

  function toggle() {
    if (!open) {
      placeX();
      above = false;
    }
    open = !open;
  }

  $effect(() => {
    if (open && bubble) placeY();
  });

  function onDocClick(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }
</script>

<svelte:document onclick={onDocClick} onkeydown={(e) => e.key === 'Escape' && (open = false)} />
<svelte:window onresize={() => open && place()} onscroll={() => open && place()} />

<span class="info" bind:this={root}>
  <button type="button" class="dot" aria-label={label} aria-expanded={open} onclick={toggle}>i</button>
  {#if open}
    <span class="bubble" class:above role="tooltip" bind:this={bubble} style:left="{x}px">{text}{#if learn}<a href={siteHref(`#learn/${learn}`)} target={isEmbed ? '_blank' : undefined} rel={isEmbed ? 'noopener' : undefined} onclick={() => (open = false)}>{t('learnMore')} ›</a>{/if}</span>
  {/if}
</span>

<style>
  .info { position: relative; display: inline-flex; vertical-align: middle; }
  .dot {
    width: 17px; height: 17px; border-radius: 50%;
    border: 1.5px solid var(--text-3); background: none; color: var(--text-3);
    font: 700 11px/1 var(--font); font-style: italic; letter-spacing: 0;
    display: inline-grid; place-items: center; padding: 0;
    position: relative;
  }
  /* Easier to tap on a phone: 17 px drawn, 37 px touch area. */
  .dot::after { content: ''; position: absolute; inset: -10px; }
  .dot:hover, .dot[aria-expanded='true'] { border-color: var(--accent); color: var(--accent); }
  .bubble {
    position: absolute; z-index: 30; top: calc(100% + 8px);
    width: min(300px, calc(100vw - 24px)); /* = BUBBLE_WIDTH, MARGIN */ padding: 12px 14px; border-radius: 12px;
    background: var(--surface); color: var(--text); box-shadow: 0 8px 32px rgba(0, 0, 0, 0.18);
    border: 1px solid var(--sep);
    font-size: 14px; font-weight: 400; line-height: 1.45; letter-spacing: -0.01em; text-transform: none; text-align: left;
    white-space: normal;
  }
  .bubble.above { top: auto; bottom: calc(100% + 8px); }
  .bubble a { display: block; margin-top: 8px; color: var(--accent); text-decoration: none; font-weight: 500; }
  .bubble a:hover { text-decoration: underline; }
</style>
