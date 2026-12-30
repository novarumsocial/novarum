<script lang="ts">
  import * as Select from '#lib/components/ui/select/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import {
    screenShareFrameRates,
    screenShareResolutionLabels,
    settings,
    type ScreenShareFrameRate,
    type ScreenShareResolution,
  } from '#lib/settings.svelte.ts';
  import type { Voice } from '#lib/voice.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let { voice }: { voice: Voice } = $props();

  const resolutionLabel = (resolution: ScreenShareResolution) =>
    resolution === 'source'
      ? t('settings.voice.sourceResolution')
      : screenShareResolutionLabels[resolution];
</script>

<div class="grid grid-cols-2 gap-3">
  <div class="flex flex-col gap-1.5">
    <Label for="screen-share-resolution" class="text-xs">{t('settings.voice.resolution')}</Label>
    <Select.Root
      type="single"
      value={settings.value.screenShareResolution}
      onValueChange={(resolution) =>
        voice.setScreenShareQuality(
          resolution as ScreenShareResolution,
          settings.value.screenShareFrameRate
        )}
    >
      <Select.Trigger id="screen-share-resolution" size="sm" class="w-full">
        {resolutionLabel(settings.value.screenShareResolution)}
      </Select.Trigger>
      <Select.Content>
        {#each Object.keys(screenShareResolutionLabels) as value (value)}
          <Select.Item {value}>{resolutionLabel(value as ScreenShareResolution)}</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
  <div class="flex flex-col gap-1.5">
    <Label for="screen-share-frame-rate" class="text-xs">{t('settings.voice.frameRate')}</Label>
    <Select.Root
      type="single"
      value={String(settings.value.screenShareFrameRate)}
      onValueChange={(frameRate) =>
        voice.setScreenShareQuality(
          settings.value.screenShareResolution,
          Number(frameRate) as ScreenShareFrameRate
        )}
    >
      <Select.Trigger id="screen-share-frame-rate" size="sm" class="w-full">
        {t('settings.voice.fps', { rate: settings.value.screenShareFrameRate })}
      </Select.Trigger>
      <Select.Content>
        {#each screenShareFrameRates as frameRate}
          <Select.Item value={String(frameRate)}
            >{t('settings.voice.fps', { rate: frameRate })}</Select.Item
          >
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
</div>
