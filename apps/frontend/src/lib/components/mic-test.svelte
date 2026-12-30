<script lang="ts">
  import { Headphones } from '@lucide/svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import MicLevelMeter from './mic-level-meter.svelte';
  import type { Voice } from '#lib/voice.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let { voice }: { voice: Voice } = $props();

  let pending = $state(false);
  let error = $state<string | null>(null);

  $effect(() => () => void voice.setAudioLoopbackTesting(false));

  async function toggle() {
    pending = true;
    error = null;

    try {
      await voice.setAudioLoopbackTesting(!voice.audioLoopbackTesting);
    } catch (e) {
      error = e instanceof Error ? e.message : t('settings.voice.playbackError');
    } finally {
      pending = false;
    }
  }
</script>

<div class="flex items-center gap-2">
  <Button
    class="flex-1"
    size="sm"
    variant={voice.audioLoopbackTesting ? 'secondary' : 'outline'}
    disabled={pending}
    aria-pressed={voice.audioLoopbackTesting}
    onclick={toggle}
  >
    <Headphones data-icon="inline-start" />
    {pending
      ? voice.audioLoopbackTesting
        ? t('settings.voice.starting')
        : t('settings.voice.stopping')
      : voice.audioLoopbackTesting
        ? t('settings.voice.stopTest')
        : t('settings.voice.startTest')}
  </Button>
  <MicLevelMeter stream={voice.audioLoopbackStream} />
</div>
{#if error}
  <p
    class="mt-2 rounded-lg border border-destructive/20 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
  >
    {error}
  </p>
{/if}
