<script lang="ts">
  import './layout.css';
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import Logo from '#lib/components/logo.svelte';
  import favicon from '#lib/assets/favicon.svg';
  import { settings } from '#lib/settings.svelte.ts';
  import { onMount } from 'svelte';
  import { Capacitor } from '@capacitor/core';
  import { checkForUpdates } from '#lib/ota.ts';
  import * as Tooltip from '#lib/components/ui/tooltip/index.js';
  import { Toaster } from '#lib/components/ui/sonner/index.js';

  let { children } = $props();
  const desktop = $derived(
    browser && navigator.userAgent.includes('Electron') && page.route.id !== '/updater'
  );

  onMount(() => {
    if (Capacitor.isNativePlatform()) {
      void checkForUpdates();
    }
  });

  $effect(() => {
    const root = document.documentElement;
    root.classList.toggle('desktop', desktop);
    if (settings.value.darkMode) {
      root.classList.toggle('dark', true);
    } else {
      root.classList.remove('dark');
    }
    root.style.setProperty('--hue', String(settings.value.accentHue));
    root.dataset.roundIcons = String(settings.value.circleIcons);
    root.dataset.keepSquaredGuildIcons = String(settings.value.keepSquaredGuildIcons);
  });
</script>

<svelte:head><link rel="icon" href={favicon} /></svelte:head>

{#if desktop}
  <header class="desktop-titlebar" aria-hidden="true">
    <Logo class="size-4.5" />
    <span>novarum</span>
  </header>
{/if}

<Tooltip.Provider delayDuration={250}>
  {@render children()}
</Tooltip.Provider>
<Toaster />
