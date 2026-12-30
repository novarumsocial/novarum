<script lang="ts">
  import { t } from '#lib/i18n.svelte.ts';
  import type { Snippet } from 'svelte';
  import { MonitorUp } from '@lucide/svelte';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import type { Voice } from '#lib/voice.svelte.ts';
  import ScreenShareQuality from './screen-share-quality.svelte';

  // wraps a share button: while not sharing it opens a quality picker with a Go live button,
  // while sharing it stops the share
  let {
    voice,
    open = $bindable(false),
    side = 'top',
    align = 'center',
    children,
  }: {
    voice: Voice;
    open?: boolean;
    side?: 'top' | 'bottom';
    align?: 'start' | 'center' | 'end';
    children: Snippet<[Record<string, unknown>]>;
  } = $props();

  function goLive() {
    open = false;
    void voice.setScreenShare(true);
  }
</script>

{#if voice.selfScreenShare}
  {@render children({ onclick: () => voice.setScreenShare(false) })}
{:else}
  <Popover.Root bind:open>
    <Popover.Trigger>
      {#snippet child({ props })}
        {@render children(props)}
      {/snippet}
    </Popover.Trigger>
    <Popover.Content {side} {align} class="w-64 items-stretch gap-3">
      <p class="text-sm font-medium">{t('voice.goLive.shareScreen')}</p>
      <ScreenShareQuality {voice} />
      <Button onclick={goLive}>
        <MonitorUp class="size-3.5" />
        {t('voice.goLive.goLive')}
      </Button>
    </Popover.Content>
  </Popover.Root>
{/if}
