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

  let { voice }: { voice: Voice } = $props();
</script>

<div class="grid grid-cols-2 gap-3">
  <div class="flex flex-col gap-1.5">
    <Label for="screen-share-resolution" class="text-xs">Resolution</Label>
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
        {screenShareResolutionLabels[settings.value.screenShareResolution]}
      </Select.Trigger>
      <Select.Content>
        {#each Object.entries(screenShareResolutionLabels) as [value, label]}
          <Select.Item {value}>{label}</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
  <div class="flex flex-col gap-1.5">
    <Label for="screen-share-frame-rate" class="text-xs">Frame rate</Label>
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
        {settings.value.screenShareFrameRate} FPS
      </Select.Trigger>
      <Select.Content>
        {#each screenShareFrameRates as frameRate}
          <Select.Item value={String(frameRate)}>{frameRate} FPS</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>
</div>
