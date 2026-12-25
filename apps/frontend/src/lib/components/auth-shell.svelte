<script lang="ts">
  import type { Snippet } from 'svelte';
  import DawnBackground from './dawn-background.svelte';
  import Logo from './logo.svelte';

  let { children }: { children: Snippet } = $props();
</script>

<div class="relative min-h-svh overflow-hidden bg-background">
  <DawnBackground />
  <a href="/guilds" class="absolute top-6 left-6 z-20 flex items-center gap-2.5 select-none">
    <Logo class="size-9" />
    <span class="font-heading text-2xl font-semibold">novarum</span>
  </a>
  <main class="relative flex min-h-svh items-center justify-center px-4 py-20">
    {@render children()}
  </main>
</div>
